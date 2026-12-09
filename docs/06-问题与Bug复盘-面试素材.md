# CollabDoc 问题与 Bug 复盘（面试素材）

> 所有 bug 均来自真实开发过程，每条都走过「现象 → 排查 → 根因 → 修复 → 验证」闭环，代码和测试都在项目里，经得起追问。
>
> 用法：**S 级两条必须能脱稿讲 2 分钟**；A 级理解根因即可；环境坑不要讲成技术深度（面试官一听就知道是工具问题，反而减分）。
>
> 一句话原则：讲 bug 讲「我当时怎么判断的」，不只讲「最后改了哪一行」。

---

## 分级速览

| 级别 | Bug | 为什么值得讲 | 话术准备 |
| --- | --- | --- | --- |
| **S1** | 单一 Lamport 时间戳导致分区操作永久丢失 | 经典分布式问题，多数人只会背概念，你是真踩到并修了 | 脱稿 2 分钟 |
| **S2** | 指标埋点静默失效（Spring 多构造器注入陷阱） | 体现可观测性 + Spring 容器 + 测试层次的 understanding | 脱稿 2 分钟 |
| A1 | 属性测试生成器 `bound must be positive` | 属性测试经验，说明你懂测试生成不是固定用例 | 1 分钟 |
| A2 | `@SpringBootTest` 没激活 test profile | Spring profile 隔离的基本功 | 1 分钟 |
| A3 | 快照断言 `expected 6 but was 5` | 判断「是代码错还是测试错」的工程判断力 | 30 秒 |
| B1 | crdt.js 冒烟测试漏了删除双向广播 | 测试脚本自身的 bug，**诚实边界，别当技术深度讲** | 知道即可 |
| 环境坑 | Docker 网络 / JDK / 桥接超时等 8 项 | **不要讲成技术 bug**，见第四部分 | — |

---

## 第一部分：S 级——分布式一致性 bug

### S1. 单一 Lamport 时间戳导致分区期间的操作永久丢失

**这是整个项目最值钱的一条。** 它不是"写错了"，而是设计方案在有网络分区时天然有漏洞，靠测试才暴露出来。

#### 现象

断线重连同步用的是「客户端携带 `lastLamport`，服务端补发 lamport 更大的操作」。测试构造了这样一个场景：

- 副本 A 的 Lamport 时钟走到 5，然后断线。
- 副本 C 在这期间没收到 A 的后续操作，本地时钟只到 3，它产生了一个 `lamport=4` 的操作。
- A 重连后说「把 lamport > 5 的给我」。
- 服务端 `findAfter(5)` 返回**空**——C 的那个 `lamport=4` 操作被永久跳过，A 从此少一个字符，而且没人会发现。

#### 排查过程

不是线上事故，是代码审查 + 测试设计时推演出来的。关键疑问：`lastLamport` 这个「单个全局数字」真的能表达"我缺哪些操作"吗？

推演发现：Lamport 时间戳只保证**因果序**（a 发生在 b 之前 ⇒ `lamport(a) < lamport(b)`），它不满足「每个站点各自看到哪了」。全局一个水位线无法表达「我见过 A 的 5 条，但完全没见过 C」这种状态——因为 C 的操作 lamport 可能比 5 小，却对 A 是全新的。

#### 根因

用单个 `lastLamport` 做增量同步的**水位线**，隐含假设是「lamport 单调递增且全局可比」。但多副本各自递增时，一个落后副本产生的小 lamport 操作，会被这个水位线当成"已经同步过"而过滤掉。

一句话：**Lamport 时间戳告诉你事件的先后，不告诉你每个副本的进度。**

#### 修复

引入 **Version Vector（版本向量）**——每个站点一个独立计数器：

- 客户端重连时不再带单个数字，而是带一个向量，如 `{A:5}`（没提到的站点视为 0，即 `{C:0}`）。
- 服务端 `findAfterVector` 按站点逐个比较：只要操作的 `lamport > 该站点在向量里的阈值`，就补发。C 的 `lamport=4 > 0`，被找回。
- 握手协议从 `?since=5` 改为 `?vector=A:5,C:4`（`DocIdHandshakeInterceptor` 解析）。
- 数据库加 `(doc_id, site_id, lamport)` 复合索引支撑按站点查询。
- 旧 `findAfter(docId, lastLamport)` 保留兼容，但不再是同步主路径。

#### 验证（面试可以报测试名）

`VectorSyncTest` 里 5 个测试：

