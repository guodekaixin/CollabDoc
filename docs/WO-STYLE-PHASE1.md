# 工作单：样式层阶段 1（后端数据模型、REST、WS）

## 目标
给 CollabDoc 增加字符锚定的协作样式后端：数据表、读写服务、REST 接口、WebSocket 广播。不碰前端。

## 范围
- 可改：`src/main/resources/schema.sql`；`src/main/java/.../gateway/DocWebSocketHandler.java`；新建 `src/main/java/.../style/` 包（`StyleOp`、`StyleService`、`StyleController`、`StyleValidationException`）；新建 `src/test/java/.../style/` 下测试。
- 不改：`src/main/resources/static/*`、`crdt/*`、`persistence/*`、`pom.xml`、既有测试文件。
- 包声明照抄现有 `auth` 包文件第一行，不要猜包名。

## 要求
1. `schema.sql` 追加 `char_style` 表：`doc_id VARCHAR(255) NOT NULL`、`target_lamport BIGINT NOT NULL`、`target_site_id VARCHAR(255) NOT NULL`、`attr VARCHAR(64) NOT NULL`、`value VARCHAR(255) NOT NULL`、`op_lamport BIGINT NOT NULL`、`op_site_id VARCHAR(255) NOT NULL`、`created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`，主键 `(doc_id, target_lamport, target_site_id, attr)`。按文件现有写法追加 `CREATE INDEX IF NOT EXISTS idx_char_style_doc_id ON char_style (doc_id)`，并注释 H2/MySQL 差异。
2. `StyleOp` record 字段：`String docId, long targetLamport, String targetSiteId, String attr, String value, long lamport, String siteId`，JSON 字段名与 Java 字段名一致。`attr` 白名单：`bold`、`italic`、`underline`、`fontSize`、`color`、`paragraph.align`、`paragraph.indent`、`paragraph.spaceBefore`、`paragraph.spaceAfter`、`paragraph.lineHeight`。校验：布尔属性只接受 `true`/`false`；`fontSize` 8 到 72 的数字；`color` 为 `#RRGGBB`；`align` 为 `left`/`center`/`right`/`justify`；`indent` 0 到 10；`spaceBefore`/`spaceAfter` 0 到 100；`lineHeight` 1 到 3；`value` 最长 64。
3. `StyleService` 用 `JdbcTemplate`：`apply(StyleOp)` 按主键查已有行，比较 `(opLamport, opSiteId)` 字典序，只有更新的一边胜出才写；`styles(docId)` 返回全量 `List<StyleOp>`；`effectiveFor(docId, targetLamport, targetSiteId)` 返回 `Map<String,String>`。`apply` 用 `synchronized` 或 `@Transactional` 保护，避免并发覆盖。
4. `StyleController` 映射 `/api/docs`：`GET /{docId}/styles` 读全量（有该文档 ACL 角色即可读）；`POST /{docId}/styles` 接收 `{"ops":[StyleOp...]}`，最多 500 条，OWNER/EDITOR 可写，VIEWER 或无角色 403，缺登录头 401。复用现有 `JwtTokenProvider.parseToken` 与 `AclService.roleFor`，认证失败用 `InvalidTokenException` 交给 `@ExceptionHandler` 返回 401；不要复制整份 `DocAccessController`。
5. `DocWebSocketHandler` 新增 `type == "STYLE_SET"` 分支，放在 `AWARENESS_UPDATE` 之后、Operation 解析之前。VIEWER 调 `sendError` 拒绝；解析或校验失败 `sendError` 且不断连；成功调用 `StyleService.apply` 后 `room.broadcast` 原始消息给其他客户端。生产注入 `StyleService`：增加带 `StyleService` 的 `@Autowired` 构造器，并保留现有 4/3/2/1 参数构造器（styleService 为 null 时回 ERROR "style service unavailable"），既有测试不得因构造器变化失败。
6. 不改 Operation/RGA 路径；样式不写 `op_log`，`SYNC` 不补发样式，客户端靠 `GET styles` 拉全量。

## 测试
- `StyleServiceTest`（`@SpringBootTest`、`@ActiveProfiles("test")`）：LWW 取 lamport 大者、同 lamport 取 siteId 字典序大者、不同 attr 互不覆盖、非法 attr/值抛 `StyleValidationException`、`effectiveFor` 只含胜出值。
- `StyleControllerTest`（MockMvc，参考 `CommentControllerTest` 的 `jwtTokenProvider.generateToken(...)`）：owner 写 200、viewer 写 403、无角色 403、无 Authorization 401、GET 返回刚写样式、超过 500 条 400。
- `DocWebSocketHandler` 增加 `STYLE_SET` 分发测试（参考 `DocWebSocketHandlerTest` 的 mock session）：VIEWER 收到 ERROR 且不落库。

## 验收
运行 `bash mvn17.sh test`，把真实输出贴回来（含 `Tests run` 数字与 `BUILD SUCCESS`）。不要只描述改了什么。
提交前运行 `git diff --check`，确认没有新增敏感信息或双花括号占位符。
