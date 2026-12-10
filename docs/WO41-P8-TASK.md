# WO-41 · 前端优化方案 P8（可访问性收口 + 图标 + 文案）

> 方案出处：`src/main/resources/static/CollabDoc-前端界面优化方案.md` 第 4.9 节（P8）。
> 本单是 P0-P7 之后的收尾阶段，只做收口，不新增功能、不改视觉风格、不引入依赖。

## 目标

用内联 SVG symbol 替换字符图标、补齐键盘可达（侧栏拖拽条、恢复版本模态、评论卡片）、
把对比度不足的占位符改成合格 token、统一角色/状态/空态文案、把动效收敛到一套时长档位。

## 允许改动的文件

- `src/main/resources/static/index.html`
- `src/main/resources/static/style.css`
- `src/main/resources/static/layout.js`
- `src/main/resources/static/editor.js`
- `src/main/resources/static/history.js`
- `src/main/resources/static/comments.js`
- `src/main/resources/static/presence.js`

## 硬约束

1. 不引入图标库、不加 CDN、不加依赖。图标一律内联 `<symbol>` + `<use>`。
2. 不删除、不改名任何现有 id 与 class（`scripts/check-frontend-ids.mjs` 的 31 个 id 必须全在）。
   新增 class 可以，例如 `icon`、`icon-sm`、`toggle-icon`、`icon-sprite`、`comment-action-resolve`。
3. 不改既有中文文案的语义，只按本单 D 节统一术语、拆长句。
4. 不改 `.restore-confirm` 的打开/关闭时机，只增强焦点管理与背景 inert。
5. 不改 `.editor:empty::before` 的 5 条受保护文案（输入/登录/只读/校验中/无权限）。
6. 不改 P5 评论卡片结构（`comment-head` 里 title 在 time 前面、正文 `作者名：内容`）。
7. 不动 `crdt.js`；不动 `style.css` 里 P0-P7 已验收的尺寸取值（页头 56/52、rail 56、侧栏 380、
   画布 999、编辑器 720/17px、移动动作栏 48、抽屉 520），本单只允许 `panel-toggle` 由 22px 提到 24px。

## A. 图标系统（index.html + style.css + layout.js）

A1. `index.html` 的 `<body>` 第一行插入图标精灵（`aria-hidden="true"`、`focusable="false"`、
    视觉尺寸 0），定义 24x24、`stroke-width="1.75"`、`stroke="currentColor"`、`fill="none"`、
    圆角端点的 symbol：

    i-brand        文档轮廓 + 右上角两个协作点
    i-doc          文档
    i-comment      对话气泡
    i-history      带指针的时钟（版本历史）
    i-users        两个人形（成员）
    i-theme        半填充圆（主题）
    i-chevron-down V 形箭头
    i-close        X
    i-check        对勾
    i-plus         加号
    i-lock         锁

A2. 替换清单（保留外层 class，图标放在原字符的位置）：

    - 品牌：`.logo` 里的 `◆` 换成 `<svg class="icon"><use href="#i-brand"></use></svg>`，
      `.logo` 由「字符 + 颜色」改成「28x28 圆角方块 + 白字图标」（背景用 `var(--accent)`），
      暗色下同色即可（保持与主按钮一致的 #4f46e5）。
    - rail 四个 tab：`.rail-icon` 的 `D`/`C`/`H`/`M` 换成对应 svg（i-doc/i-comment/i-history/i-users），
      直接让 `<svg class="rail-icon">` 承载 24x24，删掉原来的 `font-size` 依赖。
    - 主题按钮：`◐` 换成 `<svg class="rail-icon"><use href="#i-theme">`。
    - 面板折叠按钮：文本 `-`/`+` 换成 `<svg class="toggle-icon"><use href="#i-chevron-down">`；
      `layout.js` 的 `setPanelCollapsed` 不再写 `textContent`，改为切换
      `button.classList.toggle('is-collapsed', collapsed)`（`aria-expanded` 照旧写）。
      CSS：`.panel-toggle .toggle-icon` 160ms 过渡，`.panel-toggle.is-collapsed .toggle-icon`
      旋转 -90deg。
    - 差异关闭按钮 `#history-diff-close`：文字「关闭」换成 i-close 图标，补 `aria-label="关闭"`
      与 `title="关闭"`。
    - 登录对话框关闭按钮 `#auth-dialog-close`、抽屉关闭按钮 `#sheet-close`：`×` 换成 i-close，
      `aria-label` 保留原值。
    - 评论「解决 / 取消解决」：`comments.js` 的 `actionButton(label, handler, variant)` 传 `'resolve'`，
      得到 `comment-action-resolve`，用 CSS mask 在文字前放 i-check（`background-color: currentColor` +
      `-webkit-mask` + `mask`，data URI 内联 SVG，不新增请求）。

A3. 所有图标按钮必须有 `aria-label` 或可见文字；图标按 24x24 画出，热区不小于 24x24
    （`.panel-toggle` 视觉 24，热区用 `::after { inset: -4px }` 扩到 32；移动端沿用现有的 -12px/44）。

## B. 键盘可达

B1. `#sidebar-resizer`（已有 `role="separator" aria-orientation="vertical"`）：
    加 `tabindex="0"`、`aria-label="调整侧栏宽度"`、`aria-valuemin/max/now`（值取实际像素宽，
    min 280、max 560，与拖拽逻辑的上下限一致，以代码里的常量为准）。
    `layout.js` 里新增键盘处理：ArrowLeft/ArrowRight 每次 16px，Shift 加方向键 64px，
    Home/End 到 min/max；拖拽、双击复位、初始化、键盘调整后都要同步 `aria-valuenow`。
    补 `:focus-visible` 可见焦点环（1px 边框 + 2px 外圈，用 `--accent`）。

