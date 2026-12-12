# CollabDoc

一个基于 **RGA CRDT** 的实时协同文档编辑器：多个浏览器副本可以并发编辑同一篇文档，服务端只做合并、持久化与广播，不依赖 OT 的中心化转换。前端原生 JS 本地优先（local-first），后端 Spring WebSocket + MySQL 事件日志。

## 技术栈

- **Java 17** / **Spring Boot 3.5.14**
- **Spring WebSocket**（`TextWebSocketHandler`，不是 Netty）+ **REST API**
- **JWT（jjwt）+ BCrypt**：注册/登录、密码哈希、会话校验
- **文档 ACL**：按 `docId` 授权，角色为 **OWNER / EDITOR / VIEWER**
- **MySQL 8.4**：`op_log` 事件日志 + `doc_snapshot` 快照，以及评论/版本/ACL 表
- **Redis 可选缓存**：通过 `DocumentCache` 接口预留；当前默认实现为进程内缓存，缓存故障自动回源数据库
- **协作语义模块**：comment（评论/回复/解决/孤儿检测）、awareness（在线成员与光标）、version（历史/diff/恢复）
- **可观测性**：Spring Boot Actuator（health）+ Prometheus 指标
- **原生 JavaScript + CRDT**：`contenteditable` 编辑器，无 React/Vue
- **Docker Compose**：应用 + MySQL 一键编排
- 测试：JUnit 5 + AssertJ + jqwik（属性测试）+ H2（test profile）

## 架构

```mermaid
flowchart LR
    subgraph B["浏览器：每个窗口一个 replica"]
        UI["contenteditable 编辑器"]
        JS["crdt.js<br/>RGA 副本 + 本地操作"]
        FE["comments.js / presence.js / history.js"]
        UI --> JS
        UI --> FE
    end

    JS <-->|"WebSocket /ws/doc/:docId<br/>INSERT / DELETE / SYNC / AWARENESS"| GW
    FE <-->|"REST /api/auth /api/docs<br/>评论 / 版本 / 授权"| REST

    subgraph S["Spring Boot 3.5 / Java 17"]
        GW["Spring WebSocket 网关<br/>DocWebSocketHandler"]
        AUTH["Auth + ACL<br/>JWT / BCrypt / doc_acl<br/>OWNER / EDITOR / VIEWER"]
        RM["RoomManager<br/>docId -> Room 房间隔离"]
        DOC["Room 内服务端 RGA 副本"]
        AW["Awareness<br/>在线成员 / 光标（内存态）"]
        REST["REST API"]
        CM["Comment 模块<br/>评论 / 回复 / 孤儿检测"]
        VER["Version 模块<br/>历史 / diff / 恢复"]
        GW --> AUTH
        GW --> AW
        GW --> RM --> DOC
        REST --> AUTH
        REST --> CM
        REST --> VER
    end

    DOC -->|"追加事件日志 / 定期快照"| DB[("MySQL 8.4<br/>op_log / doc_snapshot / comment / version")]
    DOC -.->|"可选快照缓存"| CACHE[("Redis（可选）<br/>当前默认进程内缓存")]
    DB -->|"findAfterVector 之后的缺失操作"| GW
```

要点：

- 每个 `docId` 对应一个 `Room`，房间之间完全隔离；房间空了保留 5 分钟再回收。
- 服务端为每个房间维护一份 `RgaDocument` 副本，收到操作后先合并、再落库、再广播。
- 快照每 100 条操作写一次；恢复时仍会回放完整 `op_log`，因为 RGA 的后续插入依赖字符 ID 与墓碑锚点，纯文本快照不足以重建结构。
- WebSocket 握手先校验 JWT 与文档 ACL：文档的第一个访问者成为 OWNER，其余用户由 OWNER 授予 EDITOR / VIEWER；VIEWER 只能读取和发送感知消息。

## 已实现功能

