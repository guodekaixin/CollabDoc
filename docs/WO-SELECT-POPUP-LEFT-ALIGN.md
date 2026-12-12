# 工作单：自绘下拉弹层改为左对齐

只改 `ui-select.js`。不改其它文件，不做 git commit。

## 根因

`ui-select.js` 的 `position()` 目前把弹层按**右边缘**对齐触发按钮：
```js
var left = Math.min(Math.max(8, r.right - w), Math.max(8, window.innerWidth - w - 8));
```
实测：用户名输入框 left=72，角色触发按钮 left=72/right=148，但弹层 left=52/right=148 —— 弹层比按钮和上方输入框向左多伸出 20px，甚至越过面板左边界 56。

## 修改

把那一行替换为按**左边缘**对齐（并保留视口边界钳制）：
```js
var left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - w - 8));
```
其余代码一律不动：`position()` 的 width/top/visibility 逻辑、`open()`/`close()`/`choose()`、MutationObserver、CSS 都不要改。评论筛选 `#comments-filter` 有自己的独立控制器，不要动它。

## 验收（贴真实输出）
- `node --check src/main/resources/static/ui-select.js` → 无输出
- `git diff --check` → 无输出（忽略 autocrlf 警告）
- `git --no-pager diff --stat` → 只列出 ui-select.js