1. `partitionedSiteOperationIsRecoveredByVectorButLostBySingleLamport`——**先断言旧逻辑 `findAfter(5)` 返回空（`assertTrue(legacyCatchUp.isEmpty())`），用测试本身证明 bug 真实存在**，再断言 `findAfterVector` 找回 C 的操作。这个"先证明 bug 再证明修复"的写法本身就是亮点。
2. `mixedSiteVectorReturnsOnlyUnseenOperationsInReplayOrder`——混合站点，只返回未见过的操作。
3. `sameSiteOperationsAboveTheThresholdAreReturned`——同站点阈值以上的正常返回。
4. `emptyVectorReturnsTheWholeHistory`——空向量返回全量。
5. `everyPerSiteThresholdVectorDeliversExactlyTheUnseenOperations`——**穷举属性测试**：4 个站点所有阈值组合（4×3×5×2=120 组），每组都断言「返回的恰好是 lamport 超过各站点阈值的操作，且合并后无残留」。这不是硬编码一个场景，是把规则本身验证了。

#### 面试追问与回答要点

**Q：Lamport 时间戳和版本向量区别？**
A：Lamport 是单个全局计数器，能给所有事件排一个全序，保证因果先后，但无法判断两个事件是否并发、也无法表达每个副本的进度。版本向量是每个副本一个计数器，能精确回答「我缺哪些操作」「这两个事件是否并发」。代价是向量大小随副本数线性增长。

**Q：为什么不用 Yjs / 现成 CRDT 库帮你做同步？**
A：Yjs 内部有类似机制，但用了它核心算法就成了调库，我这个项目目标就是把合并语义和同步协议讲清楚，所以自己实现。真实生产里用成熟库更稳，这点我诚实——我的实现是学习/验证性质。

**Q：版本向量的向量本身怎么持久化、怎么避免无限增长？**
A：当前向量是重连时客户端带上来的，服务端不长期存全量成员信息。成员退出后的向量条目清理、以及墓碑 GC，是后续工作，还没做（诚实说）。

**Q：你怎么确认这个 bug 在修复前真的存在？**
A：测试里先跑旧接口 `findAfter(5)`，断言它返回空——这就是在复现 bug。然后同一个测试里跑新接口，断言找回操作。所以我不是"以为修好了"，是"先证明坏的，再证明好的"。

#### 30 秒脱稿讲法

> "协作文档断线重连要补发缺失操作，我一开始用单个 Lamport 时间戳当水位线。测试时发现一个场景：A 断线时时钟到 5，落后副本 C 在这期间产生了一个 lamport=4 的操作，A 重连说'给我大于 5 的'，C 那条就永远丢了。根因是 Lamport 只保证因果序，不表达每个副本的进度。我改成版本向量，每个站点独立计数，按站点比较补发，并写了一个穷举 120 组阈值的属性测试验证。测试里先断言旧逻辑漏掉操作、再断言新逻辑找回，所以能证明 bug 真实存在且确实修好了。"

---

### S2. 指标埋点静默失效——Spring 多构造器注入陷阱

**这条体现的是工程严谨性：代码写了、单测绿了、但生产环境根本没生效。**

#### 现象

容器化部署跑起来后，`/actuator/prometheus` 返回 200，有 71 个 JVM/HTTP/HikariCP 标准指标，但**4 个自定义指标一个都没有**（`collabdoc_operations_total`、`_websocket_connections`、`_rooms_active`、`_merge_duration_seconds`）。

#### 排查过程（面试重点讲"怎么一步步定位"）

1. 先确认端点本身正常——HTTP 200，标准指标齐全 ⇒ 排除 actuator/prometheus 配置问题。
2. 确认 `application.yml` 的 `management.endpoints.web.exposure.include` 包含 `prometheus` ⇒ 排除端点没暴露。
3. 确认注入的 `MeterRegistry` 是 `PrometheusMeterRegistry`（不是 Simple/Noop）⇒ 排除选错 registry。
4. 确认 `CollabMetrics` bean 存在、`RoomManager` 注入成功 ⇒ 排除 bean 没创建。
5. 最后用反射看 bean 内部字段：**`registry` 字段是 null，`operations` 字段是 null** ⇒ 真相在这里。

#### 根因

`CollabMetrics` 有两个构造器：

```java
private CollabMetrics() { ... }              // 用于 NOOP 单例（注释掉 meter 注册）
public CollabMetrics(MeterRegistry r) { ... } // 生产用，注册 Counter/Timer
```

