# 工作单：去标题栏灰底 + 重绘评论筛选下拉

只改 `src/main/resources/static/style.css`。不改其他文件。不做 git commit。

## 1) 去掉标题栏点击/悬停的灰色背景

删除这条规则（约 830-832 行，整条删掉）：
```css
.panel-head:hover {
  background: var(--surface-hover);
}
```
`.panel-head` 基样式本身没有背景，删掉后整片标题点击时不再出现灰底。保留 `.panel-head` 的 `cursor:pointer`、`transition`、以及透明蒙版等其它规则不动。

## 2) 重绘评论筛选下拉 `.comments-filter`

把现有 `.comments-filter` 与 `.comments-filter:hover` 两条规则（约 1435-1450 行）整体替换为：
```css
.comments-filter {
  -webkit-appearance: none;
  appearance: none;
  padding: 5px 24px 5px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background-color: var(--surface);
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23888888' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 8px center;
  background-size: 12px;
  color: var(--text-soft);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  color-scheme: light dark;
  cursor: pointer;
  transition: border-color var(--dur-base) var(--ease),
    background-color var(--dur-base) var(--ease),
    box-shadow var(--dur-base) var(--ease);
}
.comments-filter:hover {
  border-color: var(--border-strong);
  background-color: var(--surface-hover);
}
.comments-filter:focus-visible {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
  outline: none;
}
```
说明：`appearance:none` 去掉系统原生箭头，用内联 SVG 画一个下箭头贴在右侧；hover 变边框+浅底；focus 用柔光描边。移动端/深色下 `color-scheme` 让原生选项列表跟随主题。

不要动其他 select（如 `.grant-field select`）的规则。

## 验收（贴真实输出）
- `git --no-pager diff --stat` → 仅 style.css
- `git diff --check` → 无输出（忽略 autocrlf 警告）
