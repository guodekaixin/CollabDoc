# WO-44 / R3 文档面板快速切换工作区 工作单

目标：在文档面板增加“最近打开”列表，用 localStorage 按账号记录最近成功打开的文档，点击即可用现有真实流程切换；不改后端、不造假数据。

范围：仅 `index.html`（doc-panel 内新增区块）、`editor.js`（新增存储/渲染/事件，复用现有 `enterDoc()`）、`style.css`（只加最近列表样式）。禁止改其他 JS（尤其 `crdt.js` / `history.js` / `layout.js`）、31 个必留 id、P5 评论 DOM、恢复弹窗时机、任何尺寸/断点/字号；不引入 CDN 或依赖。

要求：
1. HTML：在 `#doc-form` 之后、`#doc-message` 之前新增区块，且只新增这两个 id：
```
<div id="recent-docs" class="recent-docs" hidden>
  <div class="recent-docs-head"><span class="recent-docs-title">最近打开</span></div>
  <ul id="recent-docs-list" class="recent-docs-list"></ul>
</div>
```
不得改动已有 id。
2. `editor.js`：新增 `const RECENT_KEY_PREFIX = TOKEN_KEY.replace(/token$/, 'recentDocs') + '.';`，逐账号 key 为前缀加 `authUsername`。用现有 `readStorage` / `writeStorage` 读写 JSON 字符串数组。新增 `rememberRecentDoc(doc)`：先 trim，过滤空值、长度超过 128、包含 `/` 的项，去重，最多保留 6 条，最新在前，写回后调用 `renderRecentDocs()`。只在两个真实成功点调用：`checkAccess()` 的 `if (role)` 分支里 `currentRole = role;` 之后，以及 `confirmClaim()` 的 `if (role)` 分支里 `currentRole = role;` 之后。不要在其他地方写入。
3. `renderRecentDocs()`：未登录或列表为空时设置 `#recent-docs.hidden = true`；否则显示，并用 `textContent` 生成 `li > button.recent-doc[data-doc]`，按钮文字是文档 ID，顺序与存储一致。按钮点击调用 `enterDoc(id, { history: 'push' })`，不得伪造角色或直接改 `currentDocId`。禁止 `innerHTML`。
4. 在 `applyAuthState()` 末尾调用 `renderRecentDocs()`；登出清 token 后经由 `applyAuthState` 隐藏列表。登录、登出、刷新后状态一致。
5. `style.css`：只新增 `.recent-docs` / `.recent-docs-head` / `.recent-docs-title` / `.recent-docs-list` / `.recent-doc` 样式，使用现有 token；按钮至少 32px 高，hover/focus 可见，窄屏不横向溢出；不改 `.doc-form` / `.doc-actions` 现有尺寸。

验收（贴真实输出）：
- `bash mvn17.sh test` -> `Tests run: 152, Failures: 0, Errors: 0, Skipped: 0`；`BUILD SUCCESS`
- `node scripts/check-frontend-ids.mjs` -> `OK: all 31 required ids present`
- `grep -c 'id="recent-docs"' src/main/resources/static/index.html` 与 `grep -c 'id="recent-docs-list"' src/main/resources/static/index.html` 均为 1
- 无 CDN / 无新依赖；`bash mvn17.sh process-resources -q` 同步静态资源

不要执行 `git commit` / `git push`，PM 自行提交。提交前：运行验收命令，把真实输出贴回来。不要只描述你改了什么。