- **JWT 登录/注册**：BCrypt 存储口令，登录签发 JWT，WebSocket 握手与 REST 接口都校验 Bearer token。
- **文档 ACL 与授权接口**：`GET /api/docs/{docId}/role`、`POST /api/docs/{docId}/grant`，角色为 OWNER / EDITOR / VIEWER。
- **授权目标校验（WO-38）**：`grant` 只接受已注册账号——用户名先 `trim`（`" bob "` 与 `"bob"` 落到同一行）、超过 32 字符直接 400、查 `app_user` 不存在则 400 `no account named "..."`；owner 也不能改自己的角色（否则会把自己降级、文档再没人能授权）。`doc_acl` 没有指向 `app_user` 的外键，此前任意字符串都能写进去，成员面板会出现永远无法登录的幽灵成员。
- **CRDT 协同编辑**：浏览器与服务端各持一份 RGA 副本，并发 INSERT / DELETE 最终收敛一致。
- **断线补发**：版本向量握手 + `findAfterVector`，补齐分区期间产生的缺失操作。
- **评论/回复/解决/孤儿检测**：评论锚定 `(lamport, siteId)` CharId，被锚定字符删除后标记 `orphaned`。
- **在线成员与光标感知**：`AWARENESS_UPDATE` / `AWARENESS` / `AWARENESS_SNAPSHOT`，内存态、不落库。
- **版本历史/diff/恢复**：保存版本、行级 diff、append-only 恢复；恢复时可选择是否生成 pre-restore checkpoint（默认不生成），OWNER 可删除版本；恢复确认改为顶部居中弹窗（含遮罩、Esc 关闭）。
- **评论卡片与锚点（P5）**：卡片改为「左侧 2px 语义条 + 无边框 + 悬停底色」（未解决=强调色 40%、已解决=灰、原文丢失=红色虚线），标题行仍是 `#序号 + 锚点前文本片段`、右侧相对时间（悬停显示绝对时间），正文 `作者名：评论内容`，操作 `回复 / 解决 / 删除` 为 12px 文字按钮、悬停或键盘聚焦时显形（触屏常显），回复缩进 12px + 1px 竖线且第三层不再缩进。
- **正文内联锚点（P5）**：未解决评论在正文对应字符处画 3px 色块，并在正文右侧留白放编号方块（编号与卡片 `#N` 一致）；点击方块会切到评论面板、把卡片滚到视野中央并高亮，同时闪烁正文锚点。坐标由 `editor.js` 统一计算并通过 `CollabDocBridge.getAnchorRect` 暴露（远端光标与锚点共用同一套内容空间换算），文本变化用 `requestAnimationFrame` 合帧重算，不新增轮询。
- **深色模式（P6）**：新增 `:root[data-theme="dark"]` 全套 token（画布 `#0b1220`、卡片 `#111827`、正文 `#e5e7eb`、强调色提亮到 `#818cf8`），浅色取值一个字没动，仍是默认。主题三选项（跟随系统 / 浅色 / 深色）放在左侧 rail 底部的 `#theme-toggle`，浮层复用在线成员那套定位与 Esc/点外关闭/焦点还原；偏好存 `collabdoc.theme`。「跟随系统」在 JS 里解析（`matchMedia` + `change` 监听），CSS 只留一份暗色表——同时写 `@media (prefers-color-scheme: dark)` 和 `[data-theme="dark"]` 两份，改一处忘另一处就会飘。首屏防闪靠 `<head>` 内联脚本：读 `localStorage` 并在样式表之前写好 `data-theme`；`<meta name="theme-color">` 随主题改写。
- **暗色下的手工修色**：`.editor-area` 径向渐变、输入框/下拉、`.diff-add|remove`（8% 透明绿/红 + `#6ee7b7`/`#fca5a5`）、四个 `.role-badge` 变体、评论卡左语义条、`.anchor-flash`、`#version-restore`。实心按钮（授权 / 保存版本 / 添加评论）在暗色仍用 `#4f46e5` + 白字（亮强调色当填充时白字只有 2.6:1），徽章 / 编号方块这类小 chip 改成深色字；远端光标与成员头像用两套调色板（`PALETTE_LIGHT` / `PALETTE_DARK`），切主题时重绘。
- **打印保持浅色**：`@media print` 强制浅色 token、隐藏 rail/侧栏/页头/状态栏/浮层，`.editor` 去掉卡片边框与阴影。

