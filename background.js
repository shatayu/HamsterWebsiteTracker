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
  
  // Get ISO string and replace Z with timezone offset
  const isoString = date.toISOString();
  const localDateTime = isoString.slice(0, 19); // Remove the Z
  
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

// --- Core Logic Functions ---

/**
 * Records a website visit, respects allowlist, and triggers send if in live mode.
 * Only logs if the top-level domain is different from the previous visit.
 * @param {string} fullUrl - The full URL of the visited website.
 */
async function recordWebsiteVisit(fullUrl) {
  try {
    // Interview-prep detection runs first and bypasses the same-domain dedup
    // and allowlist so Karpathy videos / ML-notes Notion pages always log to
    // interview.*. This is additive — normal personalLaptopUse logging still
    // runs below.
    const interviewEvent = detectInterviewEvent(fullUrl);
    if (interviewEvent) {
      const idata = await chrome.storage.local.get([LOGS_STORAGE_KEY, LIVE_MODE_KEY]);
      const ilogs = idata[LOGS_STORAGE_KEY] || [];
      ilogs.push({
        eventNameOverride: interviewEvent,
        timestampWithTimezone: getTimestampWithTimezone(),
        loggedAtMS: Date.now()
      });
      await chrome.storage.local.set({ [LOGS_STORAGE_KEY]: ilogs });
      console.log('Interview-prep logged:', interviewEvent);
      if (idata[LIVE_MODE_KEY]) checkAndProcessLogs(true);
    }

    const settings = await chrome.storage.local.get([
      ALLOWLIST_MODE_KEY, 
      ALLOWLIST_DOMAINS_KEY, 
      LIVE_MODE_KEY,
      LAST_VISITED_DOMAIN_KEY
    ]);
    const allowlistModeEnabled = !!settings[ALLOWLIST_MODE_KEY];
    const allowlistedDomains = settings[ALLOWLIST_DOMAINS_KEY] || [];
    const liveModeEnabled = !!settings[LIVE_MODE_KEY];
    const lastVisitedDomain = settings[LAST_VISITED_DOMAIN_KEY] || null;

    const parsedUrl = new URL(fullUrl);
    let hostname = parsedUrl.hostname;

    // Remove "www." if it exists
    if (hostname.startsWith('www.')) {
      hostname = hostname.substring(4);
    }

    // Get the top-level domain for comparison
    const currentTopLevelDomain = getTopLevelDomain(hostname);
    
    // Check if this is the same top-level domain as the last visit
    if (lastVisitedDomain === currentTopLevelDomain) {
      console.log(`Same top-level domain as last visit (${currentTopLevelDomain}). Not logging.`);
      return;
    }

    if (allowlistModeEnabled) {
      if (!allowlistedDomains.includes(hostname)) {
        console.log(`Allowlist: ${hostname} not in list. Not logging.`);
        // Still update the last visited domain even for non-allowlisted sites
        await chrome.storage.local.set({ [LAST_VISITED_DOMAIN_KEY]: currentTopLevelDomain });
        console.log('Updated last visited domain to:', currentTopLevelDomain, '(non-allowlisted)');
        return;
      }
      console.log(`Allowlist: ${hostname} is in list. Proceeding.`);
    }

    const logEntry = {
      processedHostname: hostname,
      timestampWithTimezone: getTimestampWithTimezone(),
      loggedAtMS: Date.now()
    };

    const data = await chrome.storage.local.get(LOGS_STORAGE_KEY);
    const logs = data[LOGS_STORAGE_KEY] || [];
    logs.push(logEntry);
    
    // Update both the logs and the last visited domain
    await chrome.storage.local.set({ 
      [LOGS_STORAGE_KEY]: logs,
      [LAST_VISITED_DOMAIN_KEY]: currentTopLevelDomain
    });
    
    console.log('Website logged:', logEntry.processedHostname, '@', logEntry.timestampWithTimezone);
    console.log('Updated last visited domain to:', currentTopLevelDomain);

    if (liveModeEnabled) {
      console.log('Live mode enabled. Triggering immediate log send attempt.');
      // Call checkAndProcessLogs with isForced = true to send immediately.
      // This sends *all* accumulated logs, not just the current one.
      checkAndProcessLogs(true);
    }

  } catch (error) {
    console.error('Error recording website visit for URL:', fullUrl, error);
  }
}

/**
 * Sends the compiled data string to the API.
 * @param {Array<Object>} logs - Array of log entries to send; one request per log.
 * @returns {Promise<boolean>} True if the API request was successful, false otherwise.
 */
async function performApiSend(logs) {
  if (!logs || logs.length === 0) {
    console.log("No logs to send to API.");
    return true; // Nothing to send is not a failure
  }

  let allSuccessful = true;

  for (const log of logs) {
    const domain = log.processedHostname;
    // Defensive: ensure only a single-line timestamp is sent
    const singleTimestamp = String(log.timestampWithTimezone).split('\n')[0].trim();

    const requestBody = {
      username: "shatayu",
      eventName: log.eventNameOverride || `personalLaptopUse:${domain}`,
      data: singleTimestamp
    };

    console.log(`Sending API request for domain: ${domain}. Single timestamp payload.`);
    try {
      const response = await fetch(API_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody)
      });

      const responseText = await response.text();
      if (!response.ok) {
        console.error(`API request failed for ${domain}: ${response.status} - ${responseText}`);
        allSuccessful = false;
      } else {
        console.log(`API request successful for ${domain}:`, responseText);
      }
    } catch (error) {
      console.error(`Error sending data to API for ${domain}:`, error);
      allSuccessful = false;
    }
  }

  return allSuccessful;
}