B2. 恢复版本模态 `#restore-confirm-area`：
    - 打开时记录 `document.activeElement`，把背景（`.app-shell`、`.app-header`）设 `inert`，
      聚焦第一个可交互元素（现在是「恢复」按钮，允许保持）。
    - Tab / Shift+Tab 在模态内循环（复用 editor.js 里登录对话框已有的循环写法，
      不要另造一套）。
    - Escape 关闭（已存在）与「取消」「遮罩」关闭后，把焦点还给打开前的元素，并解除背景 inert。
    - 关闭时机一行不动，只包一层焦点逻辑。

B3. 评论卡片 `.comment`：加 `tabindex="0"`、`role="group"`、`aria-label`（形如
    `评论 #N：<锚点前片段>`），Enter / Space 触发与点击相同的 `focusCommentAnchor(comment)`。
    **有意偏离方案**：方案写的是 `role="button"`，但卡片内部有「回复/解决/删除」三个真按钮，
    `role="button"` 会触发 axe 的 `nested-interactive`（serious），与「axe 评分不低于 95」自相矛盾，
    所以改用 `role="group"` + 可聚焦 + Enter/Space。版本条目本来就是 `<button class="version-item">`，
    Enter/Space 原生可用，不需要改。

## C. 对比度与尺寸

C1. 占位符颜色：`.auth-field input` / `.doc-field input` / `.grant-field input` / `.comment-input`
    这四条 `input` 的占位符伪元素 规则的 `color` 由 `var(--faint)` 改 `var(--text-tertiary)`
    （浅色 #64748b 对白底 4.76:1，暗色 #94a3b8 对 #0f172a 更高）。
C2. `.panel-toggle` 22px 提到 24px（视觉），热区 32（见 A3）。

## D. 文案统一（只改这些字符串）

D1. 角色徽章 `#doc-role`：显示 `所有者` / `可编辑` / `只读`（`editor.js` 的 `updateDocUi`），
    `data-role` 继续写原始枚举值（样式依赖它），`title` 写原始枚举值（`OWNER`/`EDITOR`/`VIEWER`）。
    `未登录` / `未打开` 保持不变。
D2. 授权下拉 `#grant-role` 的两个 option 文案：`可编辑`、`只读`（value 仍是 EDITOR/VIEWER）。
D3. 状态：`校验中` 改 `正在校验权限`；`无权限` 改 `无权访问此文档`；
    `setConnectionState('locked', '请先登录')` 的状态文案改 `未登录`（editor.js 内多处调用点）。
D4. 评论提示：`请先在文中放置光标` 改 `在正文中放置光标后即可评论`（index.html 与 comments.js 两处）。
D5. 空态句式：`暂无评论` 改 `还没有评论`；`暂无未解决的评论` 改 `还没有未解决的评论`；
    `暂无已解决的评论` 改 `还没有已解决的评论`；`暂无版本`（history.js 两处）改 `暂无版本记录`；
    `暂无其他人在线`（index.html 与 presence.js 两处）改 `只有你一个人在线`。

## E. 动效档位

E1. `:root` 里把 `--ease` 从「140ms + 曲线」的合体值改成纯曲线
    `cubic-bezier(0.4, 0, 0.2, 1)`，并新增三档时长：`--dur-fast: 80ms`、`--dur-base: 160ms`、
    `--dur-enter: 240ms`。
E2. 全文所有 `transition` 里的 `var(--ease)` 改成 `var(--dur-base) var(--ease)`；
    纯 hover 换色类（`.panel-toggle`、`.rail-btn`、`.comment-action`、`.version-item`、
    `.theme-option`、`.more-item`）用 `--dur-fast`；入场（`.dialog`、抽屉、toast、浮层）用 `--dur-enter`。
    注意 `animation` 简写里的 `var(--ease)` 若存在需一并核对，不能让时长变成 0。
E3. `prefers-reduced-motion: reduce` 下所有时长归零（现有兜底规则已覆盖全部 transition/animation，
    确认新加的选择器也被覆盖，不新增 `!important` 之外的花样）。

## 验收（必须贴真实输出）

1. `node scripts/check-frontend-ids.mjs` 通过。
2. `bash mvn17.sh test` 全绿（当前基线 152 个测试）。
3. 真实浏览器（Chrome DevTools 协议，390x844 与 1440x900 各一遍）：
   - 页面上不存在 `◆ ◐ + - × D C H M` 这类字符图标残留（rail/品牌/折叠/关闭按钮逐一截图确认）。
   - `#sidebar-resizer` 可 Tab 聚焦，左右方向键改变宽度 16px、Shift 改变 64px、Home/End 到边界，
     `aria-valuenow` 同步。
   - 恢复版本模态：打开后焦点在模态内，Tab 循环不逃逸，Esc 关闭后焦点回到「恢复」按钮，
     背景 `inert` 在打开时为 true、关闭后为 false。
   - 评论卡片 Tab 可达，Enter 能高亮正文锚点。
   - 角色徽章显示 `所有者`，`title` 为 `OWNER`；`?debug=1` 的状态栏仍显示原始枚举。
   - 占位符计算色为 `--text-tertiary`（浅色 `rgb(100,116,139)`）。
4. 报告只写 ASCII 与中文，不要箭头/勾号/长破折号；贴命令的真实输出与浏览器里读到的数值。

## 提交

不要 `git commit`、不要 `git push`，PM 验收后自己提交。