- **手机壳与底部动作栏（P7）**：<768px 从「桌面壳纵向堆叠」改成固定移动壳：52px 页头（品牌只剩图标、文档名居中、`⋯` 更多菜单）、单块独立滚动的画布（`body` 不再滚动，只有 `.editor-area` 滚，锚点/光标坐标仍按内容空间换算）、48px 底部动作栏（连接状态 + 文档/评论/历史/成员，未解决评论数显示为角标，选中态用 `aria-selected`、与 rail 共用同一套 `activateTab`）。登录/退出/主题/在线成员收进 `⋯` 菜单，菜单项与 rail 的 `#auth-open`/`#auth-logout`/`#theme-toggle`/`#presence-toggle` 是同一份状态（`hidden` 与 `aria-checked` 双向镜像）。侧栏改底部抽屉：`transform: translateY(100%)` + 抓取条 + ✕ + 遮罩，点「同一个 tab」或遮罩、Esc 关闭，抽屉打开时画布 `overflow: hidden` 不滚动；桌面宽度用 `resize` 兜底收起。点击正文里的评论编号方块（pin）会直接打开抽屉并切到评论面板。触屏目标统一 44px（面板折叠按钮用 `::after` 扩点击区），输入框在手机上 16px 防 iOS 缩放，toast 抬到动作栏之上，状态栏视觉隐藏但保留在无障碍树里（`aria-live` 仍归属它）。
- **图标、键盘与文案（P8）**：字符图标全部换成内联 `<symbol>/<use>`（品牌、四个 rail tab、主题、面板标题、折叠、关闭、评论解决），不引依赖不联网；绘图属性写在 CSS 上（`<use>` 影子树不继承 sprite 上的 presentation attributes），面板标题与空态的纯色方块也换成各自图标。动效一套曲线三档：hover 80ms、常规 160ms、进入 240ms；侧栏分隔条可 Tab 聚焦（`role=separator`，左右 16px、Shift 64px、Home/End 到界，`aria-valuenow` 同步）；恢复版本弹窗加背景 inert、Tab 循环与焦点归还，评论卡 `role=group`/`tabindex=0`，Enter/Space 定位正文锚点。角色徽章与 toast 统一中文（原始枚举留在 `title` 与 `?debug=1`），权限文案区分「无权访问」与「正在校验」，占位符颜色改 `--text-tertiary`，暗色品牌块保留实心靛蓝保证白图标对比度。桌面 1440×900 与手机 390×844 都验过，152/152 测试通过。
- **全屏门禁登录（R1，参考方案重构）**：未登录进入全屏门禁——桌面左品牌墙 + 右表单各 720px，不低于 768px 双栏、低于 767px 单栏；表单复用原有 31 个 auth id，登录/注册继续走真实 `/api/auth/register` 与 `/api/auth/login`，角色仍由后端判定，参考原型里的假角色快捷入口与写死数据全部丢弃。登出或 401 回到门禁，`<html>` 在样式表前预涂 `auth-locked` 防闪；门禁打开时工作台 `inert` + `aria-hidden`，Tab 在门禁内循环，Esc 不关闭（登录是必须的）；手机 390 单栏、输入 16px、按钮 44px、无横向滚动。桌面尺寸回归 56/56/380/720/17px/38 不变，152/152 测试通过。
- **品牌蓝卡片化视觉（R2，参考方案重构）**：仅改 `style.css`，把亮色主色切到 `#2563eb`/`#1d4ed8`、暗色文字/描边切到 `#93c5fd`/`#bfdbfe`，清掉所有写死的靛蓝色值；卡片圆角 14/16px、面板与门禁卡分层阴影，登录卡片与对话框圆角 16px。桌面与手机尺寸、断点、字号、31 个 id、JS 逻辑全部不变；实测门禁主按钮白字对比度 5.17、浅色角色徽章 9.52、深色角色徽章约 12.5，桌面/手机/深浅色与分隔条键盘回归通过。
- **文档快速切换（R3，参考方案重构）**：文档面板新增“最近打开”列表，按账号存 localStorage，只在真实角色校验成功后记录文档 ID，最多 6 条、去重、最新在前；点击条目走现有 `enterDoc()` 真实打开流程，不造假数据、不改后端。浏览器实测记录/排序/点击切换/刷新保留/登出隐藏/再次登录恢复均通过，手机抽屉内不横向溢出。
- **历史 Diff 与恢复视觉对齐（R4，参考方案重构）**：版本历史改为嵌套子视图，进入对比时隐藏版本表单与列表，顶部新增“返回列表”按钮；返回后恢复列表并把焦点交回选中的版本条目。Diff 数据仍来自真实 `/diff` 接口，恢复确认弹窗的 inert、焦点循环与 Esc 时机完全不变；浏览器实测增删行着色、返回焦点、深色与手机布局均通过。
- **移动端与参考方案差异核对（R5）**：只读核对，不改生产前端；390×844 与 767/768 断点、浅色/深色、真实登录态逐项对照参考原型。实测门禁单栏、48px 底部 4 Tab + 连接状态、顶 324/高 520 的升起式抽屉、`⋯` 菜单与主题、最近打开、嵌套 Diff 返回列表、恢复弹窗完整在视口内；差异均来自规划明确丢弃的假数据/假登录/Tailwind CDN/emoji/内联事件，无真实缺失。报告见 docs/10-R5-移动端差异核对报告.md；静态资源 diff 为空，152/152 与 31 id 通过。
- **纯文本粘贴防御**：只取 `text/plain`，富文本/图片粘贴不会污染编辑器 DOM，避免光标寻址错位导致整段误删。
- **侧栏图标导航 + 单面板（P3）**：56px 图标 rail（文档 / 评论 / 历史 / 成员）切换单个内容面板，选中的 tab 写入 `location.hash`（刷新保持）；面板内部取消 `max-height`，只有侧栏一层滚动，不再嵌套；侧栏宽度仍可拖拽（默认 380px，双击复位，状态持久化）。在线成员改为 rail 底部按钮弹出的浮层；评论未解决数量显示为 rail 角标；非 OWNER 不显示成员入口，未登录不显示历史入口（可用性由各模块的 `hidden` 驱动，选中态用 `is-active` 类，两者互不覆盖）。宽度 ≤767px 时 shell 纵向堆叠、rail 转为横向标签条。
- **编辑器画布排版（P1）**：正文无衬线 17px / 行高 1.75 / 行宽 720px / `tab-size:4`；焦点态改为左侧 3px 强调条；锁定/只读/校验中/无权限四态用顶部 2px 色条区分，校验脉冲仅作用于色条（`prefers-reduced-motion` 下停止）。
- **页头重构与登录模态（P2）**：页头改为固定 56px 单行三段式（品牌 / 当前文档与角色 / 账户）；登录表单从常驻页头移入对话框（`#auth-dialog`），带焦点捕获、Tab 循环、Esc/遮罩/关闭按钮退出、焦点还原与背景 `inert`；未登录时页头只保留品牌与登录按钮，窄屏（≤640px）对话框变为贴底抽屉。
- **状态收敛与反馈通道（P4）**：状态栏只常驻「连接状态 / 文档 / 可见字符」，站点与角色改由 `?debug=1` 显示；页头文档名旁新增同步徽章（已保存 / 同步中… / 离线，改动将在重连后同步 / 同步异常），由现有连接状态映射、不额外轮询；`aria-live` 从状态栏移到连接文案，避免字数变化被反复播报。反馈分四级：字段级 → 面板 `#*-message` → 右下角 toast（3.5s，成功类统一走这里）→ 阻塞对话框；`#status-error` 收进 `#toast-region` 作为错误通道，`showError/clearError` 契约不变。授权/保存版本/添加评论等异步按钮提交时置 `aria-busy` + 文案加省略号 + 禁用，完成后恢复。四个面板空态统一为 `.empty-state`（32px 图标位 + 标题 + 说明），加载与错误仍是纯文本。
- **actuator health + Prometheus 指标**：`/actuator/health` 与 `/actuator/prometheus` 暴露自定义协作指标。
- **Docker Compose 部署**：`docker compose up -d` 启动应用与 MySQL。

