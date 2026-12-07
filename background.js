importScripts('study.js');

// Constants
const LOGS_STORAGE_KEY = 'websiteTrackerLogs';
const LAST_SENT_TIMESTAMP_KEY = 'websiteTrackerLastSent';
const API_ENDPOINT = 'https://uez62rtr20.execute-api.us-east-1.amazonaws.com/prod/users/premelon/entries';
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const SEND_DATA_ALARM_NAME = 'sendDataAlarm';
const ALLOWLIST_MODE_KEY = 'allowlistModeEnabled';
const ALLOWLIST_DOMAINS_KEY = 'allowlistDomains';
const LIVE_MODE_KEY = 'liveModeEnabled';
const LAST_VISITED_DOMAIN_KEY = 'lastVisitedDomain';

// --- Helper Functions ---

/**
 * Extracts the top-level domain from a hostname.
 * Examples: 
 * - "reddit.com" -> "reddit.com"
 * - "www.reddit.com" -> "reddit.com"
 * - "old.reddit.com" -> "reddit.com"
 * - "subdomain.example.co.uk" -> "example.co.uk"
 * @param {string} hostname - The hostname to extract top-level domain from.
 * @returns {string} The top-level domain.
 */
function getTopLevelDomain(hostname) {
  // Remove "www." if it exists
  if (hostname.startsWith('www.')) {
    hostname = hostname.substring(4);
  }
  
  // Split by dots and get the last two parts for most domains
  const parts = hostname.split('.');
  
  // Handle special cases like .co.uk, .com.au, etc.
  if (parts.length >= 3) {
    const lastTwo = parts.slice(-2).join('.');
    // Check if it's a known multi-part TLD
    const multiPartTLDs = ['co.uk', 'com.au', 'co.nz', 'co.za', 'com.br', 'com.mx', 'org.uk', 'net.uk', 'gov.uk'];
    if (multiPartTLDs.some(tld => lastTwo.endsWith(tld))) {
      return parts.slice(-3).join('.');
    }
  }
  
  // For most domains, return the last two parts
  return parts.slice(-2).join('.');
}

// --- ML interview-prep detection -------------------------------------------
// Karpathy "Neural Networks: Zero to Hero" playlist + its videos, and the
// Notion notes pages for that course, log to a dedicated `interview.*` event
// (separate from generic personalLaptopUse) so the Day-at-a-Glance / habit
// tracker can show an "Interview prep" track. Edit the lists below to retune.
const KARPATHY_PLAYLIST = 'PLAqhIrjkxbuWI23v9cThsA9GvCAUhRvKZ';
const KARPATHY_VIDEO_IDS = new Set([
  'VMj-3S1tku0','PaCmpygFfXo','TCH_1BHY58I','P6sfmUTpUmc','q8SA3rM6ckI',
  't3YJ5hKiMQ0','zduSFxRajkE','l8pRSuU81PU','kCc8FmEb1nY','bZQun8Y4L2A'
]);
const NOTION_PREP_RE = /karpathy|micrograd|makemore|wavenet|tokenizer|backprop|(?:^|[\/-])ep[-\s]?\d/i;

/**
 * Returns 'interview.youtube' / 'interview.notion' for ML-prep URLs, else null.
 * @param {string} fullUrl
 * @returns {string|null}
 */
function detectInterviewEvent(fullUrl) {
  try {
    const u = new URL(fullUrl);
    const host = u.hostname.replace(/^www\./, '');
    if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
      const v = u.searchParams.get('v');
      const list = u.searchParams.get('list');
      if (list === KARPATHY_PLAYLIST || (v && KARPATHY_VIDEO_IDS.has(v))) return 'interview.youtube';
      return null;
    }
    if (host === 'notion.so' || host.endsWith('.notion.so') || host.endsWith('.notion.site')) {
      if (NOTION_PREP_RE.test(decodeURIComponent(u.pathname))) return 'interview.notion';
      return null;
    }
    return null;
  } catch (e) {
    return null;
  }
}

