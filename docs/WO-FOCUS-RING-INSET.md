# 工作单：修复聚焦蓝框左右被裁切

只改 `style.css`。不改其它文件，不做 git commit。

## 根因（已实测确认）

`.panel-body > .panel-body-inner { overflow: hidden; }` 是为了 `0fr -> 1fr` 折叠动画。面板里的输入框宽度撑满这个容器：`#grant-username` 的 rect 是 `[72,420]`，`.panel-body-inner` 的 rect 也是 `[72,420]`。聚焦时全局规则 `outline: 2px solid accent; outline-offset: 2px` 向外扩 4px，左右被 `overflow:hidden` 裁掉，只剩上下两条蓝线——这就是用户说的"左右两边显示异常，每一个都这样"。注释输入库同理。

## 改法：把外扩焦点框改成内收焦点框

不改折叠动画、不动 `overflow:hidden`、不动 HTML/JS。

1) 第 477-482 行的全局规则，`outline-offset: 2px` 改为 `outline-offset: -2px`：
```css
/* One visible focus ring for every control. Inset so it is not clipped by
   .panel-body-inner { overflow: hidden } during the collapse animation. */
:where(button, input, select, textarea, [tabindex]):focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
  box-shadow: none;
}
```

2) 第 1781-1787 行，我们上一轮加的 `.comment-input:focus-visible, .comment-reply-input:focus-visible` 规则整体替换为：
```css
/* 边框也变蓝，和全局内收 outline 连成一圈；不使用外扩 box-shadow（会被裁切） */
.comment-input:focus-visible,
.comment-reply-input:focus-visible {
  border-color: var(--accent);
  box-shadow: none;
}
```

3) 以下三处单独的 `:focus-visible` 规则里的 `outline-offset: 2px` 也改为 `-2px`（否则它们会覆盖全局规则，仍被裁切）：
- `.recent-doc:focus-visible`（约 1016-1019 行）
- `.anchor-pin:focus-visible`（约 2059-2062 行）
- `.history-diff-back:focus-visible`（约 2881-2884 行）

不要改这几处已经是负值的规则：`#sidebar-resizer:focus-visible` 的 `-1px`、`.comments-filter-option:focus-visible` 的 `-2px`、`.theme-option:focus-visible` 的 `-2px`。
也不要改 `.editor[contenteditable="true"]:focus`（它本来就用内阴影）。

## 验收（贴真实输出）
- `git diff --check` → 无输出（忽略 autocrlf 警告）
- `git --no-pager diff --stat` → 只列出 style.css