## 协作样式层

- **行内样式**：粗体、斜体、下划线、字号 8-72、文字颜色 `#RRGGBB`。
- **段落样式**：对齐 left/center/right/justify、首行缩进 0-4 em、段前/段后 0/4/8/12/16/24 px、行距 1-3。
- **数据模型**：样式不进 `op_log` / `SYNC`；`char_style` 表按 `CharId` 锚定；同一 `(targetId, attr)` 按 LWW 比较 `(lamport, siteId)`。
- **协议**：REST `GET/POST /api/docs/{docId}/styles`；WebSocket `STYLE_SET`（单条）与 `STYLE_BATCH`（单帧最多 500 条）。
- **渲染**：正文由段落块 + 行内 `<span>` 组成；`editorPlainText()` 统一提取文本；VIEWER 只读且能查看样式；原生撤销已禁用，提示用版本历史恢复。
- **已知限制**：样式随字符锚点，字符删除后 `char_style` 行保留为孤儿；空首段没有锚点；导入导出仍搁置，DOCX 样式保真尚未实现。

## 四条数据流

### 1. 本地编辑：零等待

`contenteditable` 的输入事件触发前后缀 diff，把变更转成字符级 `INSERT` / `DELETE`：

1. 先应用到浏览器里的 JS `RgaDocument`，立即刷新本地文本与字符计数；
2. 再把每条 `Operation` 通过 WebSocket 发给服务端；
3. 本地输入不等待服务端确认，因此输入延迟只取决于浏览器本身。

