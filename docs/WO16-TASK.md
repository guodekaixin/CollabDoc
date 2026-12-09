# WO-16 Work Order: Comments Frontend Integration

Working directory: C:/My Project/tentative/CollabDoc

## Goal
Wire the already-working comment backend into the refactored UI: a comments panel that lists threads, creates a comment anchored to the current cursor character, replies, resolves and deletes, shows orphaned state, and respects roles. Frontend only. No backend changes.

## Files you may touch (only these)
1. `src/main/resources/static/index.html` — add the comments panel markup (keep every existing element and all 31 ids intact).
2. `src/main/resources/static/style.css` — add comment styles consistent with the existing design system (CSS variables in :root).
3. `src/main/resources/static/comments.js` — NEW file, all comment UI behaviour.
4. `src/main/resources/static/editor.js` — ONLY add the small bridge described below (do not change existing behaviour or logic).
Do NOT touch crdt.js, any Java file, schema.sql, or any other file.

## Backend contract (already implemented; do not change it)
Base: same origin. All endpoints need `Authorization: Bearer <token>` from localStorage key `collabdoc.token` (the same key editor.js uses). Body JSON; response JSON.
- `GET  /api/docs/{docId}/comments?resolved=all|true|false` -> `Comment[]`
- `POST /api/docs/{docId}/comments`  body `{content, anchorLamport, anchorSiteId, parentId?}` -> 201 `Comment`
- `POST /api/docs/{docId}/comments/{id}/resolve`  body optional `{resolved: true|false}` (absent = toggle) -> 200 `Comment`
- `DELETE /api/docs/{docId}/comments/{id}` -> 204
Comment JSON: `{id, docId, author, content, anchorLamport, anchorSiteId, parentId, resolved, createdAt, orphaned}`
- `parentId` null = top-level; replies point at their parent.
- `orphaned` true = the anchored character was deleted or never existed (show "原文已删除").
Errors: 401 invalid/missing token, 403 no role or not allowed, 400 validation. Always handle non-2xx with a readable Chinese message; never assume success.

## editor.js bridge (the ONLY change to editor.js)
At the end of the IIFE, expose a global:
```js
window.CollabDocBridge = {
  getSession: function () { return { docId: currentDocId, token: authToken, username: authUsername, role: currentRole }; },
  getAnchor: function () { /* see below */ }
};
```
- `getSession()` returns the current doc id, token, username and role from the existing IIFE variables.
- `getAnchor()` returns the CharId of the character at the current caret, as `{lamport, siteId}`, or `null` when the caret is not inside #editor or the document is empty. Use the existing `visibleIds` array (index -> CharId) and the DOM selection:
  - if `window.getSelection()` has a range whose start is inside #editor and the caret offset maps to a character, return `visibleIds[offset]`;
  - when the caret is at the very end (offset === visibleIds.length), return the LAST character's CharId;
  - return null otherwise. Only plain-text offsets are needed (the editor renders a single text node via textContent).
- Also, at the end of `updateDocUi()`, dispatch `window.dispatchEvent(new CustomEvent('collabdoc:state', { detail: { docId: currentDocId, role: currentRole, username: authUsername, loggedIn: Boolean(authToken) } }))` so comments.js can react to document/login/role changes.
Do not rename or restructure anything else in editor.js.

## UI (index.html)
Add ONE comments card inside the left sidebar (a sibling of the document switcher / members panel, NOT inside the members panel because comments are visible to every role). Keep these new ids:
- `comments-panel` (the card)
- `comments-filter` (a <select>: 未解决 / 全部 / 已解决; default 未解决? — use 全部 by default so a new comment is always visible)
- `comments-list` (the thread list container)
- `comment-anchor-hint` (small line describing the current anchor, e.g. "将评论添加到光标处" or "请先在文中放置光标")
- `comment-form` (the new-comment form)
- `comment-input` (textarea, maxlength reasonable)
- `comment-submit` (button)
- `comment-message` (inline status/notice)
Do NOT reuse or remove any of the 31 existing ids. Keep the script tags ordered: crdt.js, editor.js, then comments.js.

## Behaviour (comments.js)
1. On `collabdoc:state`: if logged in and docId is set, load comments for that doc; if logged out / no doc, clear the list and disable the form. Reload on docId change. Debounce duplicate events.
2. Load with `?resolved=all` once, then filter client-side by `#comments-filter` (未解决/全部/已解决). Render threads: top-level comments (parentId null) with their replies nested under them.
3. Each rendered comment shows: author, content, short time, an "原文已删除" badge when `orphaned`, a resolved style when `resolved`, and actions:
   - 回复 (everyone with a role, EXCEPT VIEWER),
   - 标记已解决 / 取消解决 (author or OWNER; hide for VIEWER),
   - 删除 (author or OWNER; hide for VIEWER).
   Use `#comments-filter` value + role from `CollabDocBridge.getSession()` to decide what to show; the server still enforces permissions, so also handle a 403 by showing a message.
4. New comment: on submit, `const a = CollabDocBridge.getAnchor();` — if null, show "请先在文档中把光标放到要评论的位置" in #comment-message and do not POST; otherwise POST with `{content, anchorLamport:a.lamport, anchorSiteId:a.siteId}`. On success clear the input, reload the list, show "已添加评论".
5. Reply: clicking 回复 reveals a small inline input under that comment; submit POSTs with `parentId` set to that comment id.
6. Resolve: POST without a body (toggle) or with `{resolved: !c.resolved}`; update the row.
7. Delete: confirm() then DELETE; reload.
8. VIEWER: can read the list but the new-comment form, reply, resolve and delete controls are disabled/hidden; if the server returns 403 show a clear message.
9. Show `comment-anchor-hint` updated from `getAnchor()` on caret changes (listen to `selectionchange` on document and `input` on #editor): a short "将评论添加到光标处" when an anchor is available, otherwise "请先在文中放置光标".
10. No console errors on an empty document, logged-out state, or when the panel has zero comments (show a friendly empty state like "暂无评论").

## Style
Match the existing design system: use the same :root CSS variables (accent, border, muted, surface, radius, transitions). Comments card should look native next to the document switcher and members card. Nested replies indented with a left border. Orphaned badge and resolved state visually distinct but calm. Ensure `[hidden] { display: none !important; }` still governs anything you mark hidden.

## Acceptance (paste REAL output)
1. `node scripts/check-frontend-ids.mjs` -> prints `OK: all 31 required ids present` (existing ids untouched).
2. `grep -oE 'id="(comments-panel|comments-filter|comments-list|comment-anchor-hint|comment-form|comment-input|comment-submit|comment-message)"' src/main/resources/static/index.html | wc -l` -> 8.
3. `bash mvn17.sh test` -> 140/140 green (proves no backend change).
4. `git status --short` -> only index.html, style.css, editor.js, comments.js changed/added.
Do NOT git commit. Do NOT change crdt.js or Java. Do NOT change existing 31 ids or the editor's CRDT logic.
