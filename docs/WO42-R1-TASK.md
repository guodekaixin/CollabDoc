# WO-42 / R1 全屏门禁登录 -- 工作单

## 目标

把参考方案的「全屏门禁式登录」设计借鉴到现有真实前端：未登录时展示全屏登录/注册界面（桌面左品牌墙 + 右表单，手机单栏），登录后平滑进入工作台。**登录/注册必须继续走真实后端**，不得引入假数据或 CDN。

## 范围（允许修改的文件）

- `src/main/resources/static/index.html`
- `src/main/resources/static/style.css`
- `src/main/resources/static/editor.js`
- `src/main/resources/static/layout.js`

禁止修改：`crdt.js`、`comments.js`、`history.js`、`presence.js`、任何 Java 源文件、`pom.xml`。

## 具体要求

### 1. 门禁结构（index.html）

- 新增 `#auth-gate` 全屏层，作为未登录时的入口；包含品牌展示区（桌面宽屏可见）与登录/注册表单区。
- **表单必须复用现有 31 个 auth id**，不要新建平行表单：
  - `auth-form`（form）、`auth-fields`（容器）、`auth-username`、`auth-password`、`auth-login`（登录提交）、`auth-register`（注册）、`auth-message`（状态消息）。
  - 现有 `#auth-dialog` 可保留为兼容入口（例如登出后二次确认/小屏复用），但 `auth-form` 只能存在一份、id 不能重复。
- 登录/注册切换用两个按钮切换 `aria-pressed` 或类似状态，改变提交按钮文案（「登录并进入工作台」/「注册并创建私有工作区」）；参考原型的「tab-login / tab-register」语义用现有 id 承担，不自造 id 冲突。
- 去掉参考原型里的 `quickLogin`/假角色按钮、`state.versions/comments/members` 写死数据。

### 2. 真实认证流（editor.js）

- 复用现有 `submitAuth(mode)`：**注册走 `POST /api/auth/register`、登录走 `POST /api/auth/login`、token 写入 localStorage、角色由后端判定**。禁止新增任何伪造角色/绕过后端的快捷入口。
- 现有 `submitAuth` 成功后的行为保持不变：`applyAuthState()` 到 `closeAuthDialog()` 到 `enterDoc(targetDoc)`。
- 增加门禁显隐同步：在 `applyAuthState()` 里同步 `#auth-gate` 的 `hidden`（`loggedIn` 时隐藏门禁、显示工作台；未登录/登出时相反），并同步 `document.body` 的滚动锁类。
- 登出 `clearAuth()` 后必须回到门禁态，并清空 localStorage 中的 token/username（现有逻辑已做，确认不回退）。
- 焦点管理：门禁打开时焦点落到用户名输入框；表单提交失败时焦点回到出错字段；不要破坏现有登录弹窗的 Tab 循环/Esc/inert 逻辑（若门禁取代弹窗成为主入口，把等价的焦点捕获、Tab 循环、Esc 行为迁移到门禁）。
- 未登录时工作台（`.app-shell`/`#statusbar`/`#auth-dialog` 若保留）对辅助技术与键盘不可达：沿用现有 `setBackgroundInert` 机制，把 inert 目标扩展到门禁打开时的主工作区。

### 3. 布局与视觉（style.css）

- 门禁全屏覆盖，桌面左右分栏（左品牌墙约占 1/2、右表单居中），窄屏（<768px）堆叠为单栏并隐藏品牌墙。
- 品牌墙与表单配色沿用现有 CSS token（`--accent` 等），**本阶段不改 token 取值**（换 brand 蓝属于 R2）。可用 token 组合出层次，但不新增外部字体/图标库。
- 表单输入沿用现有 `.auth-field` 样式语言，保持 16px 防 iOS 缩放、最小 44px 触控目标。
- 深色模式下门禁可读，对比度 ≥4.5:1。

### 4. 与现有模块的衔接（layout.js）

- `syncAvailability()` 依赖 `#auth-logout` 的 `hidden` 来镜像登录态；门禁改造后这个机制必须继续有效。
- 门禁显示时，移动端 `#more-toggle` 菜单里的「登录」项行为保持一致（点击后聚焦门禁用户名，而不是打开已被取代的弹窗）。
- 不破坏 P7 移动壳：`@media (max-width:767px)` 下门禁不出现横向滚动，页头/底部动作栏在门禁态隐藏。

## 硬约束（违反即验收失败）

1. 31 个必留 id 全部存在且不重复；`node scripts/check-frontend-ids.mjs` 通过。
2. 不引 CDN / npm / 构建步骤；纯本地 CSS。
3. 不动 `crdt.js`；不改 5 条受保护 `.editor:empty::before` 文案；不改 P5 评论卡片 DOM 顺序；不改恢复弹窗时机。
4. 不改变 P0–P7 已验收的桌面/移动尺寸（页头 56/52、rail 56、侧栏 380、editor 720/17px、移动动作栏 48）。
5. `bash mvn17.sh test` 保持 152/152 全绿。

## 验收（必须贴真实输出）

1. `node scripts/check-frontend-ids.mjs` 通过。
2. `bash mvn17.sh test` 全绿（152/152）。
3. 真实浏览器（Chrome DevTools 协议，1440×900 与 390×844，浅色/深色各一遍）：
   - 未登录时门禁全屏可见、工作台隐藏且 `inert`、无横向滚动；
   - 注册新账号走真实后端成功（可查 `/api/auth/register` 201），登录后门禁隐藏、工作台显示、角色徽章来自后端（非前端伪造）；
   - 错误密码得到真实的「用户名或密码错误」提示，不进入工作台；
   - 登出后回到门禁、token 从 localStorage 清除、刷新仍在门禁态；
   - Tab 循环不逃逸门禁、Esc 行为合理；对比度抽样 ≥4.5:1；零 JS 报错。
4. 报告只写 ASCII 与中文，不要箭头/勾号/长破折号；贴命令真实输出与浏览器实测数值。

## 提交

不要 `git commit`、不要 `git push`，PM 验收后自己提交。