两个都**没标 `@Autowired`**。Spring 面对多个构造器且没有明确指定时，选了**无参的那个**（private 构造器 Spring 也能通过反射调用）→ 生产 bean 走进了 NOOP 分支，`registry` 为 null，所有 `recordOperation()` / `registerRoomGauges()` 全部静默 no-op，不报错、不抛异常。

为什么之前的单测没发现：`CollabMetricsTest` 直接 `new CollabMetrics(simpleMeterRegistry)`，测的是构造器逻辑，**绕过了 Spring 容器装配**——恰好绕过了出问题的那条路径。

#### 修复

- 给注入 `MeterRegistry` 的构造器加 `@Autowired`，明确告诉 Spring 用哪个。
- 新增 `PrometheusMetricsEndpointTest`：`@SpringBootTest` + `@AutoConfigureMockMvc`，真实访问 `/actuator/prometheus`，断言响应文本包含 `collabdoc_` 前缀的指标名。**这是防回归的关键**——以后谁再把构造器注解删了，这个测试会红。
- 重新 build 镜像、起容器，确认 6 行自定义指标真实出现在端点输出里（不是只信单测）。

#### 面试追问与回答要点

**Q：为什么单测全绿但线上没指标？**
A：因为单测直接 new 对象，测的是类本身的逻辑，没经过 Spring 的依赖注入。bug 恰恰在"Spring 选了哪个构造器"这一步，单测没覆盖到。教训是：**涉及框架装配的代码，必须有集成测试走真实容器**。

**Q：Spring 有多个构造器时到底怎么选？**
A：有且只有一个构造器时自动用；多个构造器时，必须有一个标 `@Autowired`（或通过 `@Configuration` 显式指定），否则 Spring 会尝试无参构造器，没有无参构造器才报错。我这里是"有无参构造器"，所以没报错，静默选了错的那个——这是最坑的地方。

**Q：怎么避免这类"静默失效"？**
A：给关键 bean 加启动自检或直接暴露 health/指标端点让外部可观测；集成测试断言"可观测性本身"（指标真的出现在端点），而不是只断言"代码调用了 register"。

#### 30 秒脱稿讲法

> "我给协作文档加了 Prometheus 自定义指标，单元测试全绿，但容器跑起来后端点里只有 JVM 标准指标，我的 4 个指标一个没有。排查先确认端点、配置、registry 类型、bean 存在都没问题，最后反射看 bean 内部字段才发现 registry 是 null。根因是 CollabMetrics 有两个构造器都没标 @Autowired，Spring 选了无参的那个走了 NOOP 分支，静默 no-op 不报错。之前的单测直接 new 对象绕过了 Spring 装配，所以没发现。修复是给注入构造器加 @Autowired，并加了一个真实访问 /actuator/prometheus 的集成测试防回归。教训是：涉及框架装配的代码必须有集成测试覆盖，可观测性本身也要被验证。"

---

## 第二部分：A 级——测试与工程质量

### A1. 属性测试生成器 `bound must be positive`

**现象**：`bash mvn17.sh test` 报 `IllegalArgumentException: bound must be positive`，`Tests run: 4, Errors: 1`。

**排查**：定位到 jqwik 属性测试生成器的 DELETE 分支——随机决定操作类型时，DELETE 要从已有字符 ID 里随机选一个目标：`knownIds.get(random.nextInt(knownIds.size()))`。当生成器决定第一步就 DELETE 时，`knownIds` 是空的，`random.nextInt(0)` 直接抛异常。

**根因**：测试数据生成器没有保证自身前提——DELETE 操作的前提是「至少有一个可删字符」，但生成器在空集合上也允许生成 DELETE。

**修复**：**从源头修正生成逻辑**——DELETE 只在 `knownIds` 非空时生成，否则强制转成 INSERT。不选择 `try/catch` 吞掉异常，因为那只是掩盖症状，生成器依然会产生非法用例。修完 jqwik 跑 200 组用例全绿。

**面试价值**：说明你理解属性测试测的是「随机生成的合法性」，生成器本身也要满足不变量；以及"修根因不压制症状"的判断。

---

### A2. `@SpringBootTest` 没激活 test profile 导致加载生产配置失败

**现象**：加上 `spring-boot-starter-data-jdbc` 后，`GatewayContextTest` 报 `Failed to load ApplicationContext`。

**排查**：看堆栈是数据源初始化失败——测试试图连生产 MySQL 配置，但本机没有 MySQL 服务。