### 2. 远端同步：服务端合并 + 房间广播

服务端 `DocWebSocketHandler` 收到 JSON 操作后：

1. `Room.apply()` 在文档锁内调用 `RgaDocument.applyRemote()`，乱序或重复投递都能安全合并；
2. `DocumentStore.onOperation()` 把操作追加到 `op_log`，每满 100 条写一次快照；
3. `Room.broadcast()` 把**原始 payload** 转发给同房间的其他 session，不回发给发送者。

### 3. 断线重连：按版本向量补 SYNC

客户端握手 URL 带上自己每个站点已见的 Lamport 计数（版本向量）：

```text
ws://host/ws/doc/{docId}?vector=A:5,C:4
```

服务端 `findAfterVector(docId, seen)` 逐站点比较：只要某条操作的 `lamport` 大于它在向量里对应站点的阈值，就补发该操作，逐条封装成 `SYNC` 帧。客户端用 `applyRemote` 合并后重绘。这修复了早期只带单个 `lastLamport` 水位线时，落后站点产生的低 lamport 操作被永久跳过的问题（WO-6）。旧 `findAfter(docId, lastLamport)` 仍保留兼容，但不再是同步主路径。断线期间产生的本地操作进入前端 `outbox`，重连后按顺序补发；重复操作由 CRDT 的幂等性吸收。

### 4. 在线感知：只广播、不落库

客户端发送 `AWARENESS_UPDATE`（光标 CharId + 可选的 `selectionEnd`），服务端把当前房间的完整成员列表以 `AWARENESS` / `AWARENESS_SNAPSHOT` 帧广播给其他人。感知状态是**短暂态**：只存在于 `AwarenessService` 的内存里，不写 MySQL，也不进入 `op_log`；连接关闭即从列表移除。服务端对更新广播做 100ms 节流，客户端发送做 150ms 节流，心跳不触发广播。

