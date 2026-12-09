# WO-19 Work Order: Integration Smoke + Documentation Wrap-up

Working directory: C:/My Project/tentative/CollabDoc

## Goal
Final stage. Add ONE integration smoke script that drives three real users in the same room across all three P0 features, and bring the project docs up to date with what actually exists. Do NOT change any Java or frontend source.

## Part 1: NEW `scripts/wo19-integration-smoke.mjs`
A Node ESM script (use global `WebSocket`, `fetch`; no new dependencies). Base URL defaults to `http://127.0.0.1:18089` and must be overridable via `process.env.COLLABDOC_BASE` (derive the WS base by replacing `http` with `ws`). Use a unique suffix from `Date.now()` for all usernames/doc ids.

Setup:
- Register three users: owner, editor, viewer.
- Log all three in; owner opens doc `<doc>` so the owner ACL is created, then owner `POST /api/docs/{doc}/grant` with EDITOR for editor and VIEWER for viewer.
- Connect all three WebSocket clients to `/ws/doc/{doc}?token=...`; wait for WELCOME. Each client collects frames.

Exercise all three features in the SAME room, interleaved:
1. **Comments**: owner creates a comment with an anchor `{lamport, siteId}` (a harmless made-up-but-well-formed anchor is fine, e.g. `{lamport:1, siteId:"seed"}`); editor replies to that comment; viewer lists comments (200) but gets 403 when trying to create one.
2. **Presence / cursor**: all three send `AWARENESS_UPDATE` frames with distinct well-formed cursors; assert each client's latest awareness list contains all three usernames, and that each user's cursor is present on at least one client's list.
3. **Versions**: owner creates a version with label "integration-1"; editor creates a version with label "integration-2"; viewer can list/diff (200) but gets 403 creating; owner restores version 1 and gets a 200 `RestoreResult` with `newVersionNo > 1`.
4. **Isolation**: create a second doc owned by owner, list its comments/versions and assert they are empty (no data leaked from the first doc).

Assertions must print one `ok - ...` line each and the script must end with `WO19 INTEGRATION SMOKE PASSED`. On any failure print `FAIL: ...` and `process.exit(1)`. Do not use fake/simulated results: every assertion must come from real HTTP/WS responses. Do NOT git commit.

## Part 2: README.md — bring it up to date
Rewrite the stale parts only; keep the existing structure and tone. Required changes:
- 技术栈: add JWT + BCrypt login, document ACL (OWNER/EDITOR/VIEWER), comment/presence/version modules, Prometheus + actuator, Docker Compose.
- 架构 mermaid: add the auth/ACL layer and the three new modules (comment / awareness / version). Do not break the existing diagram.
- 三条数据流 section: update the reconnect description from `lastLamport` to Vector Clock (`findAfterVector`) — WO-6 fixed the old "missing low-lamport operations" bug. Add a short fourth bullet about awareness being ephemeral (broadcast only, no DB).
- §1 test count: change 29 to **140** and mention what the extra tests cover (ACL/JWT, comments, awareness, versions, vector sync).
- Quick start: add a line that the integration smoke needs a service on port 18089 and show the `-Dspring-boot.run.arguments=--server.port=18089` variant. Keep the existing commands.
- Add a `## 已实现功能` section listing, with one line each: JWT 登录/注册、文档 ACL 与授权接口、CRDT 协同编辑、断线补发、评论/回复/解决/孤儿检测、在线成员与光标感知、版本历史/diff/恢复、actuator health + Prometheus 指标、Docker Compose 部署.
- Add a `## 验收脚本` section listing every `scripts/*smoke*` / `check-frontend-ids.mjs` with one-line purpose and the port it expects.
- 目录结构: add `auth/`, `comment/`, `awareness/`, `version/`, `metrics/` Java packages and `comments.js`, `presence.js`, `history.js` frontend files.
- 已知限制: add that comments/presence/versions are per-document but still single-process; no email/notification/webhook; no rich text.
- Keep 凭证配置 and Git 协作约定 unchanged. Update 简历素材 line if bullet count changes.

## Part 3: docs/RESUME_BULLETS.md — add 3 bullets
Append exactly three new bullets, each with a 2-3 sentence "做了什么 + 关键决策 + 可量化结果" and 2 interview follow-ups with answer hints (matching the existing style):
- **Bullet 5**: comment anchoring with `{lamport, siteId}` CharId + `isVisible()` tombstone check + orphaned flag; why a plain text offset would break under concurrent edits.
- **Bullet 6**: awareness protocol design — ephemeral, not persisted; 100ms server throttle / 150ms client throttle; VIEWER may send cursor; malformed frames answered with ERROR without disconnecting.
- **Bullet 7**: version restore must be append-only in an event-sourced RGA — LCS keeps shared characters' CharIds (protecting comment anchors) and appends only differing INSERT/DELETE; automatic pre-restore checkpoint makes it reversible; live room broadcast syncs active sessions.
Also add a short `## 本轮新增面试追问` section with 3 hard questions across these bullets (e.g. "恢复时为什么不直接覆盖 op_log？", "评论锚点为什么不用字符下标？", "awareness 为什么不上数据库？").

## Part 4: docs/06-问题与Bug复盘-面试素材.md — append a new section
Add `## 第六部分：协作语义层与前端接入的真实 bug` with these four entries, each using the existing 现象 / 排查 / 根因 / 修复 / 验证 / 30 秒讲法 format (keep it compact — 8-15 lines each):
- **C1 (WO-16)**: clicking the comment input moved the caret out of the editor so `getAnchor()` became null and comment submission silently failed; fix = cache last valid anchor + visible hint.
- **C2 (WO-16)**: after deleting anchored text the comment list only showed "原文已删除" after a full refresh; fix = 1000ms debounce reload on editor input, skip while typing in the comment panel.
- **C3 (WO-18)**: first page load's early 403 was cached by a de-dup signature that ignored role; panel stuck at "无权进行此操作" until F5; fix = include role/token in signature + clear signature on failure + clear stale message on success.
- **D1 (WO-17)**: Node smoke script intermittently died with `stdin is not a tty` under Git Bash; root cause environmental (not product), fixed by running with `< /dev/null`; explicitly label it as a tooling issue, not a technical bug.

## Acceptance (paste REAL output)
1. `node --check scripts/wo19-integration-smoke.mjs` -> syntax OK.
2. `bash mvn17.sh test` -> 140/140 green.
3. `grep -c "Bullet" docs/RESUME_BULLETS.md` -> at least 7 (including follow-up mentions).
4. `git status --short` -> only scripts/wo19-integration-smoke.mjs, README.md, docs/RESUME_BULLETS.md, docs/06-问题与Bug复盘-面试素材.md changed/added (plus already-untracked docs/WO18-*.md).
5. Do NOT git commit. PM will start a service on 18089 and run the integration smoke.
