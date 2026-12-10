# CollabDoc 前端界面优化方案

> **状态**：仅分析与方案，未改动任何源文件。
> **范围**：src/main/resources/static/（8 个文件，约 6,950 行，纯 HTML / CSS / 原生 JS，无构建）。
> **内容**：问题诊断 → 目标设计语言 → 9 段可直接投喂 AI 的分阶段重构提示词 → P2 完整落地代码 → 验收与回滚。
> **日期**：2026-12-10

---

## 目录

- 0. 摘要
- 1. 现状结构
- 2. 问题诊断（信息架构 / 视觉语言 / 状态反馈 / 可访问性 / 响应式 / 文案）
- 3. 目标方案（信息架构 + 设计 Token + 排版度量）
- 4. 分阶段重构提示词 P0–P8
- 5. P2 落地代码草案（含验收与风险）
- 6. 执行顺序与回归清单
- 7. 附录：DOM / 存储 / 事件契约清单

---

## 0. 摘要

这个界面的**代码质量高于设计质量**。它已具备 aria 标签、:focus-visible、prefers-reduced-motion、localStorage 容错等工程细节；真正的问题不在"不好看"，而在：

1. **把六个并行的功能模块平铺进同一个 380px 侧栏**，产生三层嵌套滚动；
2. **把完整登录表单塞进页头**，登录前后页头结构剧变、中等宽度下换行挤压编辑区；
3. **用五色渐变卡片代替信息层级**，与单一强调色系统互相竞争；
4. **用等宽字体承载长文正文**，且行宽超出可读区间。

改造价值优先级：**页头与登录分离（P2）> 侧栏改图标导航（P3）> 正文排版与度量（P1）**。这三步带来的观感变化，会超过后续所有细节打磨的总和。

---

## 1. 现状结构

```
app-header（flex-wrap: wrap，可折成 2–3 行）
  品牌 ◆ CollabDoc │ 当前文档 + 角色徽章 │ 完整登录表单（用户名/密码/登录/注册/退出）
app-shell
  sidebar 380px（5 个堆叠面板：在线 / 文档 / 成员与授权 / 版本历史 / 评论）
  sidebar-resizer 5px
  editor-area（居中 800px 白纸，等宽字体 16px）
  remote-cursors 覆盖层 / anchor-flash 定位层
error-banner（全局错误，位于底部）
statusbar（连接状态 │ 文档 │ 角色 │ 站点 siteId │ 可见字符数）
restore-modal（版本恢复确认）
```

模块划分清晰，各 JS 文件职责分明：crdt.js 纯算法、editor.js 编辑与权限、comments.js / history.js / presence.js / layout.js 各管一块 DOM。这套模块边界是本次改造必须保护的核心资产。

---

## 2. 问题诊断

### 2.1 信息架构（P1）

#### ① 登录表单占据页头

证据：index.html:25-52、editor.js:304-319

页头里是一个完整的 用户名 + 密码 + 登录 + 注册 表单。登录后 auth-fields / auth-login / auth-register 全部 hidden，只剩"当前用户 + 退出"。后果：

- 未登录时表单视觉权重高于文档标题，一个写作工具首屏看起来像登录页；
- 文档标题区宽度在两种状态下跳变，--sidebar-width 与 .doc-summary 的 flex 分配完全不同；
- .app-header { flex-wrap: wrap }（style.css:127）在 768–1100px 之间折成 2–3 行，配合 body { height:100dvh } 直接压缩编辑区。

#### ② 侧边栏是 5 个平级面板的堆叠，没有导航

证据：index.html:56-184

在线 / 文档 / 成员与授权 / 版本历史 / 评论，五个卡片同一层级、同一权重。其中三个是 hidden，由登录态和角色决定（membersPanel.hidden = !(loginKnown && OWNER)），所以侧栏高度是"随机的"。用户在 380px 宽的列里要滚过 5 张卡片，找不到东西。

#### ③ 三层嵌套滚动

.sidebar{overflow-y:auto}（style.css:437）内部又套了：

| 容器 | 限制高度 | 位置 |
|---|---|---|
| .members-list | 220px | style.css:672 |
| .version-list | 280px | style.css:1723 |
| .comments-list | 340px | style.css:1065 |

滚轮会在卡片内部被"吃掉"，桌面端体感明显卡住。

#### ④ 主操作过载

证据：style.css:379-392

同一屏最多 6 个同款实心主按钮：登录、打开、授权、保存当前版本、添加评论、恢复。主按钮"颜色 = 最重要"的语义被稀释。

#### ⑤ 把后端主键当用户概念

证据：index.html:20、index.html:78

标题 #doc-current 是只读 strong，切文档要靠手输"文档 ID"。标题不可就地编辑、没有文档列表。

### 2.2 视觉语言（P2）

#### ⑥ 五色渐变染色卡片破坏单一强调色

证据：style.css:498-536

每块面板一个 132px 渐隐色：在线=蓝、文档=靛、成员=绿、历史=橙、评论=粉。问题不在"好不好看"：

- 与 --accent: #4f46e5 竞争，全站没有任何一处颜色承载**语义**；
- 染色铺在输入框与正文下面，--muted #6b7280 在橙/粉底上对比度掉到 4:1 附近；
- 视觉重心被拉到面板顶部（渐变最亮处），而内容是往下排的。

#### ⑦ 字号体系碎片化

实测 style.css 中 **9 个字号**：

| 字号 | 出现次数 |
|---|---|
| 10.5px | 4 |
| 11px | 8 |
| 11.5px | 4 |
| 12px | 11 |
| 12.5px | 7 |
| 13px | 13 |
| 14px | 3 |
| 15px | 1 |
| 16px | 2 |

层级靠 0.5px 拉开（12 / 12.5 / 13），人眼分辨不出；Windows 上 12.5px 会二次取整而发虚。圆角与间距同样 token 与硬编码混用：29 处硬编码 padding，5/7/9/10/14px 散落。

#### ⑧ 正文用等宽字体

证据：style.css:796 —— font-family: var(--font-mono) + 800px + 16px。三重问题：

- 长文阅读等宽体是负担，这是文档不是代码；
- Cascadia / Consolas 无 CJK 字形，中文回退到系统字体，中英混排字宽与字重不一致；
- 800px ÷ 16px ≈ 每行 50 个汉字，超出 30–45 字/行的舒适区间。

### 2.3 状态与反馈（P3）

#### ⑨ 四种编辑器锁定态几乎不可区分

证据：style.css:824-886

locked / readonly / blocked / checking 全靠"虚边框 + 淡底 + CSS 占位文案"区分。而占位文案是 :empty::before 的 content（818–875 行，且 817 行注释要求字节级不可改）——**无法放按钮**（"去登录"做不到）、读屏读不到、有内容时消失。checking 还是无限 pulse 动画（859 行），断线重连时会一直闪。

#### ⑩ 状态栏暴露实现细节

证据：index.html:197-206、editor.js:113

常驻显示 站点 c-xxx（siteId）、可见字符、角色 —。真正的用户价值——**是否已同步 / 是否已保存 / 几人在线**——反而没有。

#### ⑪ 错误通道四套并存

全局 #status-error 在底部（离出错控件很远），同时每块面板又各有 #doc-message / #grant-message / #version-message / #comment-message / #auth-message。

### 2.4 可访问性（P4）

| 问题 | 证据 | 影响 |
|---|---|---|
| --faint #9ca3af 用于 11px 时间戳 | style.css:21 | 白底 2.54:1，远低于 AA 4.5:1 |
| .panel-toggle 22×22px | style.css:563 | 小于 WCAG 2.2 最小 24×24 |
| #sidebar-resizer 5px，无 tabindex / aria-valuenow / 键盘支持 | index.html:186、layout.js:215-230 | 键盘用户无法调宽 |
| focus 样式两套 | 413-419 vs 1038 / 1299 / 1706 / 1874 | .comment-action 完全没有可见焦点 |
| 模态框无焦点陷阱、无 aria-labelledby、关闭不还焦点、背景未 inert | history.js:245-254、675、690-696 | 键盘/读屏走不进也走不出 |
| statusbar 整体 aria-live="polite" | index.html:197 | 每次输入字数变化都可能被播报 |

