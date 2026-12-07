# Hamster Website Tracker

## Study material

Open a web page in Edge and press **Control + Shift + K** on macOS or **Alt + Shift + K** on Windows and Linux. The extension popup shows the assigned shortcut and has a **Save current tab** button. Open or remove saved pages from **Study material** in the popup. Edge lets you change the shortcut at `edge://extensions/shortcuts`.

Each visit to a saved page starts a timed session while that page is the active tab in the focused browser window. Leaving the page, switching tabs, losing browser focus, or removing the link ends the session. Timing follows the foreground tab, including while a video is paused. After an unexpected browser exit, a recovered session ends at the last foreground observation, which is checked once per minute.

Watch, short, live, embedded, and share links for the same YouTube video resolve to one saved URL. For example, the playlist and timestamp variants of the sample video resolve to `https://www.youtube.com/watch?v=hWgJ1PpxP2Y`.

## Hamster queries

Completed sessions use the existing Hamster queue and sync settings. The popup's **Force Send Data** button sends completed sessions immediately. Each session is an event named `study.material` with `sessionId`, `url`, `startTime`, and `endTime` in the `data` JSON. `ts` is when Hamster received the row. The timestamps inside `data` are when the session happened.

```sql
SELECT *
FROM logs
WHERE username = 'shatayu' AND eventname = 'study.material';
```

For the individual session fields, use `data::jsonb ->> 'url'`, `data::jsonb ->> 'startTime'`, and `data::jsonb ->> 'endTime'` on those rows. Historical interview-prep events can be included with `eventname IN ('study.material', 'interview.youtube', 'interview.notion')`.

## Tests

Run `node --test` from the extension directory.
