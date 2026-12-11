# WO-43 / R2 品牌蓝卡片化视觉 工作单

目标：把 R1 之后的界面配色从靛蓝切到参考方案品牌蓝，并把卡片化层次做实；只改 CSS，不动任何布局尺寸与 JS/HTML。

范围：仅 `src/main/resources/static/style.css`。禁止改 `index.html`、任何 `.js`、`crdt.js`、README/docs（PM 自行更新）、5 条 `.editor:empty::before` 文案、P5 评论卡片 DOM 顺序、恢复弹窗打开/关闭时机。

要求：
1. 亮色 token：`--accent:#2563eb`；`--accent-strong:#1d4ed8`；`--accent-soft:#eff6ff`；`--accent-border:#bfdbfe`；`--accent-ring:rgba(37,99,235,0.16)`；`--role-owner:#1d4ed8`；`--role-owner-bg:#eff6ff`。
2. 暗色 token（` :root[data-theme="dark"] `）：`--accent:#93c5fd`；`--accent-strong:#bfdbfe`；`--accent-soft:rgba(147,197,253,0.16)`；`--accent-border:rgba(147,197,253,0.45)`；`--accent-ring:rgba(147,197,253,0.28)`；`--role-owner:#bfdbfe`；`--role-owner-bg:rgba(147,197,253,0.16)`。
3. 清掉所有写死的靛蓝字面量（注释也算）：`rgba(79,70,229,...)` -> `rgba(37,99,235,...)`；`#3730a3` -> `#1e3a8a`（3 处）；`#4f46e5` -> `#2563eb`（暗色实心填充与品牌块）；`#4338ca` -> `#1d4ed8`（hover）；`rgba(129,140,248,...)` -> `rgba(147,197,253,...)`；`#818cf8`/`#a5b4fc`/`#eef2ff`/`#c7d2fe` 随对应 token 一起改。重点位置：`::selection`、`.logo`、`.auth-btn-primary`/`.doc-btn-primary`、`.editor-area` 亮/暗渐变、`@keyframes editor-checking`、`.anchor-mark`、`.anchor-flash`、`.comment` 左边框、`.auth-gate-brand::before`、3 处 `#3730a3`、相关说明注释。
4. 卡片化（只改视觉，不改尺寸）：`--radius:14px`；`--radius-lg:16px`；`--shadow: 0 1px 3px rgba(17,24,39,0.08), 0 16px 40px -16px rgba(17,24,39,0.24)`；`--shadow-md: 0 10px 30px -10px rgba(15,23,42,0.18), 0 2px 8px rgba(15,23,42,0.08)`；`.panel` 的 `box-shadow` 从 `var(--shadow-xs)` 改为 `var(--shadow-sm)`；`.auth-gate-card` 与 `.dialog-card` 用 `var(--radius-lg)` 和 `var(--shadow-md)`。`.sidebar .panel` 仍无边框无阴影。不得改 width/height/padding/margin/grid-template-columns/媒体查询断点/字号/行高；桌面尺寸必须保持页头 56、rail 56、侧栏 380、编辑器 720、状态栏 38。
5. 不引入 CDN、依赖、构建步骤；保持离线可用。

验收（贴真实输出）：
- `bash mvn17.sh test` -> `Tests run: 152, Failures: 0, Errors: 0, Skipped: 0`；`BUILD SUCCESS`
- `node scripts/check-frontend-ids.mjs` -> `OK: all 31 required ids present`
- `grep -nE "79, 70, 229|4f46e5|4338ca|129, 140, 248|818cf8|a5b4fc|3730a3|eef2ff|c7d2fe" src/main/resources/static/style.css` -> 无命中
- 无 CDN / 无新依赖；`bash mvn17.sh process-resources -q` 同步静态资源

不要执行 `git commit` / `git push`，PM 自行提交。提交前：运行验收命令，把真实输出贴回来。不要只描述你改了什么。