### 2.5 响应式（P5）

**⑫ 小于 768px 只是把桌面架构竖过来** —— style.css:1526-1535

侧栏变成 auto-fit 网格堆在正文上方，手机上必须滚过 5 张卡片才看到文档。同时 1508-1512 把 body 改成 overflow:auto，状态栏被推到文末、永远看不见。

### 2.6 文案与细节（P6）

- 角色混语言：徽章显示 OWNER/EDITOR/VIEWER（editor.js:281），下拉写 EDITOR（可编辑）（index.html:113）。
- VIEWER 用琥珀色（style.css:750-754）——"只读"被画成"警告"。
- 折叠按钮是 + / - 文本（layout.js:72），logo 是 ◆ 字符，展开无旋转反馈。
- 密码 placeholder "任意非空密码"（index.html:43）暴露无密码策略。
- anchor-flash 4 秒橙→红脉冲 + "评论锚点"标签（style.css:1478-1494），视觉上像告警。
- .hint 常驻（index.html:91-93）占位，属于一次性引导。

---

## 3. 目标方案

### 3.1 信息架构

```
┌────────────────────────────────────────────────────────────────────┐
│ ◆  CollabDoc   我的写作计划 ✎  ·  已保存 10:24   (A)(B)+3  [分享] ⋯ │ 56
├──────┬───────────────────────────────────────────┬─────────────────┤
│ ▣ 文档 │                                           │ 评论 3    ✕     │
│ ◎ 评论 │        正文画布 720px / 17px / 1.75        │ ─────────────── │
│ ◷ 历史 │                                           │ #2 @alice ▸     │
│ ◇ 成员 │                                           │    内联锚点高亮  │
├──────┴───────────────────────────────────────────┴─────────────────┤
│ ● 已同步 · 2 人在线                    1,240 字      ⌘/ 快捷键     │ 32
└────────────────────────────────────────────────────────────────────┘
```

关键变化：

1. **页头只留身份 + 文档 + 协作者 + 分享**；登录收进模态，未登录只显示一个"登录"按钮。
2. **侧栏 380px 五卡 → 56px 图标导航 + 单个可切换面板**，消灭嵌套滚动。
3. **评论默认在右栏**，与正文同高，可收起；分阶段实现内联锚点。
4. **底部状态栏只留同步状态 + 字数**，siteId 移到 ?debug=1。

### 3.2 设计 Token（建议直接替换 :root）

```css
/* 字号：6 级，全整数 */
--text-xs: 12px;   /* 徽章、时间戳、辅助 */
--text-sm: 13px;   /* 按钮、表单、次要 UI */
--text-base: 14px; /* 常规 UI 正文 */
--text-md: 17px;   /* 编辑器正文 */
--text-lg: 20px;   /* 面板/区块标题 */
--text-xl: 28px;   /* 空状态大标题 */

/* 行高 */
--leading-tight: 1.35; --leading: 1.55; --leading-loose: 1.75;

/* 间距：4px 基准，只用这 6 档 */
--space-1: 4px; --space-2: 8px; --space-3: 12px;
--space-4: 16px; --space-5: 24px; --space-6: 32px;

/* 圆角：4 档 */
--radius-xs: 6px;
--radius-sm: 10px;
--radius-md: 14px;
--radius-pill: 999px;

/* 层级色：颜色只承载语义，不承载"面板身份" */
--accent: #4f46e5; --accent-hover: #4338ca; --accent-soft: #eef2ff;
--text: #0f172a; --text-secondary: #475569;
--text-tertiary: #64748b;   /* 替代 #9ca3af：白底 4.76:1 ✓ */
--text-disabled: #9ca3af;   /* 仅用于 disabled，不用于正文 */
--surface: #fff; --surface-subtle: #f8fafc; --surface-sunken: #f1f5f9;
--border: #e2e8f0; --border-strong: #cbd5e1;

/* 角色语义 */
--role-owner: #4f46e5;  --role-owner-bg: #eef2ff;
--role-editor: #047857; --role-editor-bg: #ecfdf5;
--role-viewer: #475569; --role-viewer-bg: #f1f5f9;  /* 中性，不用警告色 */

/* 阴影：3 级 */
--shadow-xs: 0 1px 2px rgb(15 23 42 / .04);
--shadow-sm: 0 1px 3px rgb(15 23 42 / .06), 0 1px 2px rgb(15 23 42 / .04);
--shadow-md: 0 8px 24px -8px rgb(15 23 42 / .12), 0 2px 6px rgb(15 23 42 / .05);
```

### 3.3 排版度量

- 正文：max-width: 720px; font-size: 17px; line-height: 1.75;（约 42 汉字/行）。
- 字体：正文改 --font-sans；--font-mono 只留给 diff、siteId、行号。
- 染色卡替代：删除 5 条 linear-gradient，改为 24×24 图标 chip，颜色只出现在图标上，面积小于 2%。

---

## 4. 分阶段重构提示词（P0–P8）

> **使用方式**：一次只发一段，改完跑验收再发下一段。每段自带"契约清单"，防止 AI 顺手重构掉 JS 依赖。

### 4.0 通用系统提示（每次对话最前）

```
你是本仓库的前端工程师。技术边界：纯 HTML/CSS/原生 JS，无构建、无框架、
无 CDN、无外部字体。文件位于
C:\My Project\tentative\CollabDoc\src\main\resources\static\，共 8 个文件。
五个脚本按 crdt→editor→comments→presence→history→layout 顺序加载，顺序不可变。

规则：
1. 动手前先 grep 你要改的 id/class 的全部引用点，确认契约。
2. 一次只改一个文件的一个关注点；不要顺手格式化整个文件。
3. 不改 crdt.js，不改 WebSocket/REST 协议，不改 localStorage key。
4. 不重命名任何被 JS 查询的 id/class。
5. 保留全部中文字符串除任务明确要求替换的。
6. 交付时给出：改动文件清单、每个文件改了什么、为什么、如何验证，
   以及一条回滚方式（git 命令或旧代码片段）。
```

### 4.1 P0 · 设计 Token 与基础层

```
【任务】只重构样式基础层，不改任何 HTML 结构与 JS。
【仓库】C:\My Project\tentative\CollabDoc\src\main\resources\static\  文件：style.css

【硬约束 · 违反即失败】
1. 纯 CSS，不引入构建、预处理器、CDN、外部字体、CSS 变量之外的新技术。
2. 不得删除或重命名任何类名、id、data-* 属性——JS 依赖它们。
3. 不得改动 .editor:empty::before / .editor.locked:empty::before /
   .editor.readonly:empty::before / .editor.checking:empty::before /
   .editor.blocked:empty::before 的 content 字符串（有注释要求字节一致）。
4. 不得改变 --sidebar-width 的语义（layout.js 通过 element.style 覆写它）。
5. 保持 [hidden]{display:none!important} 规则。

【要做的】
A. 重写 :root：
   - 字号收敛为 6 级整数：12/13/14/17/20/28，命名 --text-xs..--text-xl。
     把全文件 10.5px、11.5px、12.5px、15px 全部映射到最近一级
     （10.5/11→12，11.5→12，12.5→13，15→14 或 17，按语义选）。
   - 间距只用 4/8/12/16/24/32，清除 5px、7px、9px、10px、14px 的硬编码
     （29 处硬编码 padding 全改为 var(--space-*) 或两段式如 8px 12px）。
   - 圆角收敛为 6/10/14/999 四档，删除 9px 与 --radius-lg:14px 的重复定义。
   - 新增 --text-tertiary(#64748b)、--text-disabled(#9ca3af)；
     把所有"浅灰正文"从 #9ca3af 改为 #64748b，仅禁用态保留 #9ca3af。
   - 角色色改为中性：VIEWER 从琥珀色改为 #475569 / #f1f5f9。
   - 阴影收敛为 3 级。
B. 建立排版基线：面板标题 20/1.35 + 600；正文 14/1.55；辅助 13/1.5；元信息 12/1.45。
   禁止再出现 0.5px 字号。
C. 统一焦点样式：全站只用一套
   :where(button, input, select, textarea, [tabindex]):focus-visible {
     outline: 2px solid var(--accent); outline-offset: 2px;
     box-shadow: none; }
   删除所有 .comments-filter:focus / .version-field input:focus /
   .comment-input:focus / .history-diff-select:focus 里 outline:none 的写法，
   改为 :focus-visible 并保留同一 ring。
D. 删除 5 条面板染色 gradient（#presence-panel..#comments-panel），
   改为统一 --surface 卡片 + 头部 24×24 图标 chip 的占位规则
   .panel-head h2::before{...}（先留出位置，图标在 P8 统一接入）。

【验收】
- 全文件 grep 无 10.5px / 11.5px / 12.5px / 15px 字号。
- grep 无单值硬编码 padding（两段式允许）。
- 未登录/已登录/VIEWER 三种状态下页面布局与 P0 之前像素级一致（除颜色字体）。
- 键盘 Tab 遍历所有控件，焦点环可见且样式一致。
- 截图对比 1280×800：无横向滚动条。

【禁止】改 JS、改 HTML、加暗色模式（P6 再做）、动动画。
```

