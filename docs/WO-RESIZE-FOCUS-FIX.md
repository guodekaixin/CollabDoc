# 工作单：修复侧栏拖拽宽度跳变 + 评论输入框选中框双线

只改 `layout.js` 和 `style.css`。不改其它文件，不做 git commit。

## 根因

1) 侧栏宽度：`moveDrag()` 用 `event.clientX - shell.getBoundingClientRect().left` 算宽度，`shell = resizer.parentElement` 是 `.app-shell`（left=0），但侧栏前面还有 56px 的 rail 和 5px 的 resizer，所以首次移动会跳变约 59px；向左拖也存在一段"死区"。实测：初始 380px，按下后右移 1px 变成 439px，随后才 1:1 跟随。

2) 输入框聚焦框：`.comment-input` 有 `border: 1px solid var(--border-strong)`，全局 `:where(...):focus-visible` 又给 `outline: 2px solid var(--accent); outline-offset: 2px`，出现两条分离的蓝线（右上角尤其明显）。编辑区已有"用内阴影代替第二圈 outline"的先例。

## 1) layout.js

在侧栏宽度这一段（约 137-246 行）做以下修改：

a) 变量区（约 137-141 行）改为：
```js
  var dragging = false;
  var lastWidth = 0;
  var activePointerId = null;
  var activeResizer = null;
  var startX = 0;
  var startWidth = 0;
```
（去掉原来的 `shell` 变量。）

b) 在 `savedWidth()` 之前新增一个读取当前宽度的函数：
```js
  function currentWidth() {
    if (lastWidth) return lastWidth;
    var declared = parseFloat(
      window.getComputedStyle(docEl).getPropertyValue('--sidebar-width'));
    return isFinite(declared) ? declared : DEFAULT_WIDTH;
  }
```

c) `startDrag(event)` 里，把
```js
    shell = resizer.parentElement;
```
这一行删掉，并在 `dragging = true;` 之后加入：
```js
    startX = typeof event.clientX === 'number' ? event.clientX : 0;
    startWidth = currentWidth();
```

d) `moveDrag(event)` 整个函数体改为：
```js
  function moveDrag(event) {
    if (!dragging) return;
    if (typeof event.clientX !== 'number') return;
    lastWidth = clampWidth(startWidth + (event.clientX - startX));
    applyWidth(lastWidth);
  }
```

其余逻辑（`clampWidth`、`applyWidth`、`endDrag`、`resetWidth`、`onViewportResize`、`initResizer` 的监听注册）都不要动。pointer 和 mouse 两套监听保留，增量算法是幂等的。

## 2) style.css

在 `.comment-input` 规则块后面（约 1779 行之后）加入：
```css
/* 聚焦时只保留一圈紧贴边框的蓝色选中框，避免 border + outline-offset 产生双线 */
.comment-input:focus-visible,
.comment-reply-input:focus-visible {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}
```
说明：`:where(...):focus-visible` 的特异性为 0，这条带类名的规则能覆盖它；`box-shadow` 紧贴 border，不会像 `outline-offset:2px` 那样分出第二条线。

## 验收（贴真实输出）
- `node --check src/main/resources/static/layout.js` → 无输出
- `git diff --check` → 无输出（忽略 autocrlf 警告）
- `git --no-pager diff --stat` → 列出 2 个文件