## RGA 算法核心

每个字符有一个全局唯一 `CharId = (Lamport, siteId)`：先比 Lamport，再按 `siteId` 字典序破平，得到所有副本一致的全序。插入时记录前驱 `refId`；删除不物理移除，只打墓碑，保留位置作为后续插入的锚点。并发插入到同一位置时，从 `refId` 之后开始跳过 `CharId` 更大的节点，直到遇到更小的 ID；依赖尚未到达的操作先进入 pending，前驱到达后重试。于是最终顺序只由 ID 全序和 `refId` 决定，与投递顺序无关，所有副本收敛到同一内容。

## 快速开始

### 0. 本机 JDK 17 与 `mvn17.sh`

本项目固定使用 **JDK 17**。仓库根目录的 `mvn17.sh` 只是为了避免 Git Bash 下 `mvnw` / classworlds 的路径问题：它把 `JAVA_HOME` 指向 `C:/Program Files/Java/jdk-17`，并直接调用本机 Maven（`C:/Program Files/Java/apache-maven-3.9.16/bin/mvn.cmd`）。所有命令都通过它执行：

```bash
bash mvn17.sh -version
```

### 1. 跑测试（无需 MySQL / Redis）

```bash
bash mvn17.sh test
```

当前结果：**152 个测试全部通过**（在原有 200 组 jqwik 随机并发序列 + 10 客户端并发压测之上，新增 ACL/JWT、评论、awareness、版本历史与向量同步的单元/集成测试，以及可选 checkpoint / 删除版本测试）。测试 profile 使用 H2 内存库，schema 由 `src/main/resources/schema.sql` 自动初始化。

### 2. 本机没有 MySQL 时启动（test profile + H2）

```bash
bash mvn17.sh spring-boot:run \
  -Dspring-boot.run.profiles=test \
  -Dspring-boot.run.useTestClasspath=true
```

然后打开 <http://localhost:8080/?doc=demo>，用两个浏览器窗口编辑同一 `docId` 即可看到实时同步。

> **为什么必须加 `-Dspring-boot.run.useTestClasspath=true`？**
> H2 在 `pom.xml` 里是 `<scope>test</scope>`，`spring-boot:run` 默认只使用运行时 classpath，直接执行 `... -Dspring-boot.run.profiles=test` 会报
> `Cannot load driver class: org.h2.Driver`。先跑 `mvn test` 也不会改变依赖 scope，必须显式让插件带上 test classpath（本机已实测可启动，Tomcat 监听 8080）。

集成冒烟脚本 `scripts/wo19-integration-smoke.mjs` 需要一个监听 **18089** 的服务实例。用 test profile 指定端口启动后，另开终端运行：

```bash
bash mvn17.sh spring-boot:run \
  -Dspring-boot.run.profiles=test \
  -Dspring-boot.run.useTestClasspath=true \
  -Dspring-boot.run.arguments=--server.port=18089

node scripts/wo19-integration-smoke.mjs
```

脚本默认请求 `http://127.0.0.1:18089`，可用 `COLLABDOC_BASE` 覆盖。

### 3. 生产模式（MySQL 8.4）

```bash
# 1) 建库并导入表结构（生产不会自动执行 schema.sql）
mysql -u root -p -e "CREATE DATABASE collabdoc CHARACTER SET utf8mb4;"
mysql -u root -p collabdoc < src/main/resources/schema.sql

# 2) 配置连接信息并启动
export COLLABDOC_DB_USERNAME=collabdoc
export COLLABDOC_DB_PASSWORD='your-password'
bash mvn17.sh spring-boot:run
```

生产 profile 默认连接 `jdbc:mysql://localhost:3306/collabdoc`，可用 `application.yml` 或环境变量覆盖。`spring.sql.init.mode=never`，建表交给部署流程。

### 4. Redis 缓存（可选）

