# WO-22 Work Order: Click a comment to highlight its anchor in the editor

Working directory: C:/My Project/tentative/CollabDoc

## Problem (reported by the user)
It is impossible to tell WHERE a comment is anchored. Clicking a comment should visibly highlight that caret position in the editor (a bright bar).

## Scope
`src/main/resources/static/index.html`, `style.css`, `editor.js`, `comments.js`. No Java changes.

## Required changes
1. `index.html`: inside `<main class="editor-area">`, next to `#remote-cursors`, add:
   `<div id="anchor-flash" class="anchor-flash" aria-hidden="true"></div>`
2. `editor.js`: listen for a new window CustomEvent `collabdoc:focus-anchor` whose `detail` is `{lamport:number, siteId:string, orphaned:boolean}`.
   - Map the `{lamport,siteId}` to an index in `visibleIds` (same technique as `presence.js` `offsetOf`).
   - If found (and not `orphaned`), place a bright marker at that character: create a Range over the editor's single text node at `[offset, offset+1]`, read `getBoundingClientRect()`, convert to coordinates relative to `.editor-area` including scroll offsets, set `#anchor-flash` left/top/height, add class `active`, and remove it after 4 seconds (clear any previous timer). Also scroll the editor area so the marker is visible if needed.
   - If not found or `orphaned`, return `false` and do not flash.
   - Add `flashAnchor: function (anchor, orphaned)` to `window.CollabDocBridge` that dispatches this event and returns `true`/`false` synchronously so the caller can show a fallback message.
   - The marker must be `pointer-events:none` and must never change `#editor`'s textContent.
3. `comments.js`: make each rendered top-level/reply comment row clickable. On click (ignore clicks on 回复/解决/删除 buttons via `stopPropagation`), take the comment's `anchorLamport` / `anchorSiteId` / `orphaned` and call `CollabDocBridge.flashAnchor(...)`. If it returns false, show a short visible message in `#comment-message`: "原文已删除，无法定位" (or "该位置不在当前文档中").
4. `style.css`: `.anchor-flash` = 3px bright amber/red bar with a short `pulse` keyframe animation and a tiny label "评论锚点". Must be visually distinct from the blue presence carets. Mobile-safe.

## Acceptance (paste REAL output)
1. `node --check` on editor.js and comments.js -> syntax OK.
2. `bash mvn17.sh test` -> 140/140 green.
3. `check-frontend-ids.mjs` -> 31 ids still present; grep the new `anchor-flash` id.
4. `git status --short` -> only the 4 allowed frontend files changed.
Do NOT git commit. PM will verify by clicking a comment in a real browser.