**根因**：新增 `@SpringBootTest` 时忘了加 `@ActiveProfiles("test")`，于是加载了默认（`application.yml` 生产）配置，而不是 H2 的 test profile。

**修复**：给测试类加 `@ActiveProfiles("test")`，走 H2 内存库。

**面试价值**：Spring profile 隔离的基本功，能讲清"测试环境和生产配置必须隔离"。

---

### A3. 快照断言 `expected: <6> but was: <5>`

**现象**：`DocumentStoreTest` 的一个断言失败，期望快照数 6，实际 5。

**排查**：读实现和注释——实现是「每 `snapshot-interval` 条操作**覆盖一次**快照」（覆盖式，不是累积式），注释也是这么写的。是测试的期望按"累积生成 6 个"来写了，跟实现语义矛盾。

**根因**：**测试写错了，不是代码错了**。

**修复**：改测试断言为 5，与实现和注释的语义对齐。

**面试价值**：体现工程判断力——失败时先判断"是代码错还是测试错"，而不是本能地去改实现。这条 30 秒带过即可，别展开。

---

## 第三部分：测试脚本自身的 bug（诚实边界）

### B1. crdt.js 冒烟测试漏了删除双向广播

**现象**：JS 版 CRDT 的删除冒烟测试断言失败。

**根因**：**我在测试脚本里写错了**——删除操作只应用到一侧，没像插入那样双向广播。修正测试脚本为 `[A, B].forEach(doc => doc.applyRemote(delA))` 后通过。**这不是实现 bug。**

**怎么讲**：这条不要在面试里当技术深度讲。如果被问到"开发中有没有判断失误"，可以诚实说：「有，我自己的测试脚本漏了双向广播，一度以为是实现错了，排查后发现是测试写错了——这提醒我先验证测试本身的正确性」。这种诚实反而加分，但主动当亮点讲会显得分不清主次。

---

### B2. 集成冒烟里 `cursors[username]` 取到 undefined，被服务端正确当成心跳（WO-19）

**现象**：三用户集成冒烟在「owner 光标可见」断言失败；三个客户端的 awareness 列表都在，但所有用户的 `cursor` 都是 `null`，`lastActive` 却在变化。

**排查**：打印每个客户端的最后一帧 `AWARENESS`，发现 cursor 全 null 而 lastActive 在更新——说明 `AWARENESS_UPDATE` 确实到达了服务端，却被判定为 heartbeat。读 `DocWebSocketHandler.parseCursor`：`cursor` 字段缺失时返回 `null` 而不抛异常，`Presence.isHeartbeat(null, null)` 成立。

**根因**：脚本里 `cursors` 用字面量键 `{owner, editor, viewer}`，而循环里的 `username` 是实际用户名 `wo19_owner_<ts>`；`cursors[username]` 得到 `undefined`，`JSON.stringify` 又把值为 `undefined` 的键整个省略，服务端收不到 `cursor`。

**修复**：`cursors` 改用实际用户名作键（`cursors[owner] = {...}`）。

**验证**：修复后 28 项断言全过，`WO19 INTEGRATION SMOKE PASSED`。

**30 秒讲法**：断言失败先怀疑产品、再怀疑网络，最后怀疑自己的测试数据。这次是测试脚本把 `undefined` 序列化掉了，服务端「缺字段=心跳」的行为是对的——它反而帮我定位了脚本 bug。

## 第四部分：环境/工具链坑（不要讲成技术 bug）

下面这些是真实踩过的，但属于**环境限制和工具问题**，面试里讲出来面试官只会觉得"环境折腾"，不会觉得你有技术深度。**自己知道就行**，用途是：万一被问"遇到什么困难怎么解决"，可以挑 1-2 个体现"不卡住、找替代路径"的讲法，绝不展开。