### 4.2 P1 · 编辑器画布与正文排版

```
【任务】只改 .editor 与 .editor-area 的排版度量。
【文件】style.css；如确需调整宽度上限，仅允许改 .editor 的 CSS 属性，不改 HTML。

【硬约束】
1. .editor 必须是唯一的编辑节点，仍然承载 contenteditable 与全部状态类
   （.locked/.readonly/.blocked/.checking），JS 通过 classList 切换它们，不得改名。
2. #remote-cursors 与 #anchor-flash 使用"相对 .editor-area 的滚动内容坐标"定位
   （见 presence.js:253-286 与 editor.js 的 flash 逻辑）。所以：
   - .editor-area 必须仍然是 position:relative 且是滚动容器；
   - 不得给 .editor 加 transform / filter / contain:paint；
   - 不得把 .editor 的 padding 改成会改变其 border-box 原点的结构。
3. 源码注释里"no fonts, no CDN"的约定：不得引入 Web Font。

【要做的】
1. .editor 正文：font-family 改为 var(--font-sans)；
   font-size: var(--text-md)（17px）；line-height: 1.75；
   letter-spacing: 0.01em；max-width: 720px。
2. 段落可读性：给 contenteditable 加 tab-size:4；保留 white-space:pre-wrap 与
   overflow-wrap:anywhere（不要改成 break-word，会把长 URL 撑破）。
3. 画布留白：.editor-area 上下 padding 用 clamp(24px, 4vh, 48px)，
   左右 clamp(16px, 4vw, 48px)；.editor 内边距
   clamp(32px, 5vw, 72px) clamp(24px, 5vw, 64px)。
4. 焦点态从"整块描边+阴影"改为更克制的 border-color 保持 + 左侧 3px 强调条
   （inset box-shadow: inset 3px 0 0 var(--accent)），
   不要用 4px 外扩 ring 包住整张纸。
5. 只读/锁定态的视觉语言重做（文案不改，只改样式）：
   - .locked / .checking：去虚线边框，改为 --surface-sunken 底 + 顶部 2px
     --text-disabled 条；
   - .readonly：去虚化，正常白底 + 顶部 2px --role-viewer 条；
   - .blocked：白底 + 顶部 2px --danger 30% 条；
   - 四种状态必须仅靠"顶部色条 + 图标"即可区分，不依赖读文案。
6. .checking 的无限 box-shadow 动画改为只脉冲顶部色条（opacity 0.4↔1，1.6s），
   并在 prefers-reduced-motion 下停止。
7. 加 @media (min-width: 1600px){ .editor{max-width:780px} }，窄屏保持 100%。

【验收】
- 1440×900 下正文单行汉字数在 38–45 之间（DevTools 量）。
- 中文与英文混排无字宽跳变。
- 只读/锁定/无权限/校验中四种状态，遮住文字后仍可肉眼区分。
- 评论点击定位（anchor-flash）仍准确落在字符上，无偏移。
- prefers-reduced-motion: reduce 下无任何持续动画。

【禁止】改 JS 逻辑、改任何占位文案、删状态类。
```

### 4.3 P2 · 页头重构：应用栏 + 登录模态

> 完整代码草案见第 5 节。

```
【任务】把"登录表单塞在页头"改成"应用栏 + 登录/注册模态"。
【文件】index.html、style.css、editor.js（仅限 auth 相关的 DOM 查询处）

【硬约束 · 这是最容易改崩的一步】
1. 以下元素必须保留原 id 且仍在文档中（editor.js 用 getElementById 取）：
   auth-form, auth-fields, auth-username, auth-password, auth-login,
   auth-register, auth-logout, auth-user, auth-message,
   auth-username 的 name/autocomplete/maxlength/required 不能变。
2. authForm.addEventListener('submit', ...) 与 registerButton.click、
   logoutButton.click 必须继续生效（editor.js:1449-1458）。
3. applyAuthState() 会把 authFields/loginButton/registerButton 设为 hidden，
   把 logoutButton 设为可见（editor.js:304-319）。重构后这些赋值语义要成立：
   即"隐藏这些元素 = 回到未登录外观"。允许改 applyAuthState 里这几行，
   但不得改变它对 updateDocUi / lockEditor / setConnectionState 的调用。
4. 不改变 URL 协议（?doc=）、localStorage key（collabdoc.token / .username）。
5. 保持 aria-live 的 polite 状态播报能力。

【要做的】
A. HTML
   - .app-header 拆为三段，顺序不变：
     ① .brand（logo + CollabDoc，≤640px 只留 logo）
     ② .doc-summary：标题 + role-badge 保持原 id（doc-current / doc-role）
     ③ .account：
        - 未登录：只渲染一个按钮 <button id="auth-open">登录</button>
        - 已登录：头像 + 用户名 + "退出登录"（即原 #auth-logout），
          角色徽章保留在 doc-summary 里。
   - 把原 #auth-form 整块搬进新的模态容器
     <div id="auth-dialog" class="dialog" hidden role="dialog" aria-modal="true"
          aria-labelledby="auth-dialog-title">，内含 <h2 id="auth-dialog-title">。
     表单字段、按钮、id 全部原样搬过去，一个不删。
B. CSS
   - .app-header 固定高 56px，flex-wrap: nowrap；≤640px 允许标题收缩省略，
     但不允许换行（否则会挤压编辑区）。
   - 新增 .dialog 样式：居中卡片 420px、--radius、--shadow-md、
     遮罩 rgb(15 23 42 / .45)、入场 160ms opacity+translateY(-8px)。
C. JS（editor.js，只做这几处）
   - 新增 openAuthDialog()/closeAuthDialog()：显示/隐藏 #auth-dialog，
     打开时 focus #auth-username，关闭时把焦点还给触发按钮；
     Escape 关闭；点击遮罩关闭；打开期间给其余内容设 inert 或 aria-hidden。
   - "#auth-open" 点击 → openAuthDialog()。
   - 登录/注册成功后调用 closeAuthDialog()（在原有成功分支末尾追加）。
   - 退出登录后不自动弹窗。

【验收】
- 未登录首屏：页头只有一个"登录"按钮，无表单；点击弹出模态，Tab 在模态内循环。
- 登录成功：模态关闭，页头变为"用户名+退出"，焦点回到触发点，文档自动打开。
- 1280 / 1024 / 768 / 390 四个宽度下页头均为单行（390 下标题省略）。
- Escape、遮罩点击、× 三种方式都能关闭且可再次打开。
- 读屏：模态打开时读得到标题"登录"。

【禁止】改 updateDocUi 的其余逻辑、改评论/历史/成员面板、改 WebSocket。
```

