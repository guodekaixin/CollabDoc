# WO-24 Task: Three UI improvements

## Scope
Front-end only. Files allowed:
- `src/main/resources/static/index.html`
- `src/main/resources/static/style.css`
- `src/main/resources/static/history.js`
- `src/main/resources/static/comments.js`

Do NOT touch Java, crdt.js, editor.js, presence.js, layout.js.
Do NOT git commit. Keep ALL existing DOM ids intact.

## Requirement 1: restore confirmation becomes a modal popup
Today `#restore-confirm-area` sits inline inside `#history-diff`.
Make it a modal that drops in from the top and rests slightly above center.

- In `index.html`, move `#restore-confirm-area` out of `#history-diff` to be a
  direct child of `body` (near the end). Add a sibling backdrop element
  `<div id="restore-modal-backdrop" class="restore-modal-backdrop" hidden></div>`.
  Keep these ids unchanged: `restore-confirm-area`, `restore-checkpoint`,
  `restore-confirm`, `restore-cancel`.
- In `style.css`, restyle `.restore-confirm` as `position: fixed`, horizontally
  centered, vertically at about 18vh from top, with a drop-in keyframe animation
  (fade + translateY from -24px). Style `.restore-modal-backdrop` as a fixed
  full-screen translucent dark layer. Give the modal a clear card look (surface
  bg, border, radius, shadow, padding). Make sure it renders above the sidebar
  and editor (high z-index). Respect `prefers-reduced-motion`.
- In `history.js`, keep using the `hidden` attribute:
  - when showing the confirm area, also unhide the backdrop.
  - when hiding it (cancel, successful restore, switching diff), also hide the
    backdrop.
  - clicking the backdrop acts like Cancel.
  - Pressing Escape closes it.
  Do not change the restore API logic or the checkpoint default (false).

## Requirement 2: comment title = index + text before the anchor
Today each comment card shows author + time + content, with no location label.
Add a title line to every comment root and reply:
`#<序号>  <光标前方的部分文本>`

- In `comments.js`, inside `renderComment`, add a title element (e.g.
  `div.comment-title`) above the body. It must contain:
  - a sequence label like `#1`, `#2`, ... assigned in render order across the
    visible root list and their replies (build a counter in `renderComments`
    and pass the number down through `renderComment`).
  - a short preview of the document text just BEFORE the comment's anchor.
- Compute the preview via `window.CollabDocBridge.getVisibleIds()` (array of
  `{lamport, siteId}`, index i = i-th visible character). Find the index whose
  pair matches `comment.anchorLamport` / `comment.anchorSiteId`. Take the last
  24 characters of `editorEl.textContent` before that index, trim whitespace,
  collapse newlines/spaces, and append an ellipsis when truncated or when text
  follows the anchor. If the anchor is not found or `orphaned`, show
  `(原文已删除)` instead. Never let this throw when the bridge is missing.
- Add a `title` attribute on the element with the full preview for hover.
- Keep the existing click-to-highlight behaviour working.

## Requirement 3: top gradient layer on UI modules
- In `style.css`, give `.panel` a top gradient strip using a `::before`
  pseudo-element: 3px tall, full width, single-hue gradient from the theme
  accent color to transparent, so each module reads as a distinct card.
  Use a single color (the existing accent / --accent), no multi-color rainbow.
  Ensure `position: relative` on `.panel` so the strip sits correctly and does
  not overlap the collapse button.

## Acceptance checks (paste REAL output)
1. `node --check src/main/resources/static/history.js < /dev/null`
2. `node --check src/main/resources/static/comments.js < /dev/null`
3. `node scripts/check-frontend-ids.mjs < /dev/null`  (all 31 ids present)
4. `bash mvn17.sh test`  -> 148/148 green
5. `git status --short` showing only the 4 allowed files changed (plus this doc)