/**
 * Clears all logs from local storage.
 */
async function clearAllLogs() {
  try {
    await chrome.storage.local.remove(LOGS_STORAGE_KEY);
    console.log('All website logs cleared from storage.');
  } catch (error) {
    console.error('Error clearing logs:', error);
  }
}

/**
 * Updates the last sent timestamp in local storage to now.
 */
async function updateLastSentTimestamp() {
  try {
    await chrome.storage.local.set({ [LAST_SENT_TIMESTAMP_KEY]: Date.now() });
    console.log('Last sent timestamp updated.');
  } catch (error) {
    console.error('Error updating last sent timestamp:', error);
  }
}

/**
 * Checks conditions and, if met or forced, sends logs to the API.
 * @param {boolean} isForced - If true, sends logs regardless of time/day conditions.
 */
async function checkAndProcessLogs(isForced = false) {
  console.log(`Checking logs. Forced: ${isForced}`);
  try {
    const data = await chrome.storage.local.get([LOGS_STORAGE_KEY, LAST_SENT_TIMESTAMP_KEY]);
    const logs = data[LOGS_STORAGE_KEY] || [];
    const lastSentTimestamp = data[LAST_SENT_TIMESTAMP_KEY] || 0;

    if (logs.length === 0) {
      console.log('No logs to process.');
      return;
    }

    const now = Date.now();
    const timeSinceLastSend = now - lastSentTimestamp;
    const moreThan24Hours = timeSinceLastSend > TWENTY_FOUR_HOURS_MS;
    const differentUTCDay = !isSameUTCDay(lastSentTimestamp, now);

    console.log(`Logs found: ${logs.length}. Last sent: ${lastSentTimestamp ? new Date(lastSentTimestamp).toISOString() : 'Never'}.`);
    console.log(`More than 24 hours: ${moreThan24Hours}. Different UTC day: ${differentUTCDay}.`);

    if (isForced || moreThan24Hours || differentUTCDay) {
      console.log('Conditions met or forced. Preparing to send logs.');
      const success = await performApiSend(logs);

      if (success) {
        await clearAllLogs();
        await updateLastSentTimestamp();
      } else {
        console.warn('API send failed. Logs will remain for next attempt.');
      }
    } else {
      console.log('Conditions not met for sending logs.');
    }
  } catch (error) {
    console.error('Error in checkAndProcessLogs:', error);
  }
}

// --- Event Listeners ---

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.url && (tab.url.startsWith('http:') || tab.url.startsWith('https:'))) {
    console.log('Tab updated and complete:', tab.url);
    recordWebsiteVisit(tab.url); // Pass the full tab.url here
  }
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    if (tab && tab.url && (tab.url.startsWith('http:') || tab.url.startsWith('https:'))) {
      console.log('Tab activated:', tab.url);
      recordWebsiteVisit(tab.url); // Pass the full tab.url here
    }
  } catch (error) {
    // The tab might be closed before we can get it, or it might be a special tab without a URL
    if (error.message.includes('No tab with id') || error.message.includes('cannot be scripted')) {
      // console.warn(`Could not get tab info for tabId ${activeInfo.tabId}: ${error.message}`);
    } else {
      console.error('Error in onActivated listener:', error);
    }
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SEND_DATA_ALARM_NAME) {
    console.log('Hourly alarm triggered: checking logs.');
    // Don't force send from alarm if live mode might be on, as that handles its own forced sends.
    // The alarm still serves as a fallback for other conditions if live mode is off.
    chrome.storage.local.get(LIVE_MODE_KEY, (settings) => {
        if (!settings[LIVE_MODE_KEY]) {
            checkAndProcessLogs(false); // isForced = false
        }
    });
  }
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "forceSendData") {
    console.log('forceSendData message received from popup.');
    checkAndProcessLogs(true) // isForced = true
      .then(() => sendResponse({ status: "Data processing initiated (forced by popup)." }))
      .catch(error => {
        console.error("Error during forced send from popup:", error);
        sendResponse({ status: `Error: ${error.message}`});
      });
    return true; 
  }
});

chrome.runtime.onStartup.addListener(() => {
  console.log("Extension started up. Performing initial log check.");
  checkAndProcessLogs(); // isForced = false by default
});

// --- Initialization ---
// Create the alarm when the extension is installed or updated, or on browser startup.
chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(SEND_DATA_ALARM_NAME, { periodInMinutes: 60 });
  console.log('Hourly alarm for sending data created/verified.');
  checkAndProcessLogs(); // isForced = false by default
});

console.log('Background script loaded. Logging and periodic checks are active.');