| 坑 | 实际情况 | 处理方式 |
| --- | --- | --- |
| Maven wrapper 报 classworlds 错 | git-bash 下 `mvnw` shim 有问题 | 用绝对路径 JDK17 + Maven 写 `mvn17.sh` 绕开 |
| 本机无 JDK21 | 只有 JDK17 和 JDK25 | 选 JDK17 + Spring Boot 3.5.14，避开 JDK25 + Lombok 坑 |
| claude code 桥接超时 / denial / GBK 乱码 | AI 辅助开发时桥接层不稳定，多次 1800s 超时、工具调用被拦 | 先检查代码是否落盘，PM 亲自跑验收命令，不轻信报告 |
| git push 被桥接拦 | AI 桥接不允许推git | 自己用 terminal 推 |
| docker.io 直连不通 | 国内网络拉不到基础镜像 | 用 `docker.m.daocloud.io` 拉镜像再 `docker tag` 成本地名 |
| Dockerfile `# syntax=docker/dockerfile:1` 卡住 | 这行会联网拉 frontend 镜像，网络不通时构建挂起 | 删掉该指令，用内置构建器 |
| 8080 端口被残留进程占用 | 之前启动的 Java 进程没杀干净，`curl` 返回 200 是旧进程在响应 | 先 `netstat` 查占用、杀干净再起容器 |
| actuator 端点最初返回 404 | profile 未激活时配置没加载 | 同 A2，加 `@ActiveProfiles("test")` |

**关于"AI 辅助开发"被追问**：诚实说。这个项目是 AI 大力辅助下完成的，你扮演的是产品经理/验收者角色——拆工作单、定验收标准、亲自跑命令复验、抓出上面的 bug（S1、S2、A2、A3、B1 都是你在复验/审查阶段定位的）。这个分工本身可以讲成"我擅长定义问题、验证结果、抓边界情况"，别把 AI 写的代码说成自己一行行敲的——面试官一追问细节就穿帮，而你其实**能讲清每个 bug 的根因**，这比"我全自己写"更有说服力。

---

## 第五部分：面试现场——怎么讲一个 bug

### 2 分钟话术模板（套用到任何一条）

1. **场景（15 秒）**：系统在哪里、做什么功能。
2. **现象（20 秒）**：看到什么异常 / 测试数据怎么不对。
3. **你的判断（40 秒，最重要）**：你怀疑什么、怎么一步步排除、最后定位到哪。**面试官最想听这段。**
4. **根因（20 秒）**：一句话说清本质，不要堆术语。
5. **修复 + 验证（20 秒）**：怎么改的、用什么证明修好了。
6. **反思（5 秒）**：这条经验让你以后怎么做。

### 被追问的标准应答

**"这是你发现的还是 AI / 别人发现的？"**
> "是我在复验阶段发现的。我的做法是每个交付都自己跑验收命令、看真实输出，不只信报告。S1 是我在设计同步测试时推演出来的边界场景，S2 是容器起来后我去看端点输出发现的——单测当时是全绿的。"

**"类似的坑你还遇到过吗？"**
> 按级别挑：「有，比如 xxx（A1/A2 之一），本质都是"测试/工具层没覆盖到真实路径"，我的经验是涉及框架装配和网络的逻辑必须有集成测试走真实环境。」

**"这个问题在生产环境会造成什么后果？"**
> S1：「会导致协作者永久少一段内容且不会报错——这是最危险的那类 bug，静默数据丢失。所以要靠属性测试覆盖协议不变量，而不是靠几个固定用例。」（然后诚实补一句"我的项目是学习性质，没有真实用户数据"）

---

## 附：可核验的证据清单

面试官追问时，这些都能现场打开：

| 内容 | 位置 |
| --- | --- |
| S1 复现 + 修复测试（5 个，含穷举属性测试） | `src/test/java/com/collabdoc/persistence/VectorSyncTest.java` |
| S1 版本向量实现 | `src/main/java/com/collabdoc/crdt/VectorClock.java` |
| S1 按站点补发查询 | `OpLogRepository.findAfterVector` / `schema.sql` 复合索引 |
| S2 注入陷阱修复 | `src/main/java/com/collabdoc/metrics/CollabMetrics.java`（构造器上的 `@Autowired`） |
| S2 防回归集成测试 | `src/test/java/com/collabdoc/metrics/PrometheusMetricsEndpointTest.java` |
| A1 属性测试生成器 | `src/test/java/com/collabdoc/crdt/RgaConvergencePropertyTest.java` |
| A2/A3 测试修复 | `GatewayContextTest.java` / `DocumentStoreTest.java` |
| 全量测试基线 | `bash mvn17.sh test` → **Tests run: 140, Failures: 0, Errors: 0** |
| 部署可观测性实测 | `docker compose up -d` → `/actuator/health` UP + `/actuator/prometheus` 6 行自定义指标 |

---

## 第六部分：协作语义层与前端接入的真实 bug

### C1. 点评论输入框后光标锚点丢失，评论静默失败（WO-16）

