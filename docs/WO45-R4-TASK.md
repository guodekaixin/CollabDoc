# WO-45 / R4 历史 Diff 与恢复视觉对齐 工作单

目标：把版本历史面板的 Diff 视图对齐参考原型的嵌套子视图与“返回列表”交互；保持真实后端数据、真实恢复流程与既有键盘/无障碍契约。

范围：仅 `index.html`（history-diff 头部）、`history.js`（子视图切换与返回按钮）、`style.css`（只加 Diff 头部/返回按钮样式）。禁止改 `crdt.js` / `editor.js` / `layout.js` / `comments.js` / `presence.js`；不改 31 个必留 id；不改 `#history-diff-close` 的 id、aria-label、24px 尺寸；不改恢复弹窗打开/关闭时机、`setRestoreBackgroundInert()`、焦点循环与 Esc 行为；不改任何 JS 数据请求与 API 路径；不引入 CDN/依赖。

要求：
1. HTML：在 `#history-diff` 的 `.history-diff-head` 内、`#history-diff-title` 之前新增按钮：
```
<button id="history-diff-back" class="history-diff-back" type="button">返回列表</button>
```
保留原有标题、`#history-to` 选择器与 `#history-diff-close` 关闭按钮。
2. `history.js`：用现有 `diffOpen` 作为唯一状态，新增 `applyDiffView()`：diff 打开时 `#history-diff.hidden = false` 且 `#version-form.hidden = true`、`#version-list.hidden = true`；关闭时反之（表单与列表显示，diff 隐藏）。在 `selectVersion()`、`closeDiff()`、`clearAll()`、`applySession()` 的 `docChanged` 分支统一调用它，不要保留散落的 `diffPanel.hidden = ...` 直接赋值。
3. 返回按钮点击：调用 `closeDiff()`，若有匹配的 `#version-list .version-item[data-version-no]`（当前 `selectedVersionNo`）则把焦点给它；保留列表选中高亮。不要删除版本、不要触发恢复、不要清 token。
4. 视觉：`style.css` 只加 `.history-diff-back` 与 `.history-diff-head` 的样式：头部用 `var(--surface-subtle)` 底、`var(--border)` 边框、`var(--radius-sm)` 圆角、适度内边距；返回按钮用 `var(--accent)` 文字、至少 32px 高、hover/focus 可见；标题与选择器保持可读、窄屏不横向溢出。Diff 行、恢复按钮、恢复弹窗样式不动。
5. 所有差异数据仍来自现有 `/diff` 接口，禁止写死示例行或假版本号。

验收（贴真实输出）：
- `bash mvn17.sh test` -> `Tests run: 152, Failures: 0, Errors: 0, Skipped: 0`；`BUILD SUCCESS`
- `node scripts/check-frontend-ids.mjs` -> `OK: all 31 required ids present`
- `grep -c 'id="history-diff-back"' src/main/resources/static/index.html` -> 1
- `bash mvn17.sh process-resources -q` 同步静态资源

不要执行 `git commit` / `git push`，PM 自行提交。提交前：运行验收命令，把真实输出贴回来。不要只描述你改了什么。
