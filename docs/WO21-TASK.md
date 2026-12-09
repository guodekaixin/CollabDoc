# WO-21 Work Order: Optional restore checkpoint + delete version

Working directory: C:/My Project/tentative/CollabDoc

## Problem (reported by the user)
Every restore automatically creates a new "pre-restore checkpoint" version. The user does not want this every time, and there is no way to delete a saved version.

## Required backend changes
1. `VersionService`: add an overload `restore(String docId, int versionNo, String username, boolean checkpoint)`. Keep the existing 3-arg method delegating to `true` for compatibility. When `checkpoint == false`, do NOT call `createInternal(...)` and set `RestoreResult.newVersionNo` to `0`. When `true`, keep the current behaviour.
2. `VersionController.restore`: accept an optional JSON body `{"checkpoint": true|false}` (record `RestoreRequest(Boolean checkpoint)`); default to `true` when body is absent or field is null. Pass the value to the new service overload. Update the endpoint Javadoc.
3. `VersionRepository`: add `int delete(String docId, int versionNo)` using plain JdbcTemplate, following the existing style. (The class comment currently says "no delete operation" - update that comment.) Version rows are independent of `op_log`, so deleting one does not affect document history.
4. `VersionController`: add `DELETE /api/docs/{docId}/versions/{versionNo}` -> `204`. Permission: OWNER only (use `requireRole` then compare with `DocRole.OWNER`, returning the existing 403 `AccessDeniedException` message). A missing version should return 404 via `VersionNotFoundException`. Handle it with the existing `@ExceptionHandler`s.
5. Add/adjust unit + controller tests in `src/test/java/com/collabdoc/version/` for: checkpoint=false does not create a version and returns newVersionNo=0; checkpoint=true still creates one; delete as OWNER returns 204 and the version disappears from list; delete as EDITOR/VIEWER returns 403; delete unknown version returns 404.

## Required frontend changes (`src/main/resources/static/history.js` + `index.html`)
6. Restore confirmation must let the user choose. Add a small inline confirm area inside `#history-diff` (NOT `window.confirm`):
   - `<label><input type="checkbox" id="restore-checkpoint"> 同时保存当前内容为可回退版本</label>` - default UNCHECKED
   - buttons `#restore-confirm` (恢复) and `#restore-cancel` (取消)
   - Clicking 恢复到此版本 opens this area; clicking confirm sends `{checkpoint: checkbox.checked}`; clicking cancel closes it. Keep the old `#version-restore` button id.
   - Success message: if `newVersionNo === 0` show "已恢复 vN，追加 X 个操作（未创建检查点）"; otherwise keep the existing checkpoint message.
7. Version list: for OWNER only, add a small 删除 button to each version row. Clicking it requires `window.confirm('删除版本 vN? 不影响文档内容和操作日志。')`, then calls the new DELETE endpoint, refreshes the list, and closes the diff if the selected version was deleted. VIEWER/EDITOR do not see the button.

## Acceptance (paste REAL output)
1. `bash mvn17.sh test` -> all green (report exact count).
2. `node --check src/main/resources/static/history.js` -> syntax OK.
3. `git status --short` -> only version Java files, version test files, history.js and index.html changed.
4. List the exact new/changed API endpoints and the default checkpoint value.
Do NOT git commit. PM will verify in a real browser.
