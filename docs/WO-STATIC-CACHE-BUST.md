# 工作单：给静态资源加版本号，避免浏览器缓存旧 JS

只改 `index.html`。不改其它文件，不做 git commit。

## 背景

用户反复看到旧版弹层定位，但服务器返回的 `ui-select.js` 已经是新版（左对齐）。页面没有 Service Worker，属于普通 HTTP 缓存。给所有本地静态资源 URL 加统一版本号，让浏览器强制取新文件。

## 修改

在 `src/main/resources/static/index.html` 里，把所有**本地**静态资源的引用加上 `?v=8`：

```html
  <link rel="stylesheet" href="style.css?v=8">
```
以及底部 7 个 script：
```html
  <script src="crdt.js?v=8"></script>
  <script src="editor.js?v=8"></script>
  <script src="comments.js?v=8"></script>
  <script src="presence.js?v=8"></script>
  <script src="history.js?v=8"></script>
  <script src="ui-select.js?v=8"></script>
  <script src="layout.js?v=8"></script>
```
注意：只加本地相对路径的资源，不要动任何 CDN 或外链；不要改其它 HTML 内容。

## 验收（贴真实输出）
- `git diff --check` → 无输出（忽略 autocrlf 警告）
- `git --no-pager diff --stat` → 只列出 index.html
