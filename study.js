const STUDY_MATERIALS_KEY = 'studyMaterials';
const ACTIVE_STUDY_KEY = 'activeStudy';
const STUDY_RUN_KEY = 'studyBrowserRun';
const STUDY_ALARM = 'studyCheckpoint';
const STUDY_EVENT = 'study.material';
const SAVE_STUDY_COMMAND = 'save-study-material';

function studyUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    return null;
  }

  const host = url.hostname;
  let videoId;
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    videoId = url.pathname.split('/')[1];
  } else if (/(^|\.)youtube(?:-nocookie)?\.com$/.test(host)) {
    const [, route, id] = url.pathname.split('/');
    if (route === 'watch') videoId = url.searchParams.get('v');
    if (['shorts', 'live', 'embed', 'v'].includes(route)) videoId = id;
  }
  return /^[\w-]{11}$/.test(videoId ?? '')
    ? `https://www.youtube.com/watch?v=${videoId}`
    : url.href;
}

async function focusedTab() {
  const window = await chrome.windows.getLastFocused({ populate: true });
  return window.focused && window.type === 'normal'
    ? window.tabs?.find(tab => tab.active)
    : undefined;
}

function updateStudy({ save = false, selectedTab, removeUrl, blurred = false, closedTabId } = {}) {
  const observedAt = Date.now();
  const foreground = blurred ? Promise.resolve(undefined) : focusedTab().catch(() => undefined);
  return withLocalState(async () => {
    const state = await chrome.storage.local.get([
      STUDY_MATERIALS_KEY, ACTIVE_STUDY_KEY, LOGS_STORAGE_KEY, LIVE_MODE_KEY
    ]);
    const tab = await foreground;
    const currentUrl = tab && tab.id !== closedTabId ? studyUrl(tab.url) : null;
    let materials = state[STUDY_MATERIALS_KEY] ?? [];
    const previous = state[ACTIVE_STUDY_KEY];
    const changes = {};
    let message;

    if (save) {
      const target = selectedTab ?? tab;
      const url = studyUrl(target?.url);
      if (!url) {
        message = 'Open a web page to save it.';
      } else if (materials.some(item => item.url === url)) {
        message = 'Already in Study material.';
      } else {
        const title = target.title?.trim() || url;
        materials = [{ url, title }, ...materials];
        changes[STUDY_MATERIALS_KEY] = materials;
        message = 'Saved to Study material.';
      }
    }
    if (removeUrl && materials.some(item => item.url === removeUrl)) {
      materials = materials.filter(item => item.url !== removeUrl);
      changes[STUDY_MATERIALS_KEY] = materials;
      message = 'Removed from Study material.';
    }

    const current = materials.find(item => item.url === currentUrl);
    if (!previous && !current) {
      if (Object.keys(changes).length) await chrome.storage.local.set(changes);
      return { message };
    }

    let { [STUDY_RUN_KEY]: run } = await chrome.storage.session.get(STUDY_RUN_KEY);
    if (!run) {
      run = crypto.randomUUID();
      await chrome.storage.session.set({ [STUDY_RUN_KEY]: run });
    }
    const continued = previous?.run === run && previous.url === current?.url;
    if (previous && !continued) {
      // After a browser restart, use the last foreground observation as the end.
      const endedAt = previous.run === run ? observedAt : previous.lastSeenAt;
      const endTime = new Date(Math.max(previous.lastSeenAt, endedAt)).toISOString();
      const data = {
        sessionId: previous.sessionId,
        url: previous.url,
        startTime: new Date(previous.startedAt).toISOString(),
        endTime
      };
      changes[LOGS_STORAGE_KEY] = [...(state[LOGS_STORAGE_KEY] ?? []), {
        eventNameOverride: STUDY_EVENT,
        data,
        loggedAtMS: observedAt
      }];
    }

    changes[ACTIVE_STUDY_KEY] = current ? {
      run,
      url: current.url,
      sessionId: continued ? previous.sessionId : crypto.randomUUID(),
      startedAt: continued ? previous.startedAt : observedAt,
      lastSeenAt: continued ? Math.max(previous.lastSeenAt, observedAt) : observedAt
    } : null;
    await chrome.storage.local.set(changes);

    if (current && !continued) {
      await chrome.alarms.create(STUDY_ALARM, { periodInMinutes: 1 });
    } else if (!current) {
      await chrome.alarms.clear(STUDY_ALARM);
    }
    return { message, sendNow: !!changes[LOGS_STORAGE_KEY] && state[LIVE_MODE_KEY] };
  }).then(result => {
    if (result.sendNow) checkAndProcessLogs(true);
    return result;
  });
}

let clearStudyBadge;
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== SAVE_STUDY_COMMAND) return;
  let badge;
  try {
    const { message } = await updateStudy({ save: true, selectedTab: tab });
    badge = message === 'Open a web page to save it.' ? 'ERR' : '✓';
  } catch (error) {
    console.error('Could not save study material:', error);
    badge = 'ERR';
  }
  clearTimeout(clearStudyBadge);
  await chrome.action.setBadgeText({ text: badge });
  clearStudyBadge = setTimeout(() => chrome.action.setBadgeText({ text: '' }), 2500);
});