### 4.4 P3 · 侧栏重构：图标导航 + 单面板

```
【任务】把 5 个堆叠面板改成"56px 图标导航 + 单个内容面板"，消灭嵌套滚动。
【文件】index.html、style.css、layout.js（折叠逻辑）、editor.js（一处 hidden 逻辑）

【硬约束】
1. panel 元素与其 id 不能删：presence-panel, doc-panel, members-panel,
   history-panel, comments-panel。JS 用它们做 hidden 切换与 collapsed 持久化。
2. layout.js 依赖 .sidebar .panel-toggle 与 .panel-head 结构
   （toggleButtonOf 遍历 children 找 .panel-head）。重构后可改 layout.js，
   但必须保留 localStorage key 'collabdoc.collapsed-panels' 与 'collabdoc.sidebar-width'。
3. #sidebar-resizer 的 pointer/mousedown/dblclick 绑定与 --sidebar-width 覆写要保留。
4. history.js / comments.js / presence.js 内部大量使用各自面板内的子元素
   （#version-list、#comments-list、#presence-list 等 id），一律不得改名。
5. 面板内部的表单、列表、空状态必须仍然渲染（只是可能不在当前视图）。

【要做的】
A. HTML
   - .app-shell 结构改为三列：nav.rail(56px) + aside.sidebar(可变宽) + main。
   - 新增 <nav class="rail" aria-label="功能导航">，内含 4 个
     <button role="tab" aria-selected>：文档 / 评论 / 历史 / 成员。
     - 每个按钮用 aria-controls 指向对应 panel 的 id。
     - 成员按钮在非 OWNER 时 hidden（由 editor.js 的 updateDocUi 同步）。
     - 评论按钮带未解决数量角标 .rail-badge。
   - 5 个 <section class="panel"> 全部移到 aside.sidebar 内，加
     role="tabpanel" 与 aria-labelledby；"在线"不再作为 panel。
B. 在线状态
   - #presence-panel 的列表内容仍由 presence.js 渲染（它查 #presence-list 与
     .presence-count），所以保留该 section 与两个子元素，只是挪进浮层。
C. CSS
   - .rail: width 56px; border-right:1px solid var(--border);
     button 40×40、--radius-sm、aria-selected 时 --accent-soft 底 +
     inset 3px 0 0 强调条。
   - .sidebar 只显示当前 tabpanel；面板内部取消 max-height，单一滚动：
     .sidebar{overflow-y:auto; overscroll-behavior:contain}
     .comments-list/.version-list/.members-list{max-height:none; overflow:visible}
   - 面板去掉卡片边框与阴影，改为"面板区块"，内容贴边。
D. JS
   - layout.js 新增 tab 切换：读写 location.hash（#docs/#comments/#history/#members）
     以便刷新保持；同步 aria-selected/aria-controls 与 hidden。
   - editor.js 的 updateDocUi 中 membersPanel.hidden 的赋值，改为同时控制
     rail 上成员按钮的 hidden。

【验收】
- 桌面 1440：rail + 面板 + 画布三列，页面本身无滚动条，只有侧栏与画布各自滚动。
- 侧栏内部任意列表滚动时，滚轮不会"卡"在列表里（无嵌套滚动条）。
- 切换 tab 后刷新页面，仍停留在同一 tab。
- 非 OWNER 登录时看不到"成员"入口。
- 在线人数、评论数、版本数在移动 DOM 后仍然正确更新（三个模块无报错）。

【禁止】改 comments.js / history.js / presence.js 的内部渲染逻辑；
       改 WebSocket 协议；把 panel 改成动态注入的模板字符串。
```

### 4.5 P4 · 状态与反馈统一

```
【任务】收敛四种编辑器锁定态、统一消息通道、精简状态栏。
【文件】style.css、index.html、editor.js、comments.js、history.js（只改消息呈现部分）

【硬约束】
1. 四态类名 .locked/.readonly/.blocked/.checking 与 lockEditor() 的调用签名不变。
2. 所有 *:empty::before 的 content 字符串不得修改（有注释要求字节一致）。
3. #statusbar 的 data-state 取值（online/connecting/offline/error/locked）
   与对应 CSS 选择器语义保留，dot 动画可改不可删。
4. 不得移除任何 id 为 *-message 的元素（各模块用它做 setNotice 目标）。

【要做的】
A. 状态栏
   - 保留：连接状态（点 + 文案）、文档名、字数。
   - 移除常驻的"站点 c-xxx"与"角色 —"：默认 hidden，
     仅当 URL 含 ?debug=1 时显示（在 editor.js 启动处判断一次）。
   - 新增同步状态：在页头文档名旁或画布右上角显示
     "已保存 · 刚刚 / 保存中… / 离线，改动将在重连后同步"。
     数据源用现有 setConnectionState 的状态值映射，不新增轮询。
   - 把 aria-live="polite" 从 #statusbar 移到 #status-connection 上，
     避免字数变化被反复播报。
B. 消息通道
   - 规定四级：字段级 → 面板级 #*-message → 全局 toast（右下 3.5s）→ 阻塞模态。
   - 把 #status-error 改为 toast 容器：新增 .toast-region（fixed 右下），
     保留 #status-error 作为其内部第一条通道，editor.js 的 showError/clearError 不用改。
   - 成功类反馈（已授权、已保存版本、评论已添加）统一走 toast，
     不再写进面板 notice；错误仍写面板 notice。
C. 交互态
   - 所有异步按钮：提交中设置 aria-busy="true" + 文案后加"…" + disabled，
     完成后恢复；禁止用 alert。
   - 空状态统一组件 .empty-state（图标 32px + 标题 14/600 + 说明 13/1.5 + 可选主按钮），
     替换 .presence-empty / .members-empty / .version-empty / .comments-empty。
     注意 presence.js/comments.js 会 textContent 覆盖这些节点，空状态必须是
     这些节点内部的结构，或由 JS 生成同样结构——改 className 与子结构，
     不得改数据逻辑。

【验收】
- 页头/状态栏在 ?debug=1 之外不出现 siteId。
- 字数变化不再触发 aria-live 播报（用读屏抽查一次）。
- 授权成功 → 右下 toast；授权失败 → 面板内红色提示。
- 四种编辑态 + 四种连接态两两组合下视觉无冲突（截图矩阵 4×4 抽查）。

【禁止】引入 toast 库、改 CRDT、改登录流程。
```

### 4.6 P5 · 评论体验（视觉 + 内联锚点）

```
【任务】让评论与正文产生可见关联；重排评论卡片的信息层级。
【文件】style.css、comments.js（渲染）、index.html（容器）、editor.js（仅暴露已有能力）

【硬约束】
1. comments.js 的 DOM 构建类名（.comment / .comment-head / .comment-body /
   .comment-meta / .comment-actions / .comment-replies / .comment-title 等）
   被 CSS 与事件委托（closest('.comment-actions, .comment-reply-form')）依赖，
   可新增类，不可重命名现有类。
2. 数据模型与 API 不变（锚点 CharId、resolved、orphaned、sequence）。
3. 事件 'collabdoc:focus-anchor' 与 window.CollabDocBridge 契约不变。
4. 不得改定位算法（坐标基于 .editor-area 滚动内容空间）。

【要做的】
A. 阶段 1（纯视觉）
   - 卡片：去掉卡片边框，改为"左侧 2px 语义条 + 无边框 + hover 底色"；
     未解决=--accent 40%，已解决=--text-disabled，孤岛=--danger 40% 虚线。
   - 头部：作者 13/600 + 相对时间 12/--text-tertiary（hover 显示绝对时间）；
     序号从标题行移到左上角方块编号，与正文锚点编号一致。
   - 正文 13/1.6；操作改为"回复 / 解决 / 删除"三个 12px 文字按钮，
     hover 才显形（@media (hover:none) 常显）。
   - 回复缩进 12px + 1px 竖线，深度 >2 后不再增加缩进。
   - anchor-flash：4s→1.6s，去掉橙→红脉冲，改为 --accent 的一次淡入淡出，
     标签改为 12px 胶囊、无发光。
B. 阶段 2（内联锚点）
   - 在 .editor-area 内新增 .anchor-layer（绝对定位，pointer-events:none）。
   - 复用 presence.js 的 caretCoordinates 思路（抽到共享函数，不要复制粘贴），
     为每条未解决评论画 3px 宽左侧色块 + 右侧 margin 上的小方块编号。
   - 编号方块可点击（pointer-events:auto）→ 滚动到对应评论卡片并高亮。
   - 文本变化后重算；用 requestAnimationFrame 节流，不要在 input 里同步算全部锚点。

【验收】
- 点击评论卡片，正文出现一次 1.6s 强调，位置准确。
- 未解决 3 条评论时，正文右侧出现 3 个编号方块，点击可定位。
- 远端并发插入时，锚点不漂移（两人同时编辑，抽查 5 次）。
- 评论栏收起时锚点层行为一致（整体隐藏或仍显示，二选一）。

【禁止】改 CRDT、改后端接口、把评论区做成 iframe。
```

