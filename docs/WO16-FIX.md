# WO-16 FIX: Comment anchor is lost when the user clicks the comment input

## Reproduction (found in manual browser testing)
1. Type text in the editor (e.g. "CollabDoc comment test").
2. Put the caret mid-text, then click the comment input (#comment-input).
3. The caret leaves #editor, so `CollabDocBridge.getAnchor()` returns null.
4. The anchor hint flips to "请先在文中放置光标" and submitting the comment silently fails: no comment is created and #comment-message stays empty.

## Root cause
`comments.js` calls `getAnchor()` live on every `selectionchange`, so focusing the comment textarea destroys the anchor. There is no cache of the last valid anchor, and the submit handler's no-anchor branch does not surface a visible message.

## Fix (ONLY src/main/resources/static/comments.js)
1. Add `var lastAnchor = null;`.
2. In `updateAnchorHint()`:
   - If `getAnchor()` returns a valid `{lamport, siteId}`, store it in `lastAnchor` and show "将评论添加到光标处" with `dataset.state = 'ready'`.
   - Else, if `lastAnchor` is not null, show "将评论添加到上次光标处" with `dataset.state = 'ready'` (keep the submit button enabled).
   - Else keep the existing idle messages ("请先登录后再评论" / "请先打开文档" / "只读权限，可查看评论" / "请先在文中放置光标").
3. In the new-comment submit handler: `var anchor = getAnchor() || lastAnchor;`. Only show "请先在文档中把光标放到要评论的位置" when BOTH are null. Never fail silently: whenever the POST is not attempted show a message in #comment-message; on any non-2xx show the error in #comment-message.
4. Clear `lastAnchor = null` when the document changes (a `collabdoc:state` event whose `docId` differs from the current doc) and on logout.
5. Do not change anything else. Do not touch any other file.

## Acceptance (paste REAL output)
- `bash mvn17.sh test` -> 140/140 green (no backend change).
- `node scripts/check-frontend-ids.mjs < /dev/null` -> `OK: all 31 required ids present`.
- `git status --short` -> only the static frontend files.
Do NOT git commit.
