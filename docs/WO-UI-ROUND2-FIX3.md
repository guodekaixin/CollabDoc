# 工作单：标题栏点击防选字（顶层透明蒙版）

只改 `src/main/resources/static/style.css`。不得改其他文件，不做 git commit。

## 背景
各面板的 `.panel-head` 是整片可点来展开/收起。现在快速连点会把标题文字（如“文档”“评论”“切换或新建”）选中，观感差。要求：标题文字只作视觉底层、不可被选中；点击由一个顶层透明蒙版接收；真实控件（评论的筛选下拉 `select#comments-filter`、折叠按钮 `.panel-toggle`）仍要能正常点。

## 实现（在 style.css 里）

1. 给现有 `.panel-head` 规则块（约 754-766 行）追加两行：
   - `position: relative;`
   - `-webkit-user-select: none;` 和 `user-select: none;`

2. 在其后新增透明点击蒙版与控件抬升规则：
   ```css
   /* R2-fix3: text is the visual bottom layer; a transparent top mask takes the
      clicks so rapid double-clicks never select the title text. */
   .panel-head::after {
     content: "";
     position: absolute;
     inset: 0;
     z-index: 0;
     border-radius: inherit;
   }
   /* Real controls must sit above the mask so they stay clickable. */
   .panel-head .panel-toggle,
   .panel-head select,
   .panel-head input,
   .panel-head button,
   .panel-head a {
     position: relative;
     z-index: 1;
   }
   ```
   说明：`::after` 用 `position:absolute` 后不参与 flex 布局；`inset:0` 覆盖整个标题区，作为顶层点击层（透明，文字仍可见）；真实控件 `z-index:1` 抬到蒙版之上；文字元素不设定位，位于蒙版之下，且 `user-select:none` 兜底，连点也不会选词。

3. 不要动 `.panel-toggle` 自己的规则、`.panel-toggle::after`、`#presence-toggle` 的箭头规则、`.panel.collapsed` 隐藏规则。

## 验收（贴真实输出）
- `node --check src/main/resources/static/layout.js`（无改动也应通过）→ 无输出。
- `git diff --check` → 无输出（忽略 autocrlf 警告）。
- `git --no-pager diff --stat` → 应只显示 style.css。