### 4.7 P6 · 深色模式

```
【任务】增加暗色主题，跟随系统并可手动切换。
【文件】style.css（token 层）、index.html（theme-color）、layout.js（切换与持久化）

【硬约束】
1. 现有 light 主题的取值不得改变（作为 :root 默认）。
2. 所有颜色必须继续走 CSS 变量，不允许出现硬编码的 #fff / #111827 新实例。
3. localStorage 使用新 key 'collabdoc.theme'，取值 'light'|'dark'|'system'，
   默认 'system'；不得复用已有 key。
4. 不得改变 <meta name="color-scheme"> 与任何 JS 业务逻辑。

【要做的】
1. 新增 @media (prefers-color-scheme: dark) 与 :root[data-theme="dark"] 两套覆写。
2. 暗色取值：--bg-canvas #0b1220, --surface #111827, --surface-subtle #0f172a,
   --border #1f2937, --border-strong #334155,
   --text #e5e7eb, --text-secondary #cbd5e1, --text-tertiary #94a3b8,
   --accent #818cf8（暗底上原 #4f46e5 对比不足）。
3. 逐项处理不能自动适配的地方：
   - 输入框/按钮的 border 与 hover 背景；
   - .role-badge 四个变体（暗底需重算 soft 背景）；
   - .diff-add/.diff-remove（改为 8% 透明绿/红叠加，文字 #6ee7b7 / #fca5a5）；
   - remote-caret 的 8 色调色板在暗底需提亮一档（presence.js 按 data-theme 选两套 palette）；
   - .anchor-flash；--shadow-*（暗色阴影几乎不可见，改为靠 border 分层）。
4. <meta name="theme-color"> 按主题切换（JS 改 content）。
5. 主题切换入口放在应用栏"更多 ⋯"菜单或 rail 底部，三选项。
6. 首屏防闪：在 <head> 内联一段 <script>，读 localStorage 并立即设置
   document.documentElement.dataset.theme（仍在无构建约束内）。

【验收】
- 系统切换深色，页面跟随；手动选 light 后不跟随。
- 刷新不闪白。
- 暗色下所有文本对比度 ≥ 4.5:1（抽查 10 个采样点：面板标题、正文、时间戳、
  徽章、diff、状态栏、禁用按钮）。
- 打印样式（如存在）保持浅色。

【禁止】改业务逻辑、新增第三方主题库、用 filter: invert 反色。
```

### 4.8 P7 · 移动端

```
【任务】小于 768px 从"竖过来的桌面版"改为"文档优先 + 底部动作栏"。
【文件】style.css、index.html（可选加少量容器）、layout.js（视口切换逻辑）

【硬约束】
1. 不改变桌面端（≥768px）的任何表现。
2. 不改 JS 数据逻辑；仅通过 CSS 与已存在的 hidden 属性切换视图。
3. #remote-cursors / #anchor-flash 的定位假设：保持 .editor-area 为滚动容器，
   只重排外部布局，这样坐标逻辑零改动。
4. 遵守 iOS 安全区：env(safe-area-inset-bottom)。

【要做的】
1. body{height:100dvh; overflow:hidden}（不再用 height:auto 全页滚动），
   .app-header 固定 52px，内容区 flex:1 独立滚动，底部 .mobile-bar 48px。
2. .sidebar 小于 768px 时变为底部抽屉：
   position:fixed; inset:auto 0 0 0; height:min(72dvh, 520px);
   border-radius: 14px 14px 0 0; transform: translateY(100%);
   [data-sheet="open"] 时 translateY(0)。
3. .mobile-bar 四个按钮：文档 / 评论（带角标）/ 历史 / 成员，点击打开对应抽屉；
   抽屉内有拖拽把手 + 关闭按钮。
4. 抽屉内单一滚动，取消所有内部 max-height。
5. 头部：标题居中省略，左侧 logo，右侧头像；登录按钮进入"⋯"。
6. 触摸目标：所有可点元素 ≥ 44×44（视觉可小，用 ::after 扩热区）。
7. 输入框 font-size ≥ 16px，避免 iOS 聚焦缩放。
8. 状态栏合并进 .mobile-bar 左侧（只留连接点 + 文案）。
9. @media (hover:none)：评论操作为常显。

【验收】
- 390×844 与 360×740：首屏即可见正文前 8 行，无需滚动。
- 抽屉可开合、可点击遮罩关闭，打开时正文不可滚动。
- 键盘弹出时输入框不被遮挡，布局不跳。
- 横屏 844×390 不出现布局断裂。
- 所有按钮点击热区 ≥ 44px。

【禁止】重写 DOM 结构、引入手势库、改 WebSocket/CRDT。
```

### 4.9 P8 · 可访问性收口 + 图标 + 文案

```
【任务】最后一轮：图标系统、键盘可达、对比度、文案一致性。
【文件】index.html、style.css、layout.js、history.js（模态焦点）、presence.js（调色板）

【硬约束】
1. 不引入图标库（无 CDN）；使用内联 SVG <symbol> + <use>。
2. 不改变任何 id/class；图标作为 ::before 或包裹 span 插入。
3. 不改变既有中文文案的语义；只允许"统一术语、拆长句、补标点"。
4. 不改变 .restore-confirm 的打开/关闭时机，只增强焦点管理。

【要做的】
A. 图标
   - 在 index.html 顶部插入 <svg aria-hidden="true" style="display:none"> 定义
     24×24 / 1.75 描边 symbol：chevron-down、chevron-right、plus、close、
     check、comment、history、users、lock。
   - 替换：logo "◆"→ 品牌图标；panel-toggle "+"/"-"→ 旋转 chevron
     （.collapsed 时 -90deg，transition 160ms）；diff 关闭按钮→ X 图标 +
     aria-label="关闭"；评论"解决"→ check 图标 + 文字。
   - 所有图标按钮必须有 aria-label 或可见文字，热区 ≥ 24×24（理想 32）。
B. 键盘
   - #sidebar-resizer：加 tabindex="0"、role="separator"、
     aria-orientation="vertical"、aria-valuenow/min/max；
     支持 ← → 每次 ±16px、Shift+← → ±64px、Home/End 到 min/max。
   - 模态（登录、恢复版本）：打开时记录 activeElement，聚焦首个可交互元素，
     Tab/Shift+Tab 循环，Escape 关闭，关闭后归还焦点，背景设 inert。
   - 评论卡片/版本条目支持 Enter/Space 触发（tabindex="0" + role="button"）。
C. 对比度与尺寸
   - 占位符 ≥ 4.5:1（placeholder 改为 --text-tertiary）。
   - .panel-toggle 从 22px 提到 24px（视觉 24，热区 32 用 ::after 扩）。
D. 文案表（统一术语）
   - 角色：OWNER→所有者、EDITOR→可编辑、VIEWER→只读；原始枚举值放 title。
   - 下拉：EDITOR（可编辑）→可编辑，VIEWER（只读）→只读。
   - 状态：校验中→正在校验权限；请先登录→未登录；无权限→无权访问此文档。
   - 提示："请先在文中放置光标" → "在正文中放置光标后即可评论"。
   - 密码占位符 "任意非空密码" → "请输入密码"。
   - 空态统一句式："还没有评论" / "暂无版本记录" / "只有你一个人在线"。
E. 动效
   - 统一 --ease 与三档时长：80ms（hover）/160ms（交互）/240ms（入场）。
   - 所有 >0 时长动画在 prefers-reduced-motion 下归零。

【验收】
- 仅用键盘完成：登录 → 打开文档 → 编辑 → 添加评论 → 保存版本 → 恢复版本 →
  调整侧栏宽度 → 退出登录，全程焦点可见且不丢失。
- axe / Lighthouse 无障碍评分 ≥ 95，对比度项 0 报错。
- 无任何图标缺失（无豆腐块/无方框字符）。
- 界面中不出现 OWNER/EDITOR/VIEWER 等实现术语（title 与 ?debug=1 除外）。

【禁止】大面积改 HTML 结构、引入 polyfill 之外的依赖、改视觉风格。
```

