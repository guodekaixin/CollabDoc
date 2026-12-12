# 工作单：样式层阶段 2（行内样式端到端）

## 目标
让 OWNER/EDITOR 能选中正文后设置粗体、斜体、下划线、字号、颜色，样式通过 WebSocket 实时同步；VIEWER 只能看到样式，不能改。

## 范围
- 可改：`src/main/resources/static/index.html`、`style.css`、`editor.js`、`presence.js`、`scripts/check-frontend-ids.mjs`；`src/main/java` 下 `gateway/DocWebSocketHandler.java` 及 `StyleWebSocketDispatchTest.java`（只加 `STYLE_BATCH` 协议）。
- 不改：`crdt.js`、`comments.js`、`history.js`、`layout.js`、`ui-select.js`、REST/StyleService/schema、`pom.xml`。
- 不实现段落属性；`paragraph.*` 属性保持可存储但不渲染，留给阶段 3。

## 关键设计
1. 前端维护 `charStyles`：key 为 `lamport + '|' + siteId`，value 为 `{attr: {value, lamport, siteId}}`。收到样式操作按 `(lamport, siteId)` 做 LWW；服务端返回全量数组，逐条合并。
2. `renderFromCrdt()` 不再 `editor.textContent = text`，改为按样式 run 生成 `<span data-style-run="1">`。`editor.textContent` 必须仍与 `crdt.content()` 完全一致；空文档仍是空字符串。
3. 保留光标/选区：写 `captureSelectionOffsets()` 与 `restoreSelection(start, end)`，用文本节点扁平偏移在 span 之间还原；`restoreCaretAt()` 改为遍历文本节点，不能假设 `editor.firstChild` 是唯一文本节点。
4. `normalizeEditorDom()` 允许带 `data-style-run` 的 span；只把其他元素（div/br/img 等）压平为纯文本，压平后按需重渲染。
5. 选区换成 CharId：用 `visibleIds`。工具栏只对非空选区生效；光标折叠时提示“先选中文字”。选区超过 500 个样式操作时按 500 分块发送。
6. 新字符继承：`diffToOperations` 产生的 INSERT，按 `refId` 的有效行内样式生成对应样式操作；有继承样式时本地重渲染并还原选区，保证在粗体中间继续输入仍是粗体。
7. WS 协议：前端批量发 `{"type":"STYLE_BATCH","ops":[...]}`。后端在 `DocWebSocketHandler` 增加该分支：VIEWER 拒绝；`ops` 为 1 到 500 个，逐个解析成 StyleOp 并把 docId 规范为会话 docId；全部通过后逐个 apply；成功后原样广播给其他成员。非法帧回 ERROR 不断连。单条 `STYLE_SET` 保持兼容。

## UI
- 在 `.editor-area` 内、`#editor` 之前加 `#style-toolbar`：`#style-bold`、`#style-italic`、`#style-underline`、`#style-size`（select）、`#style-color`（input type=color）。
- 字号选项：`字号`（value 空）、12、14、16、18、22、24、32。`ui-select.js` 会自动包装这个 select；不要改 ui-select.js。
- 工具栏按钮用 `mousedown` preventDefault 保住选区；点击应用。`applyEditorPermission()` 同步禁用/启用工具栏；VIEWER 只能看。
- 选中文字变化时更新按钮 `aria-pressed` 与字号/颜色当前值；混选时字号显示空值。
- 样式沿用现有 CSS 变量，不引入新颜色体系；桌面 1280px 与手机 390px 不横向溢出。

## 测试与验收
- 新增或修改 `StyleWebSocketDispatchTest`：批量帧被 apply 并原样广播；VIEWER 收到 ERROR 且不写入；超过 500 条 ERROR。
- `bash mvn17.sh test` 全绿，贴出真实输出（含 `Tests run` 与 `BUILD SUCCESS`）。
- `node --check src/main/resources/static/editor.js`、`node --check src/main/resources/static/presence.js` 通过。
- `node scripts/check-frontend-ids.mjs` 通过，且新 id 已加入 REQUIRED。
- `git diff --check` 无输出；敏感信息与双花括号占位符扫描无命中。

## 浏览器验收（PM 负责，你只需保证页面可加载）
双用户打开同一文档：A 选中文字加粗、改字号和颜色，B 立即看到同样样式；B 刷新后样式保持；A 在加粗文字中间继续输入，新字符仍加粗；评论锚点和远端光标位置不因 span 渲染而错位；VIEWER 工具栏不可用；0 个 JS 报错。
