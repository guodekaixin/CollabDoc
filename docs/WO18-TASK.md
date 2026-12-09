# WO-18 Work Order: Version History Frontend Integration

Working directory: C:/My Project/tentative/CollabDoc

## Goal
Wire the existing version-history backend into the UI. Frontend only. No Java, no CRDT changes.

## Backend contract (already implemented; do not change)
All endpoints take `Authorization: Bearer ***公开
- `POST /api/docs/{docId}/versions` with body `{"label":"..."}` (or empty body) -> `201` `VersionSummary`
- `GET /api/docs/{docId}/versions` -> `200` `[VersionSummary]`
  `VersionSummary = {versionNo:int, opCount:int, createdBy:String, label:String|null, createdAt:ISO-instant, preview:String}`
- `GET /api/docs/{docId}/versions/diff?from=N&to=current|M` -> `200` `VersionDiff`
  `VersionDiff = {from:int, to:String, additions:int, deletions:int, lines:[{type:"equal"|"add"|"remove", text:String}]}`; additions/deletions are LINE counts.
- `POST /api/docs/{docId}/versions/{N}/restore` -> `200` `{restoredVersionNo:int, appendedOperations:int, newVersionNo:int}` (restoring appends operations only; `newVersionNo` is the automatic pre-restore checkpoint that can restore the old content)
- Permissions: list/diff any role; create/restore OWNER or EDITOR only (VIEWER gets 403). 401 for missing/invalid token, 403 for no access, 404 for unknown version.
- Restoring broadcasts the appended ops to the live room, so the editor content updates itself through the existing WebSocket path. Do NOT add any manual editor reload.

## Files you may touch (only these)
1. `src/main/resources/static/index.html`
2. `src/main/resources/static/style.css`
3. `src/main/resources/static/history.js` (NEW)
You should NOT need to change editor.js or crdt.js. If you think you must, STOP and report instead. Do not touch comments.js, presence.js, any Java file, or any existing DOM id.

## HTML (index.html)
Add ONE version-history card to `<aside class="sidebar">`, AFTER the members panel and BEFORE the comments panel:
```html
<section id="history-panel" class="history-panel panel" ...>
  <div class="panel-head"><h2>版本历史</h2><span id="history-count" class="panel-sub">0</span></div>
  <form id="version-form"> <input id="version-label" ...> <button id="version-create" ...>保存当前版本</button> </form>
  <ul id="version-list" class="version-list"></ul>
  <p id="version-message" class="notice" role="status" aria-live="polite"></p>
  <div id="history-diff" class="history-diff" hidden>
    <div class="history-diff-head">
      <strong id="history-diff-title">版本对比</strong>
      <select id="history-to"> ... </select>
      <button id="history-diff-close" type="button">关闭</button>
    </div>
    <div id="history-diff-body" class="history-diff-body"></div>
    <button id="version-restore" class="doc-btn" type="button">恢复到此版本</button>
  </div>
</section>
```
Exact ids required (keep them verbatim): `history-panel`, `history-count`, `version-form`, `version-label`, `version-create`, `version-list`, `version-message`, `history-diff`, `history-diff-title`, `history-to`, `history-diff-close`, `history-diff-body`, `version-restore`.
Keep all 31 existing ids and the 8 comment ids and the 3 presence ids unchanged.

## Behaviour (history.js)
1. Session: use `window.CollabDocBridge.getSession()` (returns `{username, docId, token, role, loggedIn?}` or similar). Reload the version list on `collabdoc:state` (login, logout, document change) and once at startup. When logged out, hide the card and clear everything.
2. List: `GET /api/docs/{docId}/versions`. Render newest-first (server already sorts). Each row: `v{versionNo}`, label (or "未命名"), author, local time from `createdAt`, `preview` (one line, ellipsis), and `opCount` ops. Clicking a row selects that version, opens the diff panel and loads the diff. Clicking the selected row again just reopens it.
3. Diff: `GET /api/docs/{docId}/versions/diff?from={selectedNo}&to={history-to.value}`. `#history-to` is a dropdown containing "当前" (`current`) plus every other version number from the fetched list, defaulting to `current`. Render each `DiffLine` as a row with a `+` / `-` / space prefix and CSS class `diff-add` / `diff-remove` / `diff-equal`. Show `+{additions} / -{deletions} 行` in `#history-diff-title`. Use `textContent` (never innerHTML with server text) and keep long lines scrollable. Empty diff shows a friendly message.
4. Create: `POST /api/docs/{docId}/versions` with `{"label": value of #version-label}`; on 201 clear the label, show "已保存 vN", refresh the list, and keep the currently opened diff if any.
5. Restore: only for OWNER/EDITOR. Disable `#version-restore` for VIEWER (from `getSession().role`) with a title explaining why. On click, use `window.confirm('恢复到此版本?\n当前内容会自动保存为一个可回退的版本。')`. On confirm `POST /api/docs/{docId}/versions/{N}/restore`; show "已恢复 vN，追加 X 个操作，检查点 vM（可再次恢复以撤销）", refresh the list and re-open the diff. Do NOT touch the editor: the WebSocket broadcast will update it.
6. Permission/error handling: 401 -> show "登录已失效，请重新登录"; 403 -> "无权进行此操作"; 404 -> "版本不存在"; other -> show `error` field. Never throw on an empty document or before login.
7. Keep all network calls `fetch` with the Bearer token; never expose the token in the DOM or logs.

## Style
Match the existing design tokens. The history card must look native beside 成员与授权 and 评论. Diff rows: green tint for add, red tint for remove, muted equal, monospace text, horizontal scroll for long lines, constrained max height with vertical scroll. Restore button visually marked as a cautious action but not scary (an explicit confirm already exists). Mobile width must not cause horizontal page scroll.

## Acceptance (paste REAL output)
1. `node scripts/check-frontend-ids.mjs < /dev/null` -> `OK: all 31 required ids present`.
2. `grep -oE 'id="(history-panel|version-list|history-diff|history-to|history-diff-body|version-restore)"' src/main/resources/static/index.html | wc -l` -> 6.
3. `bash mvn17.sh test` -> 140/140 green.
4. `node --check src/main/resources/static/history.js` -> syntax OK.
5. `git status --short` -> only index.html, style.css and new history.js changed/added (plus the already-untracked WO18-TASK.md).
Do NOT git commit. Do NOT change editor.js, crdt.js, comments.js, presence.js, Java, or any existing id.
