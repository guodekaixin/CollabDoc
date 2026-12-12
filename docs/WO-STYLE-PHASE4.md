目标：样式层阶段 4 文档收尾。把已完成的协作样式层写进 README、能力矩阵与导入导出衔接说明，不改生产代码。

范围：可改 README.md、docs/07-在线文档协作功能调研与缺口分析.md、docs/12-导入导出功能路线图.md。不改任何静态 JS/CSS/HTML、Java、pom.xml、schema.sql。

要求：
1. README.md：在“已实现功能”列表后新增一个独立小节“协作样式层”，写明：
   - 行内样式：粗体、斜体、下划线、字号 8-72、颜色 #RRGGBB。
   - 段落样式：对齐 left/center/right/justify、首行缩进 0-4 em、段前/段后 0/4/8/12/16/24 px、行距 1-3。
   - 数据模型：样式不进 op_log / SYNC；char_style 表按 CharId 锚定；LWW 比较 (lamport, siteId)。
   - 协议：REST GET/POST /api/docs/{docId}/styles；WS STYLE_SET（单条）与 STYLE_BATCH（最多 500 条）。
   - 渲染：段落块 + 行内 span；editorPlainText() 统一提取文本；VIEWER 只读可看样式；原生撤销被禁用并提示用版本历史恢复。
   - 已知限制：样式随字符锚点，字符删除后样式行保留为孤儿；空首段没有锚点；导入导出仍搁置，DOCX 样式保真尚未实现。
   不要重写 README 现有条目，只追加这一节。
2. docs/07-在线文档协作功能调研与缺口分析.md：保留 2026-12-09 的历史调研与差距矩阵，不删除原文；在“## 四、结论”之后、“## Sources”之前新增“五、2026-12-12 现状更新：协作样式层完成后”，用一张更新矩阵写明评论、在线状态、版本历史恢复、基础 ACL、协作样式层已实现；块编辑/数据库/知识库、AI、细粒度下载/分享权限仍未做；并说明样式层是自研 RGA CRDT 上的独立标注层，没有改 CRDT 核心。
3. docs/12-导入导出功能路线图.md：保留四阶段“已搁置”状态；在“## 现状（已核对）”后新增“与协作样式层的衔接”小节，写明：样式层已完成后恢复导入导出时，DOCX 导出可以携带行内与段落样式；DOCX/PDF 导入必须把读取到的样式映射回 char_style 的 CharId 锚点与 paragraph.* 属性，否则样式会丢失；PDF 仍走浏览器打印，不做服务端 PDF。不要把路线图状态改成进行中。
4. 不要新增代码，不要改脚本。验收时运行：
   - node scripts/check-frontend-ids.mjs < /dev/null
   - bash mvn17.sh test
   - git diff --check
提交前：不要 git commit/push，先报告验证输出。
