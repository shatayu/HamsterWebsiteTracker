const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const sample = 'https://www.youtube.com/watch?v=hWgJ1PpxP2Y&list=PLRYer4Da-4mIj5AYQczxpFepL_03080UT&index=27';
const canonical = 'https://www.youtube.com/watch?v=hWgJ1PpxP2Y';
const logs = 'websiteTrackerLogs';

function event() {
  return { addListener(listener) { this.emit = listener; } };
}

function storage(state) {
  return {
    async get(keys) {
      return structuredClone(Object.fromEntries([keys].flat().map(key => [key, state[key]])));
    },
    async set(changes) { Object.assign(state, structuredClone(changes)); }
  };
}

function extension(initial = {}) {
  let time = Date.parse('2026-12-07T15:00:00Z');
  let tab = { id: 1, active: true, url: sample, title: 'Sample video' };
  let focused = true;
  const local = structuredClone(initial);
  const session = {};
  const sent = [];
  const alarms = new Map();
  const api = { respond: async () => true };
  const chrome = {
    storage: { local: storage(local), session: storage(session) },
    alarms: {
      onAlarm: event(),
      async get(name) { return alarms.get(name); },
      async create(name, options) { alarms.set(name, options); },
      async clear(name) { alarms.delete(name); }
    },
    action: { async setBadgeText() {} },
    commands: { onCommand: event() },
    windows: {
      WINDOW_ID_NONE: -1,
      onFocusChanged: event(),
      async getLastFocused() { return { focused, type: 'normal', tabs: [tab] }; }
    },
    tabs: { onUpdated: event(), onActivated: event(), onRemoved: event(), onReplaced: event(), async get() { return tab; } },
    runtime: { onMessage: event(), onStartup: event(), onInstalled: event() }
  };
  const context = vm.createContext({
    chrome, console: { error() {} }, crypto, URL, AbortSignal,
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [time])); }
      static now() { return time; }
    },
    fetch: async (url, request) => {
      const body = JSON.parse(request.body);
      sent.push(body);
      return { ok: await api.respond(body), status: 503 };
    },
    clearTimeout() {}, setTimeout() {},
    importScripts: name => vm.runInContext(fs.readFileSync(path.join(root, name), 'utf8'), context, { filename: name })
  });
  context.importScripts('background.js');
  return {
    chrome, local, session, sent, alarms, api,
    run: code => vm.runInContext(code, context),
    tick: milliseconds => { time += milliseconds; },
    open: (url, id = 1) => { tab = { ...tab, url, id }; },
    blur: () => { focused = false; chrome.windows.onFocusChanged.emit(-1); },
    drain: () => vm.runInContext('localState', context),
    request: body => new Promise(resolve => chrome.runtime.onMessage.emit(body, {}, resolve))
  };
}

test('YouTube links resolve to the same video without playlist or playback parameters', () => {
  const app = extension();
  const variants = [sample, `${sample}&t=90s#fragment`, 'https://youtu.be/hWgJ1PpxP2Y?si=share&t=90',
    'https://m.youtube.com/watch?v=hWgJ1PpxP2Y&start=90', 'https://youtube.com/shorts/hWgJ1PpxP2Y',
    'https://youtube.com/live/hWgJ1PpxP2Y', 'https://www.youtube-nocookie.com/embed/hWgJ1PpxP2Y?start=90'];
  for (const url of variants) assert.equal(app.run(`studyUrl(${JSON.stringify(url)})`), canonical);
  for (const url of ['https://www.youtube.com/playlist?list=PL123', 'https://example.com/watch?v=hWgJ1PpxP2Y&t=90',
    'https://youtube.com.example.com/watch?v=hWgJ1PpxP2Y', 'https://example.com/docs#section']) {
    assert.equal(app.run(`studyUrl(${JSON.stringify(url)})`), url);
  }
  assert.equal(app.run("studyUrl('edge://settings')"), null);
});