`DocumentCache` 是缓存扩展点，默认 `InMemoryDocumentCache`。当前仓库没有引入 Redis 客户端依赖；需要多实例共享快照缓存时，实现一个 `DocumentCache` Bean 即可，读写失败会被 `DocumentStore` 捕获并回源 MySQL，不影响主流程。

## 验收脚本

所有脚本只使用 Node 内置 `fetch` / `WebSocket`，无需安装依赖。除标注外都需要一个已启动的服务实例。

| 脚本 | 用途 | 期望端口 |
| --- | --- | --- |
| `scripts/check-frontend-ids.mjs` | 校验 `index.html` 仍包含前端依赖的 31 个 DOM id | 无需服务 |
| `scripts/frontend-logic-smoke.js` | 前端访问链：role 预检 → WS 认领 → 无权限 403 | 默认 8080（示例用 18080） |
| `scripts/skeleton-smoke.js` | 注册/登录 → 认领文档 → 授权 EDITOR → 双端 WS | 默认 8080（示例用 18080） |
| `scripts/ws-auth-smoke.js` | 注册/登录 + 带 token 握手，以及无 token / 坏 token 拒绝 | 默认 8080（示例用 18080） |
| `scripts/wo12-comment-smoke.mjs` | 评论创建/列表/解决/级联删除，VIEWER 403 | 18080 |
| `scripts/wo12-anchor-smoke.mjs` | 评论锚点与孤儿检测（删除锚定字符后 `orphaned=true`） | 18080 |
| `scripts/wo13-presence-smoke.mjs` | 双客户端在线列表、光标广播、非法帧 ERROR、离开移除、文档隔离 | 18081 |
| `scripts/wo14-version-smoke.mjs` | 版本创建/列表/diff、append-only 恢复与权限 | 18082 |
| `scripts/wo17-presence-ui-smoke.mjs` | 浏览器 + Node 客户端双向 presence（需浏览器状态文件） | 18087 |
| `scripts/wo19-integration-smoke.mjs` | 三用户同房间串联评论/感知/版本/隔离 | 18089（`COLLABDOC_BASE` 可覆盖） |
| `scripts/wo21-restore-delete-smoke.mjs` | 可选 checkpoint 恢复、版本删除权限与 404 | 18090（可覆盖） |

## 实测性能

压测代码：`src/test/java/com/.../stress/ConcurrentEditingStressTest.java`。

**测试条件**

- 10 个并发客户端（真实线程，同一启动栅栏），每个客户端插入 100 个字符，再删除每第 10 个字符；
- 共 **1000 INSERT + 100 DELETE = 1100 次操作**；
- 10 个副本各自已包含本客户端历史，再交叉应用完整操作集，共 **11,000 次 `applyRemote`**（自身操作按幂等重放计入）；
- 合并顺序按客户端轮转、每个副本使用不同起点，模拟不同的广播到达顺序；
- 本机 Windows 11、JDK 17.0.12、Maven 3.9.16；在完整 `bash mvn17.sh test` 的同一 JVM 内测得；
- 1 轮预热丢弃，5 轮计时取中位数；只测**纯内存 CRDT 合并**，不含 WebSocket 网络、JSON 序列化和 MySQL 写入。

**一次验收运行的输出（2026-12-09）**

```text
================ CollabDoc stress test ================
Config        : 10 concurrent clients x 100 inserts + 10 deletes/client
Operations    : 1100 total (1000 INSERT + 100 DELETE)
Merge calls   : 11000 applyRemote (10 replicas x 1100 ops, own ops replayed idempotently)
Merge time    : 49.058 ms (median of 5 rounds; min 44.954, max 87.634)
Throughput    : 224,223 ops/s (median)
Convergence   : 10/10 replicas content() identical, length 900
Memory (RGA)  : totalChars=1000, visibleChars=900, tombstones=100, ratio=1.111
========================================================
```

