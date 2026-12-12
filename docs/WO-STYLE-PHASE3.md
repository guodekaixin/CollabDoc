目标：样式层阶段 3。把编辑区从单文本节点升级为段落块加行内 span，并加入段落属性工具栏；文本 diff、光标、评论锚点、远端光标不能回归。

范围：可改 src/main/resources/static/index.html、style.css、editor.js、presence.js、comments.js、scripts/check-frontend-ids.mjs。不改 crdt.js、layout.js、ui-select.js、history.js、任何 Java 文件、pom.xml、schema.sql。后端已支持 paragraph.* 校验，不需要改 Java。

要求：
1. editor.js 新增 editorPlainText()：遍历 #editor 顶层节点；遇到 data-paragraph="1" 的块追加其 textContent，相邻块之间插入一个 '\n'；其他节点追加 textContent。新增桥方法 getPlainText() 返回 editorPlainText()，getCrdtContent() 返回 crdt.content()，getTextPosition(offset) 返回 textPositionAt(offset) 的结果。
2. renderStyledContent(text) 按 '\n' 切段，每段一个 div[data-paragraph="1"][class="para-block"]，段内沿用现有 data-style-run span、cssTextFor、inlineStyleOf。不要为 '\n' 生成文本节点。visibleIds 与含 '\n' 的 text 仍一一对应，渲染按全局文本下标取 id。visibleIds 与 text 长度不一致时也要渲染段落块，只是不套行内 span。
3. 段落锚点：paragraphAnchorForOffset(offset) 返回该段第一个可见字符 CharId；空段用前一个换行字符，首段为空且无换行时返回 null。paragraphStyleOf(anchor) 读取 paragraph.align、paragraph.indent、paragraph.spaceBefore、paragraph.spaceAfter、paragraph.lineHeight。cssTextForParagraph 只输出白名单值：text-align、text-indent:Xem、margin-top:Xpx、margin-bottom:Xpx、line-height:X，写入每个段落块的 style。
4. 所有表示全文文本的位置改用 editorPlainText()：caretTextOffset、captureSelectionOffsets、normalizeEditorDom、handleInput、anchorRectOf、restoreCaretAt 的 clamp。textPositionAt(offset) 必须处理隐式换行边界：边界位置落在前一段末尾。diffToOperations 继续接收纯文本 oldText/newText，不改算法。
5. index.html 样式工具栏增加 5 个 select：paragraph-align（默认/left/center/right/justify）、paragraph-indent（默认/0/1/2/3/4，单位 em）、paragraph-space-before 和 paragraph-space-after（默认/0/4/8/12/16/24，单位 px）、paragraph-line-height（默认/1/1.25/1.5/1.75/2）。ui-select.js 会自动包裹它们，不要自建弹层。editor.js 增加 selectionForParagraph()（允许折叠光标）、updateParagraphToolbarState()、applyParagraphAttribute(attr,value)，复用 styleOpsForIds、commitStyleOps、makeStyleOp、sendStyleOps、STYLE_BATCH。把这 5 个 select 加入 syncStyleToolbarPermission() 的禁用列表。
6. presence.js 的 caretCoordinates 用 CollabDocBridge.getPlainText() 取长度；textPositionAt 优先调用 CollabDocBridge.getTextPosition(offset)，没有桥时再按段落块遍历。comments.js 的 anchorSnapshot() 用 CollabDocBridge.getPlainText() 代替 editorEl.textContent，评论锚点保持正确。
7. 编辑区拦截 Ctrl/Cmd+Z 与 beforeinput=historyUndo：阻止原生撤销并提示“暂不支持撤销，请用版本历史恢复”。不要引入 undo 栈。
8. scripts/check-frontend-ids.mjs 增加以上 5 个 id。style.css 增加 .para-block 与段落控件的紧凑样式，避免 1280px 与 390px 溢出；保留现有 editor/toolbar/locked 样式，不删旧规则。

验收（必须自己跑并贴真实输出）：
- node --check src/main/resources/static/editor.js
- node --check src/main/resources/static/presence.js
- node --check src/main/resources/static/comments.js
- node scripts/check-frontend-ids.mjs < /dev/null
- bash mvn17.sh test
- git diff --check

提交前：不要 git commit/push，先报告验证输出。
