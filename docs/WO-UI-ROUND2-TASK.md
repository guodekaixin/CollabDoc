# 工作单：前端 UI 第二轮修改

目标：CollabDoc 静态前端两处调整。(1) 所有模块面板的标题栏整栏可点击折叠/展开，保留一个箭头加“展开/收起”文字区分状态；(2) 在线成员从底部浮层入口改为常驻左侧导航栏的头像栈（最多 5 个 + 省略号），点上方箭头浮出完整名单。

范围：只改 `src/main/resources/static/` 下的 `index.html`、`style.css`、`layout.js`、`presence.js` 和 `scripts/check-frontend-ids.mjs`。不得改任何 Java 源码、后端协议、测试文件或其他文件。不要删除相邻 CSS 规则；报告里逐条列出任何删除块。

## 要求 1：所有折叠面板的标题栏整栏可点击

- 适用的五个面板：`doc-panel`、`comments-panel`、`history-panel`、`members-panel`、`presence-panel`（浮层内）。每个 `.panel-head` 内任意非交互区域点击即切换折叠；点击 `select`/`input`/`button`/`a` 不切换（注意 comments 头里有 `#comments-filter`）。
- 保留 `.panel-toggle` 按钮但改造它：由 24px 小方块改为含 chevron + 文字的横向 pill（箭头 + “展开”/“收起”）。文字反映当前状态：展开时显示“收起”，折叠时显示“展开”。
- `layout.js` 的 `setPanelCollapsed()` 同步更新 `.toggle-text` 文本、`.is-collapsed` 类和 `aria-expanded`；`initPanels()` 选择器由 `.sidebar .panel-toggle` 放宽到所有 `.panel-toggle`，并给每个 `.panel-head` 加 click 监听：`event.target.closest('select,input,button,a')` 为真则 return；落在 `.panel-toggle` 内也 return（避免与按钮自身 handler 双触发，由按钮 handler 处理）。`persistCollapsedPanels()` 保持只持久化 sidebar 内面板，不改。
- CSS：`.panel-head` 加 `cursor:pointer` 和轻微 hover 反馈；`.panel-toggle` 改为 `width:auto`、横向 `gap`、内边距的 pill；新增 `.toggle-text` 样式；折叠态箭头旋转规则改用 `.is-collapsed .toggle-icon`（原规则保留兼容）。

## 要求 2：在线成员移到导航栏

- 在 `.rail` 内、`.rail-tabs` 之后插入 `.rail-presence`：先一条 `.rail-sep` 分隔线（`role="separator"`），再放 `#presence-toggle` 按钮（从原 rail 底部 utility 位置移过来，删掉里面的 `rail-icon-dot` 小圆点和按钮上的 `rail-btn-utility` 类），按钮内含 `<svg class="toggle-icon"><use href="#i-chevron-down"></use></svg>` 与 `#rail-badge-presence`。`#theme-toggle` 仍留在底部并保留 `rail-btn-utility`。
- 新增 `<ul id="rail-presence-avatars" class="rail-presence-avatars">`。`presence.js` 在 `renderPresence()` 里同时渲染这个头像栈：复用现有 `colorFor()`/`initialOf()`，生成最多 5 个 `.rail-avatar`（圆形、内联背景色、首字母、`title` 为用户名）；用户数大于 5 时追加一个 `.rail-avatars-more` 显示三个点省略号；未登录时清空。popover 内 `#presence-list` 的完整名单（头像 + 用户名 + “（你）”）保持不变。
- `#presence-toggle` 的 chevron 默认向下（v），`[aria-expanded="true"]` 时 `transform: rotate(-90deg)` 显示为向右（>）。`initPresencePopover()` 打开/关闭时同步 `aria-expanded` 并驱动该 CSS；`#more-presence` 转发到 `#presence-toggle.click()` 的现有链路必须仍可用（移动端 rail 隐藏时也能开浮层）。
- `.presence-popover` 从底部改为锚定到 presence 区块旁：`openPopover()` 里按 `#presence-toggle` 的 `getBoundingClientRect()` 设置 `popover.style.top`（fixed 定位用 `rect.top`，绝对定位用 `rect.top + window.scrollY`），`bottom` 设为 `auto`；CSS 保留一个 `top` 兜底值。
- `initPresenceBadge()` 保持从 `.presence-count` 读人数写 `#rail-badge-presence`，并额外把按钮 `aria-label` 更新为“在线成员，N 人在线”。

## 验收

1. `node scripts/check-frontend-ids.mjs < /dev/null` 输出 OK，且脚本 `REQUIRED` 数组已加入 `rail-presence`、`presence-toggle`、`rail-presence-avatars` 三个 id。
2. `git diff --check` 无输出。
3. 把你实际运行的命令和真实输出贴回来，不要只描述改了什么。