/**
 * Generates a timestamp string in ISO 8601 format with timezone.
 * Example: "2025-09-11T20:44:27-04:00"
 * @param {Date} date - The date object to format. Defaults to now.
 * @returns {string} Formatted date string with timezone.
 */
function getTimestampWithTimezone(date = new Date()) {
  // Get the timezone offset in minutes
  const timezoneOffset = date.getTimezoneOffset();
  const offsetHours = Math.floor(Math.abs(timezoneOffset) / 60);
  const offsetMinutes = Math.abs(timezoneOffset) % 60;
  const offsetSign = timezoneOffset <= 0 ? '+' : '-';
  const offsetString = `${offsetSign}${offsetHours.toString().padStart(2, '0')}:${offsetMinutes.toString().padStart(2, '0')}`;
  
  // Create local time with proper timezone offset
  const year = date.getFullYear();
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const day = date.getDate().toString().padStart(2, '0');
  const hours = date.getHours().toString().padStart(2, '0');
  const minutes = date.getMinutes().toString().padStart(2, '0');
  const seconds = date.getSeconds().toString().padStart(2, '0');
  
  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}${offsetString}`;
}

/**
 * Checks if two millisecond timestamps fall on the same calendar day in UTC.
 * @param {number} ts1 - First timestamp (milliseconds).
 * @param {number} ts2 - Second timestamp (milliseconds).
 * @returns {boolean} True if they are on the same UTC day, false otherwise.
 */
function isSameUTCDay(ts1, ts2) {
  if (!ts1 || !ts2) return false; // One or both timestamps are invalid/missing
  const date1 = new Date(ts1);
  const date2 = new Date(ts2);
  return date1.getUTCFullYear() === date2.getUTCFullYear() &&
         date1.getUTCMonth() === date2.getUTCMonth() &&
         date1.getUTCDate() === date2.getUTCDate();
}

// Serialize local queue updates while network requests run independently.
let localState = Promise.resolve();
function withLocalState(operation) {
  const result = localState.then(operation);
  localState = result.catch(() => {});
  return result;
}

async function recordWebsiteVisit(fullUrl) {
  const date = new Date();
  const hostname = new URL(fullUrl).hostname.replace(/^www\./, '');
  const domain = getTopLevelDomain(hostname);
  const interviewEvent = detectInterviewEvent(fullUrl);
  const sendNow = await withLocalState(async () => {
    const state = await chrome.storage.local.get([
      ALLOWLIST_MODE_KEY, ALLOWLIST_DOMAINS_KEY, LIVE_MODE_KEY,
      LAST_VISITED_DOMAIN_KEY, LOGS_STORAGE_KEY
    ]);
    const visit = {
      timestampWithTimezone: getTimestampWithTimezone(date),
      loggedAtMS: date.getTime()
    };
    const changes = {};
    const entries = [];
    if (interviewEvent) entries.push({ ...visit, eventNameOverride: interviewEvent });
    if (domain !== state[LAST_VISITED_DOMAIN_KEY]) {
      changes[LAST_VISITED_DOMAIN_KEY] = domain;
      if (!state[ALLOWLIST_MODE_KEY] || (state[ALLOWLIST_DOMAINS_KEY] ?? []).includes(hostname)) {
        entries.push({ ...visit, processedHostname: hostname });
      }
    }
    if (entries.length) changes[LOGS_STORAGE_KEY] = [...(state[LOGS_STORAGE_KEY] ?? []), ...entries];
    if (Object.keys(changes).length) await chrome.storage.local.set(changes);
    return entries.length && state[LIVE_MODE_KEY];
  });
  if (sendNow) checkAndProcessLogs(true);
}

async function sendLog(log) {
  const eventName = log.eventNameOverride || `personalLaptopUse:${log.processedHostname}`;
  const data = log.eventNameOverride === STUDY_EVENT
    // The legacy Hamster writer expects a string. Keep apostrophes JSON-escaped
    // so arbitrary saved URLs survive its handling of text values.
    ? JSON.stringify(log.data).replaceAll("'", '\\u0027')
    : String(log.timestampWithTimezone).split('\n')[0].trim();
  try {
    const response = await fetch(API_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'shatayu', eventName, data }),
      signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) console.error('Hamster rejected', eventName, response.status);
    return response.ok;
  } catch (error) {
    console.error('Could not send Hamster log:', error);
    return false;
  }
}

let sendQueue = Promise.resolve();
function checkAndProcessLogs(force = false) {
  const result = sendQueue.then(async () => {
    const state = await withLocalState(() => chrome.storage.local.get([
      LOGS_STORAGE_KEY, LAST_SENT_TIMESTAMP_KEY, LIVE_MODE_KEY
    ]));
    const logs = state[LOGS_STORAGE_KEY] ?? [];
    if (!logs.length) return 'No logs to send.';

    const lastSent = state[LAST_SENT_TIMESTAMP_KEY] || 0;
    const now = Date.now();
    const due = now - lastSent > TWENTY_FOUR_HOURS_MS || !isSameUTCDay(lastSent, now);
    if (!force && !state[LIVE_MODE_KEY] && !due) return;

    let sent = 0;
    for (const [index, log] of logs.entries()) {
      if (!await sendLog(log)) continue;
      await withLocalState(async () => {
        const { [LOGS_STORAGE_KEY]: pending } = await chrome.storage.local.get(LOGS_STORAGE_KEY);
        pending.splice(index - sent, 1);
        await chrome.storage.local.set({ [LOGS_STORAGE_KEY]: pending });
      });
      sent++;
    }
    if (sent === logs.length) {
      await chrome.storage.local.set({ [LAST_SENT_TIMESTAMP_KEY]: Date.now() });
      return `Sent ${sent} ${sent === 1 ? 'log' : 'logs'} to Hamster.`;
    }
    return `Sent ${sent} of ${logs.length}. Failed logs are queued for retry.`;
  }).catch(error => {
    console.error('Error processing Hamster logs:', error);
    return 'Could not finish sending logs to Hamster.';
  });
  sendQueue = result;
  return result;
}

function trackStudy(options) {
  return updateStudy(options).catch(error => console.error('Could not update study session:', error));
}

function trackWebsite(url) {
  if (url?.startsWith('http:') || url?.startsWith('https:')) {
    return recordWebsiteVisit(url).catch(error => console.error('Could not log website visit:', error));
  }
}

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (tab.active && (change.url !== undefined || change.status === 'complete')) trackStudy();
  if (change.status === 'complete') trackWebsite(tab.url);
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  trackStudy();
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  trackWebsite(tab?.url);
});

chrome.tabs.onRemoved.addListener(tabId => trackStudy({ closedTabId: tabId }));
chrome.tabs.onReplaced.addListener(() => trackStudy());
chrome.windows.onFocusChanged.addListener(windowId => {
  trackStudy({ blurred: windowId === chrome.windows.WINDOW_ID_NONE });
});

chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === STUDY_ALARM) trackStudy();
  if (name === SEND_DATA_ALARM_NAME) checkAndProcessLogs();
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  let result;
  if (request.action === 'forceSendData') {
    result = checkAndProcessLogs(true).then(status => ({ status }));
  } else if (request.action === 'saveStudyMaterial') {
    result = updateStudy({ save: true });
  } else if (request.action === 'removeStudyMaterial') {
    result = updateStudy({ removeUrl: request.url });
  } else {
    return false;
  }
  result.then(sendResponse, error => {
    console.error('Extension request failed:', error);
    sendResponse({ message: 'Could not update Study material.' });
  });
  return true;
});

async function initialize() {
  if (!await chrome.alarms.get(SEND_DATA_ALARM_NAME)) {
    await chrome.alarms.create(SEND_DATA_ALARM_NAME, { periodInMinutes: 60 });
  }
  await trackStudy();
  await checkAndProcessLogs();
}

for (const event of [chrome.runtime.onStartup, chrome.runtime.onInstalled]) {
  event.addListener(() => initialize().catch(error => console.error('Could not initialize logging:', error)));
}
