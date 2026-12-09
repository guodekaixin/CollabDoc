# WO-16 FIX-2: Comments must refresh orphaned state after edits

## Reproduction (found in manual browser testing)
1. Create a comment anchored to a character.
2. Delete that character in the editor.
3. The comment list still shows the old state (no "原文已删除" badge) until the page is reloaded. Orphaned is derived server-side at read time, so the list must be re-fetched after document edits.

Also: after a successful new-comment POST the list updates, but #comment-message shows nothing; a brief "已添加评论" confirmation is expected.

## Fix (ONLY src/main/resources/static/comments.js)
1. Listen for editor changes: attach a debounced handler (about 1000 ms) to the #editor `input` event (and optionally to the state change) that reloads the current document's comments with `?resolved=all` and re-renders with the active #comments-filter. Debounce so typing does not spam the server.
   - Do NOT reload while the user is actively typing inside the comments panel: if `document.activeElement` is an input/textarea inside #comments-panel, skip this refresh (a later edit will trigger it).
   - Keep the current filter selection and scroll behaviour stable across refreshes; do not clear the reply box the user is editing.
2. After a successful new-comment POST, set a visible confirmation in #comment-message ("已添加评论") that clears after ~3 seconds. Keep the existing error messages.
3. Do not change any other behaviour, ids, or files.

## Acceptance (paste REAL output)
- `bash mvn17.sh test` -> 140/140 green.
- `node scripts/check-frontend-ids.mjs < /dev/null` -> OK all 31.
- `node --check src/main/resources/static/comments.js` -> syntax OK.
- `git status --short` -> only static frontend files changed.
Do NOT git commit.