test('saving by command and popup deduplicates and logs one foreground session', async () => {
  const app = extension({ allowlistModeEnabled: true });
  await app.chrome.commands.onCommand.emit('save-study-material', { url: sample, title: 'Sample video' });
  assert.equal(app.local.studyMaterials[0].url, canonical);
  const { sessionId } = app.local.activeStudy;
  assert.ok(app.alarms.has('studyCheckpoint'));
  app.tick(9000);
  app.open('https://youtu.be/hWgJ1PpxP2Y?t=90');
  assert.equal((await app.request({ action: 'saveStudyMaterial' })).message, 'Already in Study material.');
  assert.equal(app.local.studyMaterials.length, 1);
  assert.equal(app.local[logs], undefined);
  app.tick(11000);
  app.blur();
  await app.drain();
  assert.equal(app.local.activeStudy, null);
  assert.equal(app.alarms.has('studyCheckpoint'), false);
  assert.equal(app.local[logs].length, 1);
  const result = await app.request({ action: 'forceSendData' });
  assert.equal(result.status, 'Sent 1 log to Hamster.');
  assert.equal(app.sent[0].eventName, 'study.material');
  assert.equal(app.sent[0].username, 'shatayu');
  assert.deepEqual(JSON.parse(app.sent[0].data), {
    sessionId,
    url: canonical,
    startTime: '2026-12-07T15:00:00.000Z',
    endTime: '2026-12-07T15:00:20.000Z'
  });
});

test('active navigation, closing a tab, and removing a saved link end the correct intervals', async () => {
  const app = extension({ studyMaterials: [{ url: canonical, title: 'Sample' }, { url: 'https://example.org/', title: 'Notes' }] });
  await app.run('updateStudy()');
  app.tick(1000);
  app.open('https://example.org/', 2);
  await app.chrome.tabs.onActivated.emit({ tabId: 2 });
  await app.drain();
  assert.equal(app.local.activeStudy.url, 'https://example.org/');
  app.tick(2000);
  await app.chrome.tabs.onRemoved.emit(2);
  assert.equal(app.local.activeStudy, null);
  app.open(sample, 3);
  await app.chrome.tabs.onActivated.emit({ tabId: 3 });
  await app.drain();
  app.tick(3000);
  await app.request({ action: 'removeStudyMaterial', url: canonical });
  assert.deepEqual(app.local.studyMaterials, [{ url: 'https://example.org/', title: 'Notes' }]);
  assert.deepEqual(app.local[logs].filter(log => log.data).map(log => log.data.endTime), [
    '2026-12-07T15:00:01.000Z', '2026-12-07T15:00:03.000Z', '2026-12-07T15:00:06.000Z'
  ]);
});

test('a browser restart ends a saved session at its last checkpoint', async () => {
  const app = extension();
  await app.request({ action: 'saveStudyMaterial' });
  app.tick(60000);
  app.chrome.alarms.onAlarm.emit({ name: 'studyCheckpoint' });
  await app.drain();
  delete app.session.studyBrowserRun;
  app.tick(600000);
  app.open('edge://newtab/');
  await app.run('updateStudy()');
  assert.equal(app.local[logs][0].data.endTime, '2026-12-07T15:01:00.000Z');
});

test('a failed study upload retries without losing new logs or resending accepted legacy rows', async () => {
  const oldLog = { eventNameOverride: 'interview.youtube', timestampWithTimezone: '2026-12-07T10:00:00-05:00' };
  const app = extension({ [logs]: [oldLog] });
  const link = "https://example.org/author's-notes";
  app.open(link);
  await app.request({ action: 'saveStudyMaterial' });
  app.tick(6000);
  app.blur();
  await app.drain();
  app.api.respond = async body => {
    if (body.eventName === 'study.material') {
      await app.run("recordWebsiteVisit('https://example.net/')");
      return false;
    }
    return true;
  };
  assert.match((await app.request({ action: 'forceSendData' })).status, /Sent 1 of 2/);
  assert.equal(app.local[logs].length, 2);
  assert.equal(app.sent[0].data, oldLog.timestampWithTimezone);
  assert.equal(app.sent[1].data.includes("'"), false);
  assert.equal(JSON.parse(app.sent[1].data).url, link);
  app.api.respond = async () => true;
  await Promise.all([app.request({ action: 'forceSendData' }), app.request({ action: 'forceSendData' })]);
  assert.deepEqual(app.sent.map(body => body.eventName), [
    'interview.youtube', 'study.material', 'study.material', 'personalLaptopUse:example.net'
  ]);
  assert.equal(app.local[logs].length, 0);
});
