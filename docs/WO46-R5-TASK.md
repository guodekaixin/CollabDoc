# WO-46 / R5 移动端与参考方案差异核对 工作单

目标：把参考原型的移动端设计点与当前 CollabDoc 的真实实现逐项核对，产出带实测证据的 Markdown 报告；本阶段只读，不改生产代码。

范围：只读 `src/main/resources/static/前端页面整改/参考代码.md`、`docs/09-参考方案前端重构规划.md` 与当前运行中的前端。浏览器覆盖 390×844 与 767px 边界，浅色/深色，未登录门禁与登录工作台；重点核对门禁单栏、底部 4 Tab + 连接状态、升起式抽屉、`⋯` 更多菜单、主题浮层、最近打开、嵌套 Diff 与恢复确认。

要求：
1. 输出 `docs/10-R5-移动端差异核对报告.md`：每项写清参考设计点、当前实现、结论（一致 / 有意偏离 / 已缺失）、实测数值或文件路径证据。
2. 有意偏离必须说明原因：假数据、假登录、Tailwind CDN、emoji 图标、写死版本/评论/成员、内联 onclick 等属于规划里明确丢弃或替换的设计，不算缺陷。
3. 若发现真实缺失（不是有意偏离），只记录到报告并给出最小修复建议，不在本阶段改代码，等用户确认。
4. 不引入任何依赖或 CDN；不删除/改动 31 个必留 id；不改任何 JS/CSS/HTML。
5. 报告完成后重跑 `bash mvn17.sh test` 与 `node scripts/check-frontend-ids.mjs`，确认基线仍为 152/152 与 31 id 通过。

验收（贴真实输出）：
- `bash mvn17.sh test` -> `Tests run: 152, Failures: 0, Errors: 0, Skipped: 0`；`BUILD SUCCESS`
- `node scripts/check-frontend-ids.mjs` -> `OK: all 31 required ids present`
- 报告文件存在且包含逐项核对表
- `git diff --stat -- src/main/resources/static` 为空（本阶段不改前端代码）

不要执行 `git commit` / `git push`，PM 自行提交。提交前：运行验收命令，把真实输出贴回来。