---

## 5. P2 落地代码草案

### 5.0 三条硬前提

1. **三个文件必须同批上线**。新版 applyAuthState 不再隐藏 #auth-fields / #auth-login / #auth-register——若只换 JS 不换 HTML，页头会立刻出现一个永远可见的登录表单。
2. **不新增任何依赖**，authBusy、submitAuth、clearAuth、enterDoc 的业务逻辑一行不动，只改"谁显示在哪里"。
3. **保留全部 id**：auth-form / auth-fields / auth-username / auth-password / auth-login / auth-register / auth-logout / auth-user / auth-message。

### 5.1 改动总览

| 文件 | 位置 | 动作 |
|---|---|---|
| index.html | 11–53 行 | 替换整个 header.app-header |
| index.html | 216 行后 | 新增 #auth-dialog |
| style.css | 123–283 行 | 替换应用栏与账户区样式，删除 .auth-state* |
| style.css | 文件末尾 | 追加 .dialog / .account-menu / .icon-btn |
| style.css | 1551–1600 行 | 调整 ≤640px 的页头规则（否则会换行） |
| editor.js | 56 行后 | 新增 6 个元素引用 |
| editor.js | 304–319 行 | 重写 applyAuthState |
| editor.js | 320 行前 | 插入对话框辅助函数与监听器 |
| editor.js | 465 行后 | 登录成功后关闭对话框 |
| editor.js | 510–512 行 | 会话错误时自动弹窗 |
| editor.js | 1501 行 | 删除不可见的"已恢复登录状态"提示 |

### 5.2 index.html — 替换 11–53 行

```html
  <header class="app-header">
    <div class="brand">
      <span class="logo" aria-hidden="true">◆</span>
      <h1>CollabDoc</h1>
    </div>

    <div class="doc-summary">
      <span class="field-label">当前文档</span>
      <div class="doc-title-row">
        <strong id="doc-current" class="doc-current">未打开</strong>
        <span id="doc-role" class="role-badge" data-role="none">未登录</span>
      </div>
    </div>

    <div class="account">
      <!-- 未登录：唯一入口 -->
      <button id="auth-open" class="auth-btn auth-btn-primary" type="button"
              aria-haspopup="dialog">登录</button>

      <!-- 已登录：账户芯片 -->
      <div id="account-menu" class="account-menu" role="group"
           aria-label="当前账户" hidden>
        <span id="account-avatar" class="account-avatar" aria-hidden="true">?</span>
        <strong id="auth-user" class="account-name">未登录</strong>
        <button id="auth-logout" class="auth-btn auth-btn-ghost" type="button" hidden>退出</button>
      </div>
    </div>
  </header>
```

### 5.3 index.html — 在 216 行之后插入

```html
  <div id="auth-dialog" class="dialog" hidden>
    <div class="dialog-backdrop"></div>

    <div class="dialog-card" role="dialog" aria-modal="true"
         aria-labelledby="auth-dialog-title">
      <div class="dialog-head">
        <h2 id="auth-dialog-title">登录 CollabDoc</h2>
        <button id="auth-dialog-close" class="icon-btn" type="button"
                aria-label="关闭登录窗口">×</button>
      </div>

      <p class="dialog-desc">
        登录后默认打开与用户名同名的私有文档；也可以输入文档 ID，
        打开所有者共享给你的文档。
      </p>

      <form id="auth-form" class="auth-form" novalidate>
        <div id="auth-fields" class="auth-fields">
          <label class="auth-field" for="auth-username">
            <span class="auth-label">用户名</span>
            <input id="auth-username" name="username" type="text"
                   autocomplete="username" maxlength="64" required
                   placeholder="例如 alice">
          </label>
          <label class="auth-field" for="auth-password">
            <span class="auth-label">密码</span>
            <input id="auth-password" name="password" type="password"
                   autocomplete="current-password" maxlength="128" required
                   placeholder="请输入密码">
          </label>
        </div>

        <p id="auth-message" class="auth-message" role="status" aria-live="polite"></p>

        <div class="auth-actions">
          <button id="auth-login" class="auth-btn auth-btn-primary" type="submit">登录</button>
          <button id="auth-register" class="auth-btn" type="button">注册</button>
        </div>
      </form>
    </div>
  </div>
```

> #auth-logout 没有搬进对话框，它留在页头账户芯片里——applyAuthState 中 logoutButton.hidden = !loggedIn 的语义不变。

### 5.4 style.css — 替换 123–283 行

```css
/* --------------------------------------------------------------------------
   Top app bar — single line, fixed height
   -------------------------------------------------------------------------- */

.app-header {
  flex: none;
  z-index: 2;
  display: flex;
  flex-wrap: nowrap;              /* 原 wrap：会在 768–1100px 折成 2–3 行 */
  align-items: center;
  gap: var(--space-2) var(--space-4);
  height: 56px;
  padding: 0 var(--space-5);
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  box-shadow: var(--shadow-xs);
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  min-width: 0;
}

.logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 9px;
  background: linear-gradient(140deg, var(--accent), #6366f1);
  color: #fff;
  font-size: 13px;
  line-height: 1;
  box-shadow: 0 4px 12px rgba(79, 70, 229, 0.28);
}

.brand h1 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.01em;
  white-space: nowrap;
}

.doc-summary {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1 1 auto;
  min-width: 0;
  padding-left: var(--space-4);
  border-left: 1px solid var(--border);
}

.doc-title-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.doc-current {
  min-width: 0;
  max-width: 38vw;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

/* Account: one entry when logged out, a chip when logged in. */
.account {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
  min-width: 0;
}

.account-menu {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.account-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent-strong);
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
}

.account-name {
  min-width: 0;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

/* 删除：.auth-state / .auth-state-label（205–226 行）
   删除：.auth-form / .auth-fields 的横向布局（250–264 行）
   —— 表单现在只在对话框内出现，布局规则见 5.5 */
```

### 5.5 style.css — 文件末尾追加

