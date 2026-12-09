# WO-17 Work Order: Presence & Remote Cursor Frontend Integration

Working directory: C:/My Project/tentative/CollabDoc

## Goal
Wire the already-working awareness backend into the UI: show who is online in the current document, and render each collaborator's cursor position on the writing surface. Frontend only. No backend changes.

## Backend protocol (already implemented; do not change it)
Over the existing WebSocket (`/ws/doc/{docId}?token=...`):
- Client -> server: `{"type":"AWARENESS_UPDATE","cursor":{"lamport":N,"siteId":"S"},"selectionEnd":null}` (cursor/selectionEnd optional; a message with both null is a heartbeat).
- Server -> the newly joined session: `{"type":"AWARENESS_SNAPSHOT","users":[{"username":"u","cursor":{"lamport":N,"siteId":"S"}|null,"selectionEnd":null,"lastActive":123}]}`
- Server -> all OTHER sessions when someone joins/updates/leaves: `{"type":"AWARENESS","users":[ ... same full list ... ]}`
- A user disappears from the list when their socket closes. The server throttles UPDATE broadcasts to ~100ms.

## Files you may touch (only these)
1. `src/main/resources/static/index.html`
2. `src/main/resources/static/style.css`
3. `src/main/resources/static/presence.js` (NEW)
4. `src/main/resources/static/editor.js` (ONLY the bridge/handler additions below)
Do NOT touch crdt.js, comments.js, any Java file, schema.sql, or the existing 31 ids / 8 comment ids.

## editor.js additions (the ONLY change)
Inside the existing IIFE, extend the existing `window.CollabDocBridge` object with:
```js
sendAwareness: function (cursor, selectionEnd) {
  // send {type:'AWARENESS_UPDATE', cursor, selectionEnd} over the open socket;
  // no-op when the socket is not OPEN (awareness is ephemeral: never queue it).
},
getVisibleIds: function () {
  // return a plain copy of the internal visibleIds array as [{lamport, siteId}]
}
```
In `handleFrame`, add cases for `AWARENESS` and `AWARENESS_SNAPSHOT` that do:
`window.dispatchEvent(new CustomEvent('collabdoc:awareness', { detail: message }));` and then `break;` — they must NOT be applied to the CRDT.
Do not rename, remove, or restructure anything else in editor.js.

## HTML (index.html)
- Add ONE presence card as the FIRST child of `<aside class="sidebar">`, before the document panel:
  - `<section id="presence-panel" class="presence-panel panel">` with a `panel-head` (h2 在线 plus a small count), and `<ul id="presence-list" class="presence-list">` (empty state "暂无其他人在线").
- Add a remote-cursor overlay inside `<main class="editor-area">`, as a sibling of `#editor` (NOT inside #editor — the editor's textContent must stay clean):
  - `<div id="remote-cursors" class="remote-cursors" aria-hidden="true"></div>`
- Keep all existing ids and elements. Add `<script src="presence.js"></script>` after comments.js.

## Behaviour (presence.js)
1. Colour: a small fixed palette; pick a stable colour per username via a simple hash so a user keeps the same colour across sessions.
2. Sending our caret: listen to `document` `selectionchange` (only when the selection is inside #editor) and to `#editor` `input`. Throttle to at most one AWARENESS_UPDATE per 150ms. Use `CollabDocBridge.getAnchor()` for the caret CharId; if it is null skip. Send `{lamport, siteId}` as `cursor`, `null` as `selectionEnd`.
3. Receiving: on `collabdoc:awareness`, take `message.users` (a full list) and re-render:
   - `#presence-list`: one row per user — a coloured avatar circle with the first letter, the username, and "（你）" for the current user. When the list has only the current user (or is empty), show a muted "暂无其他人在线" row. Hide the whole card when logged out.
   - `#remote-cursors`: for every user whose username !== current username AND whose `cursor` is not null, map `cursor` to a text offset by finding its `{lamport,siteId}` in `CollabDocBridge.getVisibleIds()`. If found, place a coloured 2px caret bar plus a small name label at that character's position. Coordinates: create a Range over the editor's text node at [offset, offset+1], read `getBoundingClientRect()`, and convert to coordinates relative to `.editor-area` (subtract `.editor-area`'s rect and add scroll offsets). Remove markers for users no longer present. `pointer-events:none` on the overlay.
4. Housekeeping: on `collabdoc:state` (document change or logout) clear the remote-cursor overlay and reset the presence list. Re-position existing remote carets on editor `input`, `.editor-area` `scroll` and `window` `resize` (positions change as text reflows). Never throw on an empty document or before login.
5. The overlay must not intercept typing or clicks and must not alter `#editor`'s textContent.

## Style
Match the existing design system (`:root` variables, panel styling, radii, shadows). Presence card sits above 文档 in the sidebar and looks native. Remote caret bar ~2px wide with the user's colour and a tiny label with the username; subtle, not distracting. Ensure `.editor-area` is `position: relative` so the overlay anchors correctly, and the overlay spans the editor area with `pointer-events: none`.

## Acceptance (paste REAL output)
1. `node scripts/check-frontend-ids.mjs < /dev/null` -> `OK: all 31 required ids present`.
2. `grep -oE 'id="(presence-panel|presence-list|remote-cursors)"' src/main/resources/static/index.html | wc -l` -> 3.
3. `bash mvn17.sh test` -> 140/140 green.
4. `node --check src/main/resources/static/presence.js` -> syntax OK.
5. `git status --short` -> only index.html, style.css, editor.js, presence.js changed/added.
Do NOT git commit. Do NOT change crdt.js, comments.js, Java, or any existing id.