**现象**：在编辑器中把光标放到某处，再点评论输入框输入内容并提交，评论没有创建，页面也没有任何报错。

**排查**：复现时发现焦点一进入 `#comment-input`，`#editor` 的 selection 就消失；`comments.js` 在 `selectionchange` 里实时调用 `getAnchor()`，此时返回 `null`，提交分支又直接 return，没有写 `#comment-message`。

**根因**：锚点没有缓存，且失败路径静默——UI 把「焦点离开编辑器」误判成「用户没有选位置」。

**修复**：缓存最后一次有效锚点 `lastAnchor`；提交时用 `getAnchor() || lastAnchor`；两者都为空才提示；任何非 2xx 都把错误写进消息区；切换文档/退出登录时清空缓存。

**验证**：真实浏览器按复现步骤可成功创建评论；`node scripts/check-frontend-ids.mjs` 仍为 31 个 id，`bash mvn17.sh test` 140/140。

**30 秒讲法**：点评论框会让编辑器失焦，锚点实时取值变成 null，提交就静默失败。我缓存最后一个有效锚点，并保证任何失败都有可见提示，而不是让用户以为点不动。

---

### C2. 删除锚定文字后评论列表不刷新（WO-16）

**现象**：评论锚定的字符被删除后，列表仍显示评论正常，只有整页刷新才出现「原文已删除」。

**排查**：后端 `orphaned` 是读取时根据 CharId 是否可见动态计算的，所以数据是对的；问题在前端没有在文档编辑后重新拉取列表。

**根因**：评论面板只在创建/手动刷新时请求，编辑器 `input` 与评论列表之间没有联动。

**修复**：给 `#editor` 的 `input` 加约 1000ms 防抖，重新拉取当前文档 `?resolved=all` 并保持当前筛选；如果焦点在评论面板的输入框里则跳过，避免打断用户输入。

**验证**：浏览器删除锚定字符后约 1 秒自动出现「原文已删除」；测试 140/140，31 个 id 校验通过。

**30 秒讲法**：`orphaned` 是服务端读时算的，前端只要在编辑后重新拉一次列表就行；我用 1 秒防抖避免打字时刷接口，并跳过评论面板正在输入的情况。

---

### C3. 版本面板首次加载卡在「无权进行此操作」（WO-18）

**现象**：OWNER 首次打开自己的文档，版本历史卡片显示无权/0 条，接口直接 fetch 却返回 200；F5 后恢复正常。

**排查**：首次加载时 `history.js` 早于 `editor.js` 的 role 预检拿到 token/role，请求被判 403；失败信息写入后，`applySession()` 的去重签名只含 `docId|loggedIn`，后续状态事件签名相同直接 return，永久不重试。

**根因**：去重签名忽略了权限上下文（role/token），把「暂时没角色」和「已经是 OWNER」当成同一状态；失败后也没有清掉签名。

**修复**：签名加入 `role` 与 token 有无；加载失败时清空签名以便重试；成功分支清掉遗留错误消息。

**验证**：真实浏览器首次加载直接显示版本列表；`node --check history.js` 通过，测试 140/140。

**30 秒讲法**：403 本身是首屏时机问题，真正让它「粘住」的是前端缓存键漏了 role，导致后来的正确状态被去重掉。把 role/token 纳入签名，并在失败后允许重试就解决了。

---

### D1. Node 冒烟脚本在 Git Bash 下偶发 `stdin is not a tty`（WO-17）

**现象**：`node scripts/wo17-presence-ui-smoke.mjs` 偶发直接退出，报 `stdin is not a tty`，同一脚本重跑有时又正常。

**排查**：脚本本身只做 HTTP/WS 请求，不读 stdin；对比直接运行与通过管道/子进程运行，发现后者没有 TTY。加 `< /dev/null` 后稳定。

**根因**：**环境/工具链问题，不是产品 bug**——Git Bash 下脚本进程继承了非 TTY 的 stdin，Node 启动或相关工具检查 TTY 时退出；与协作逻辑、服务端行为无关。

**修复**：验收命令统一写成 `node scripts/xxx.mjs < /dev/null`，脚本不依赖交互输入。

**验证**：同一命令连续运行稳定通过；服务端日志与业务断言均正常。

**30 秒讲法**：这条我明确归为工具问题，不算技术 bug：脚本不读 stdin，是 Git Bash 的 TTY 环境导致偶发退出，加 `< /dev/null` 即可稳定复现。面试里只作为「遇到环境问题怎么绕开」带过。