```css
/* --------------------------------------------------------------------------
   Login dialog (P2)
   -------------------------------------------------------------------------- */

.dialog {
  position: fixed;
  inset: 0;
  z-index: 1100;                  /* 高于 restore modal 的 1000/1001 */
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 12vh var(--space-4) var(--space-4);
}

.dialog-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(17, 24, 39, 0.45);
}

.dialog-card {
  position: relative;
  width: min(420px, 100%);
  max-height: 76vh;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-5);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: 0 18px 48px -12px rgba(17, 24, 39, 0.38), var(--shadow-sm);
  animation: dialog-in 160ms cubic-bezier(0.4, 0, 0.2, 1);
}

@keyframes dialog-in {
  from { opacity: 0; transform: translateY(-8px); }
  to   { opacity: 1; transform: translateY(0); }
}

.dialog-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.dialog-head h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.dialog-head .icon-btn {
  margin-left: auto;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--muted);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  transition: background-color var(--ease), color var(--ease);
}

.icon-btn:hover {
  background: var(--surface-hover);
  color: var(--text);
}

.dialog-desc {
  margin: 0;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.65;
}

/* Form inside the dialog is a single column, full width. */
.dialog .auth-form {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--space-3);
  width: 100%;
}

.dialog .auth-fields {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  width: 100%;
}

.dialog .auth-field {
  flex: 0 0 auto;                 /* 覆盖 ≤640px 的 flex:1 1 140px */
  width: 100%;
}

.dialog .auth-field input {
  width: 100%;
  padding: 9px 12px;
  font-size: 14px;
}

.dialog .auth-actions {
  display: flex;
  gap: var(--space-2);
  margin-top: var(--space-1);
}

.dialog .auth-actions .auth-btn {
  flex: 1 1 auto;
  padding: 9px 14px;
}

/* 页面不滚动，视觉上沉入对话框 */
body.dialog-open {
  overflow: hidden;
}

@media (prefers-reduced-motion: reduce) {
  .dialog-card {
    animation: none;
  }
}
```

### 5.6 style.css — 替换 ≤640px 里的页头规则（原 1551–1600 行）

原规则把 .account 设为 width:100%、把 .auth-field 设为 flex:1 1 140px，在 nowrap 页头下会直接换行。整块替换为：

```css
@media (max-width: 640px) {
  .app-header {
    gap: var(--space-2) var(--space-3);
    height: 52px;
    padding: 0 14px;
  }

  .brand h1 {
    display: none;                /* 只留 logo */
  }

  .doc-summary {
    padding-left: 0;
    border-left: none;
  }

  .doc-summary .field-label {
    display: none;
  }

  .doc-current {
    max-width: 46vw;
  }

  .account {
    width: auto;
    margin-left: auto;
  }

  .account-name {
    max-width: 88px;
  }

  .dialog {
    padding: 0;
    align-items: flex-end;        /* 移动端改为底部抽屉 */
  }

  .dialog-card {
    width: 100%;
    max-height: 82vh;
    border-radius: var(--radius) var(--radius) 0 0;
    padding: var(--space-4) var(--space-4) var(--space-5);
  }

  .dialog .auth-field input {
    font-size: 16px;              /* 避免 iOS 聚焦缩放 */
  }
}
```

### 5.7 editor.js — 56 行后追加元素引用

```js
  const authUserEl = document.getElementById('auth-user');
  const authMessageEl = document.getElementById('auth-message');
  // P2: 账户入口与登录对话框（元素缺失时为 null，下面全部有 null 守卫）
  const authOpenButton = document.getElementById('auth-open');
  const accountMenu = document.getElementById('account-menu');
  const accountAvatarEl = document.getElementById('account-avatar');
  const authDialog = document.getElementById('auth-dialog');
  const authDialogClose = document.getElementById('auth-dialog-close');
```

### 5.8 editor.js — 替换 applyAuthState（304–319 行）

```js
  function applyAuthState() {
    const loggedIn = Boolean(authToken);

    // P2: 表单常驻在对话框里，不再随会话隐藏；页头只切换"登录"入口与账户芯片。
    if (authOpenButton) authOpenButton.hidden = loggedIn;
    if (accountMenu) accountMenu.hidden = !loggedIn;
    logoutButton.hidden = !loggedIn;
    authUserEl.textContent = loggedIn ? (authUsername || '已登录') : '未登录';

    if (accountAvatarEl) {
      const initial = (authUsername || '').trim().charAt(0).toUpperCase();
      accountAvatarEl.textContent = initial || '?';
    }

    if (!loggedIn) {
      currentRole = null;
      currentDocId = currentDocId || '';
      lockEditor('locked');
      setConnectionState('locked', '请先登录');
    }
    updateDocUi();
  }
```

> **必须删掉的四行**：authFields.hidden / loginButton.hidden / registerButton.hidden。否则用户退出登录后再打开对话框，会看到一个空表单（这三个元素被上一次会话隐藏后不会自动恢复）。

### 5.9 editor.js — 在 320 行之前插入（// ---- URL <-> document ---- 上方）

```js
  // ---- Auth dialog (P2) ---------------------------------------------------
  //
  // 只负责"把原有表单显示在模态里"以及焦点管理，不承载任何认证逻辑：
  // submitAuth / clearAuth / enterDoc 完全不改。

  const FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), input:not([disabled]), ' +
    'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const DIALOG_INERT_TARGETS = ['.app-header', '.app-shell', '#statusbar', '#status-error'];

  let authDialogReturnFocus = null;

  function dialogFocusable() {
    if (!authDialog) return [];
    const card = authDialog.querySelector('.dialog-card');
    if (!card) return [];
    return Array.prototype.filter.call(
      card.querySelectorAll(FOCUSABLE_SELECTOR),
      function (el) { return el.offsetParent !== null; }
    );
  }

  function setBackgroundInert(on) {
    DIALOG_INERT_TARGETS.forEach(function (selector) {
      const el = document.querySelector(selector);
      if (!el) return;
      if (on) {
        el.setAttribute('aria-hidden', 'true');
        if ('inert' in el) el.setAttribute('inert', '');
      } else {
        el.removeAttribute('aria-hidden');
        el.removeAttribute('inert');
      }
    });
  }

  function openAuthDialog() {
    if (!authDialog || !authDialog.hidden) return;
    authDialogReturnFocus = document.activeElement;
    authDialog.hidden = false;
    document.body.classList.add('dialog-open');
    setBackgroundInert(true);
    const items = dialogFocusable();
    if (items.length) items[0].focus();
  }

  function closeAuthDialog(options) {
    if (!authDialog || authDialog.hidden) return;
    authDialog.hidden = true;
    document.body.classList.remove('dialog-open');
    setBackgroundInert(false);

    const restore = !options || options.restoreFocus !== false;
    const target = authDialogReturnFocus;
    authDialogReturnFocus = null;
    if (restore && target && document.contains(target) &&
        !target.hidden && typeof target.focus === 'function') {
      target.focus();
    }
  }

  if (authOpenButton) {
    authOpenButton.addEventListener('click', openAuthDialog);
  }

  if (authDialogClose) {
    authDialogClose.addEventListener('click', function () {
      if (authBusy) return;   // 请求进行中不允许丢失结果
      closeAuthDialog();
    });
  }

  if (authDialog) {
    authDialog.addEventListener('click', function (event) {
      const target = event.target;
      if (!target || !target.classList ||
          !target.classList.contains('dialog-backdrop')) {
        return;
      }
      if (authBusy) return;
      closeAuthDialog();
    });
  }

  // Escape 关闭 + 焦点陷阱。与 history.js 的 Escape 处理互不干扰
  // （它只在恢复确认框可见时响应）。
  document.addEventListener('keydown', function (event) {
    if (!authDialog || authDialog.hidden) return;

    if (event.key === 'Escape' || event.key === 'Esc') {
      if (authBusy) return;
      event.preventDefault();
      closeAuthDialog();
      return;
    }

    if (event.key !== 'Tab') return;
    const items = dialogFocusable();
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    }
  });
```

### 5.10 editor.js — submitAuth 成功分支（465 行后）

```js
      applyAuthState();
      setNotice(authMessageEl,
        mode === 'register' ? '注册成功，已登录。' : '登录成功。', 'ok');

      // P2: 成功后立即收起对话框。不要恢复焦点——触发按钮此时已隐藏，
      // 焦点交给 enterDoc 之后的编辑区。
      closeAuthDialog({ restoreFocus: false });

      const targetDoc = readDocFromUrl() || authUsername;
      enterDoc(targetDoc, { history: 'replace' });
```

### 5.11 editor.js — clearAuth 的消息分支（510–512 行）

```js
    if (message) {
      setNotice(authMessageEl, message, tone || 'error');
      // P2: 该消息现在只在对话框里可见。会话失效属于必须打断的情况，
      // 主动弹出；"已退出登录"属于 info，保持静默，下次打开时可见。
      if ((tone || 'error') === 'error') {
        openAuthDialog();
      }
    }
```

