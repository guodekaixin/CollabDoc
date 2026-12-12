# 工作单：前端 UI 第二轮-修订（精确版）

只改 `src/main/resources/static/` 下的 `index.html`、`style.css`、`layout.js`。不得改 `presence.js`、任何 Java、测试、其他文件。不做 git commit。

## 修订 1：折叠箭头方向 → 展开=∨(下)，收起=∧(上)

`style.css` 现有两处把收起箭头转成朝右（`rotate(-90deg)`）：
- 约 826 行 `.panel-toggle.is-collapsed .toggle-icon { transform: rotate(-90deg); }`
- 约 831 行 `.is-collapsed .toggle-icon { transform: rotate(-90deg); }`

两处都改为 `transform: rotate(180deg);`。展开态（无 `is-collapsed`）保持 chevron-down 原样，即朝下 ∨。
`#presence-toggle[aria-expanded="true"] .toggle-icon`（约 637 行）保持 `rotate(-90deg)` 不变（在线箭头仍是 收起=∨、展开=>）。

## 修订 2：去掉折叠控件的文字与方框

`index.html`：删除 `doc-panel`(约290行)、`comments-panel`(约327)、`history-panel`(约356)、`members-panel`(约390) 四个 `.panel-toggle` 按钮内的 `<span class="toggle-text">收起</span>`。每个按钮只保留 `<svg class="toggle-icon">`。

`style.css` 的 `.panel-toggle`（约 784-803 行）改为裸箭头按钮：
- 删除 `border`、`background`、`border-radius`、`padding`、`width:auto`、`gap`、`margin-left:2px`；
- 设为 `width: 24px; height: 24px; display: inline-flex; align-items:center; justify-content:center; background: transparent; border: none; color: var(--muted);`；
- 保留 `position: relative`、`cursor: pointer`、`::after`（`inset:-4px`）。
- `.panel-toggle:hover`（约 835-839 行）只保留 `color: var(--text);`，删掉 `background` 和 `border-color`，避免再出现色块/边框。
- `.panel-toggle:active`（约 841-843）保留。
- `.toggle-text`（约 819-823 行）已无引用，保留或删除均可，报告注明即可。

不要改 `.panel-head`（已 `cursor:pointer`、整片可点）、`.panel.collapsed` 的隐藏规则。

## 修订 3：在线详情窗口——点标题区域收回

`index.html`：删除 `#presence-panel`(约428-437) 头部的 `<button class="panel-toggle" ...>...</button>`（约 432 行整行删除），保留 `<h2>在线</h2>`、`<span class="presence-count panel-sub">`、`<ul id="presence-list">`。

`layout.js`：
- `initPanels()`（约 104-107）：选择器从 `document.querySelectorAll('.panel-toggle')` 改回 `document.querySelectorAll('.sidebar .panel-toggle')`，只初始化 doc/comments/history/members 四个侧栏面板，不碰浮层里的 presence-panel。
- `initPresencePopover()`（约 535-593）：在 `closePopover` 定义之后、`toggle.addEventListener` 之前，增加：
  ```js
  var panelHead = popover.querySelector('#presence-panel .panel-head');
  if (panelHead) {
    panelHead.addEventListener('click', function () { closePopover(true); });
  }
  ```
  这样点在线窗口标题区域（h2/计数那一行）即收回，`#presence-toggle` 的 aria-expanded 会由 closePopover 同步为 false，箭头从 `>` 变回 `v`。

rail 头像栈 `#rail-presence-avatars`（最多 5 个 + 省略号）与 `presence.js` 保持不动。

## 验收（贴真实命令与输出，不要只描述）

1. `node scripts/check-frontend-ids.mjs < /dev/null` → 应输出 `OK: all 34 required ids present ...`（presence-panel 的 id 仍在；删的是它内部按钮不是 id）。
2. `git diff --check` → 无输出。
3. `node --check src/main/resources/static/layout.js` → 无输出（语法通过）。