- **收敛**：10/10 个副本的 `content()` 完全一致，长度 900，`pendingOperationCount=0`；断言失败会让测试直接失败。
- **内存结构**：节点数 `totalChars=1000`，可见字符 `visibleChars=900`，墓碑 100，比值 **1.111**。墓碑用于保留插入锚点，后续可通过快照 + 稳定前缀做 GC。
- 计时随机器负载和 JVM 状态波动；同一测试单独运行时中位数会明显低于套件内运行（本机观察到约 13 ms 量级），因此上表只代表这次完整验收运行的实测值，不做跨环境承诺。

## 目录结构

```text
src/main/java/com/.../
  crdt/          RGA 核心：CharId / Operation / RgaDocument / VectorClock
  gateway/       Spring WebSocket 网关、Room / RoomManager、握手拦截器
  auth/          JWT / BCrypt、文档 ACL（OWNER/EDITOR/VIEWER）、授权接口
  comment/       评论/回复/解决/删除、CharId 锚点与孤儿检测
  awareness/     在线成员与光标（内存态、100ms 广播节流）
  version/       版本历史、行级 diff、append-only 恢复
  persistence/   op_log、快照、DocumentStore、可替换缓存
  metrics/       Prometheus 自定义指标
src/main/resources/static/
  crdt.js        JS 版 RGA（与 Java 对等）
  editor.js      contenteditable + diff + WebSocket + 重连
  comments.js    评论面板、锚点缓存、孤儿状态刷新
  presence.js    在线成员列表与远端光标覆盖层
  history.js     版本历史面板、diff 展示、恢复
src/test/java/com/.../
  crdt/          单元测试 + jqwik 属性测试
  gateway/       房间隔离、广播、断线清理、awareness
  auth/          JWT / ACL 权限
  comment/       评论与锚点
  awareness/     感知状态与节流
  version/       版本、diff、恢复
  metrics/       Prometheus 端点
  persistence/   H2 下的写入、快照、重连补发、向量同步
  stress/        10 客户端并发压测
```

## 已知限制

- 房间状态在单进程内，未做多实例房间路由；多实例部署需要共享广播（如 Redis Pub/Sub）并把房间归属做一致性路由。
- 评论、在线感知、版本历史都按 `docId` 隔离，但仍运行在单进程模型里（感知状态不落库）；多实例部署同样需要房间路由与共享广播。
- 墓碑只增不减，未实现物理 GC；长时间高频删除的文档需要配合完整状态快照或稳定前缀清理。
- 压测覆盖算法层合并，不覆盖真实网络、数据库和前端渲染的端到端吞吐。
- 没有邮件、通知或 webhook；协作提醒只在页面内展示。
- 不支持富文本，编辑器只处理纯文本 contenteditable；从网页复制内容时只会保留 `text/plain`，图片会被忽略。

## 凭证配置（重要）

仓库中**不含任何真实凭证**。启动前自行设置环境变量（参见 `.env.example`）：

- `COLLABDOC_DB_PASSWORD` — 本机/容器 MySQL 密码
- `COLLABDOC_JWT_SECRET` — JWT 签名密钥，至少 32 字节
- `COLLABDOC_DB_USERNAME` / `COLLABDOC_JWT_TTL_SECONDS` — 可选

生产配置 `application.yml` 只保留明显占位默认值（`change-me`）；生产部署必须显式提供上述变量。测试配置 `application-test.yml` 使用固定的非敏感测试密钥，仅配合 H2 内存库。

## Git 协作约定

本项目**每次修改后都要提交并推送**到 origin（https://github.com/guodekaixin/CollabDoc.git）。一键完成：

```bash
bash scripts/git-sync.sh "feat: 你的改动说明"
```

脚本会自动 `git add -A`、commit、并通过本机 HTTP 代理推送（GitHub 直连不稳定）。`.gitignore` 已排除 `target/`、`.env`、IDE 文件等，不会误提交凭证或构建产物。

## 简历素材

见 [`docs/RESUME_BULLETS.md`](docs/RESUME_BULLETS.md)：7 条 bullet，附面试官可能追问的问题与回答要点。