### 5.12 editor.js — 删除 1501 行

```js
    setNotice(authMessageEl, '已恢复登录状态。', 'info');   // ← 删除整行
```

原因：提示现在写在已关闭的对话框里，永远不会被看到；留着只会在下次打开对话框时显示一条过期提示。连接成功已由状态栏表达。

### 5.13 P2 验收清单

**基础**

- [ ] 未登录首屏：页头只有 logo + 当前文档 + 一个"登录"按钮，没有任何输入框
- [ ] 点击"登录"→ 对话框出现，焦点在用户名输入框
- [ ] Tab / Shift+Tab 在对话框内循环，不会跑到背景
- [ ] Escape、×、点击遮罩 三种方式都能关闭
- [ ] 关闭后焦点回到"登录"按钮

**登录链路**

- [ ] 登录成功 → 对话框关闭，页头变"头像 + 用户名 + 退出"，文档自动打开，编辑区解锁
- [ ] 密码错误 → 对话框保持打开，红色错误显示在表单内
- [ ] 注册成功 → 同上，自动登录
- [ ] 退出登录 → 回到未登录页头，编辑区锁定，状态栏"请先登录"
- [ ] 退出后再次点击"登录"→ 表单字段完整可见（5.8 那个陷阱的验证点）
- [ ] 刷新页面（token 有效）→ 直接进入已登录态，不弹窗、不出现"已恢复登录状态"

**布局**

- [ ] 1440 / 1280 / 1024 / 768 / 390 五个宽度，页头始终单行，编辑区高度不被挤压
- [ ] 390px 下对话框为底部抽屉，输入框 16px 不触发 iOS 缩放
- [ ] 对话框打开时背景不可滚动，关闭后恢复

**可访问性**

- [ ] 键盘全程可完成登录，焦点环可见
- [ ] 读屏能读出"登录 CollabDoc"标题；背景内容不可访问
- [ ] 请求进行中（aria-busy="true"）时 Escape 与 × 不关闭

### 5.14 P2 风险与取舍

| 项 | 说明 |
|---|---|
| 必须同批上线 | 见 5.0。分批部署会出"页头常驻表单"的回归 |
| 登录成功无文字反馈 | 对话框立即关闭，"登录成功。"写进去也看不见。由状态栏"在线"承接；P4 的 toast 可再补 |
| 退出登录无即时提示 | clearAuth('已退出登录。','info') 不弹窗，下次打开对话框才看到 |
| 会话失效会自动弹窗 | clearAuth(...,'error') 会主动打开对话框。这是行为变化，需确认不打扰首次注册流程 |
| .hint 未删除 | 与 P2 清单的差异：删掉会让已登录用户失去"如何打开共享文档"的引导。改为在对话框说明里重复一句。若坚持删除，把 index.html:91-93 整块去掉即可，无 JS 依赖 |
| inert 兼容性 | Chrome 102+ / Safari 15.5+ / FF 112+。不支持时退化为 aria-hidden + 焦点陷阱，功能不缺失 |

---

## 6. 执行顺序与回归清单

### 6.1 阶段表

| 阶段 | 改动面 | 风险 | 依赖 |
|---|---|---|---|
| P0 | 纯 CSS 变量 | 低 | — |
| P1 | CSS + 少量 JS | 低（注意 remote-cursor 坐标） | P0 |
| P2 | HTML 结构 + auth JS | **高**（id 契约） | P0 |
| P3 | HTML 结构 + layout.js | **高**（DOM 移动影响 3 个模块） | P2 |
| P4 | CSS + 消息收敛 | 中 | P2 / P3 |
| P5 | comments.js 渲染 | 中（事件委托类名） | P3 |
| P6 | token 双主题 | 低 | P0、P3 |
| P7 | 媒体查询 + 抽屉 | 中（滚动坐标） | P3，且需先跑 P1 |
| P8 | 收口 | 低 | 全部 |

### 6.2 每阶段必跑的主路径回归（6 条，缺一不可）

1. 注册 → 登录 → 自动打开同名文档
2. 打开共享文档 → 角色徽章正确 → VIEWER 只读不可编辑
3. 两个浏览器同时编辑 → 远端光标位置准确、不漂移
4. 添加评论 → 点击定位 → 回复 → 解决 → 筛选
5. 保存版本 → 对比 diff → 恢复（含勾选检查点）→ 可再次恢复
6. 刷新页面（带 ?doc=）→ 会话恢复 → 布局（侧栏宽度/折叠/主题）持久化

### 6.3 回滚

```powershell
git diff --stat

# P2 单独回滚（三个文件属于同一个原子变更集，必须一起回滚）
git checkout -- src/main/resources/static/index.html `
                src/main/resources/static/style.css `
                src/main/resources/static/editor.js
```

P2 的三个文件是一个原子变更集，回滚时**一起**回滚。

---

## 7. 附录：DOM / 存储 / 事件契约清单

> 给任何 AI 改这个前端之前，先让它读这一节。改到下面任何一项，都会静默破坏功能。

### 7.1 元素 id（JS 通过 getElementById 直接获取）

```
账户    auth-form  auth-fields  auth-username  auth-password
        auth-login  auth-register  auth-logout  auth-user  auth-message
文档    doc-current  doc-role  doc-form  doc-input  doc-open  doc-new  doc-message
成员    members-panel  members-list  grant-form  grant-username  grant-role
        grant-submit  grant-message
在线    presence-panel  presence-list
历史    history-panel  history-count  version-form  version-label  version-create
        version-list  version-message  history-diff  history-diff-title
        history-to  history-diff-close  history-diff-body  version-restore
评论    comments-panel  comments-filter  comment-anchor-hint  comments-list
        comment-form  comment-input  comment-submit  comment-message
布局    sidebar-resizer  editor  remote-cursors  anchor-flash
状态    status-error  statusbar  status-connection  status-doc  status-role
        status-site  status-chars
模态    restore-modal-backdrop  restore-confirm-area  restore-checkpoint
        restore-confirm  restore-cancel
```

### 7.2 class 契约（被选择器或事件委托依赖）

- layout.js：.sidebar .panel-toggle、.panel-head、.panel、.collapsed、.dragging、body.resizing-sidebar
- presence.js：.presence-count、.presence-item、.presence-avatar、.presence-name、.presence-self、.presence-empty、.remote-caret、.remote-caret-label、.editor-area
- comments.js：.comment、.comment-head、.comment-actions、.comment-reply-form、.comment-replies、.comment-body、.comment-title、.comment-title-seq、.comment-title-preview、.comment-meta、.comment-badge、.comments-empty
- history.js：.version-item、.version-empty、.diff-row、.diff-add、.diff-remove、.diff-equal、.history-diff-select
- editor.js：.editor 上的 locked / readonly / blocked / checking；statusbar 的 data-state

### 7.3 localStorage

| key | 写入方 | 值 |
|---|---|---|
| collabdoc.token | editor.js | JWT |
| collabdoc.username | editor.js | 用户名 |
| collabdoc.collapsed-panels | layout.js | JSON 数组（面板 id） |
| collabdoc.sidebar-width | layout.js | 数字 px |

### 7.4 自定义事件与桥接对象

| 名称 | 方向 | 说明 |
|---|---|---|
| collabdoc:awareness | editor.js → presence.js | 远端光标列表 |
| collabdoc:state | editor.js → comments.js / presence.js | docId / role / username / loggedIn |
| collabdoc:focus-anchor | comments.js → editor.js | 请求高亮某条评论的锚点 |
| window.CollabDocBridge | 全局 | getSession / getAnchor / getVisibleIds / sendAwareness |

### 7.5 不可变项

- .editor:empty::before 等 5 条占位文案（style.css:817 有注释要求字节一致）
- 五个脚本的加载顺序（index.html:218-223）
- crdt.js 的全部内容
- WebSocket / REST 协议与消息类型
- lang="zh-CN" 与中文文案

---

*本文档仅为分析与方案，源文件未做任何修改。*
