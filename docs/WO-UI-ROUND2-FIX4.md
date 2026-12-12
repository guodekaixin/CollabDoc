# 工作单：面板过渡动画 + 在线列表含自己 + 在线展开动效

范围：`src/main/resources/static/` 下的 `index.html`、`style.css`、`layout.js`、`presence.js`。不改 Java/测试/其他文件。不做 git commit。保持此前已完成的：裸箭头折叠、标题栏透明蒙版防选字、在线箭头 v/>、rail 头像 5+省略号。

---

## A. 面板展开/收起平滑过渡（当前是瞬间 display:none）

### index.html
对四个侧栏面板 `#doc-panel`、`#comments-panel`、`#history-panel`、`#members-panel`：把它们 `.panel-head` 之后、`</section>` 之前的**所有兄弟节点**包进：
```html
<div class="panel-body"><div class="panel-body-inner"> ...原内容不动... </div></div>
```
不要包裹 `.panel-head` 本身，不要改任何 id、class、顺序。

### style.css
把现有这条**删掉/替换**：
```css
.panel.collapsed > :not(.panel-head) { display: none !important; }
```
替换为：
```css
/* R3: animate body height with the 0fr->1fr grid trick (smooth collapse). */
.panel-body {
  display: grid;
  grid-template-rows: 1fr;
  transition: grid-template-rows 0.3s var(--ease), opacity 0.24s var(--ease);
  opacity: 1;
}
.panel-body > .panel-body-inner {
  overflow: hidden;
  min-height: 0;
}
.panel.collapsed > .panel-body {
  grid-template-rows: 0fr;
  opacity: 0;
}
/* Safety for any panel body that is not wrapped. */
.panel.collapsed > :not(.panel-head):not(.panel-body) { display: none !important; }
```
并给 `.panel-head` 现有 `transition` 追加 `margin-bottom 0.3s var(--ease)`（避免收起到 `margin-bottom:0` 时跳动）。保留 `.panel.collapsed .panel-head { margin-bottom: 0; }`。

---

## B. 在线列表包含自己

### presence.js
新增（放在 renderRailAvatars 之前）：
```js
/* Self first, then the server's other users, de-duplicated by username. */
function presenceDisplayList() {
  var list = [];
  var seen = {};
  if (currentUsername) {
    list.push({ username: currentUsername });
    seen[currentUsername] = true;
  }
  users.forEach(function (u) {
    if (u && typeof u.username === 'string' && !seen[u.username]) {
      list.push(u);
      seen[u.username] = true;
    }
  });
  return list;
}
```
- `renderRailAvatars()`：把 `var names = users.filter(...)` 改成 `var names = presenceDisplayList();`（后面逻辑不变，仍最多 5 + 省略号）。
- `renderPresence()`：把 `presenceCount.textContent = String(users.length)` 改为用 `presenceDisplayList().length`；把 `others = ... / if(!users.length || !others.length){ emptyPresenceRow(); return; }` 这段替换为：取 `var list = presenceDisplayList();`，`if (!list.length) { emptyPresenceRow(); return; }`，然后 `list.forEach(...)` 渲染（复用现有 item 构建逻辑，`user.username === currentUsername` 时显示“（你）”）。即：登录后即使只有自己，也把自己作为一行列出，不再显示“只有你一个人在线”。
- 不要改 rail-badge 同步逻辑（layout.js 会镜像 `.presence-count`，自动跟着变）。

---

## C. 在线展开动效（导航栏头像向上收起 + 展开列表向下逐条出现）

### layout.js — `initPresencePopover()`
- 在函数开头取 `var railPresence = document.getElementById('rail-presence');`
- `openPopover()`：
  ```js
  popover.hidden = false;
  if (railPresence) railPresence.classList.add('is-presence-open');
  popover.classList.remove('is-open');
  void popover.offsetWidth;          // 强制重排以重放动画
  popover.classList.add('is-open');
  positionPopover();
  toggle.setAttribute('aria-expanded', 'true');
  ...原有 focus 逻辑...
  ```
- `closePopover(returnFocus)`：在 `popover.hidden = true;` 之前加
  ```js
  popover.classList.remove('is-open');
  if (railPresence) railPresence.classList.remove('is-presence-open');
  ```
  然后保持原 `popover.hidden = true; toggle.setAttribute('aria-expanded','false'); ...`。

### style.css
在在线相关样式区追加：
```css
/* R3: opening the presence list retracts the rail avatar stack upward. */
.rail-presence-avatars {
  max-height: 240px;
  overflow: hidden;
  transition: max-height 0.3s var(--ease), opacity 0.25s var(--ease),
    transform 0.3s var(--ease);
}
.rail-presence.is-presence-open .rail-presence-avatars {
  max-height: 0;
  opacity: 0;
  transform: translateY(-10px);
}

/* R3: the detail panel and its rows expand downward when opened. */
.presence-popover.is-open {
  transform-origin: top left;
  animation: presence-panel-in 0.26s var(--ease) both;
}
@keyframes presence-panel-in {
  from { opacity: 0; transform: translateY(-8px) scaleY(0.96); }
  to   { opacity: 1; transform: translateY(0) scaleY(1); }
}
.presence-popover.is-open .presence-list .presence-item {
  animation: presence-item-in 0.3s var(--ease) both;
}
@keyframes presence-item-in {
  from { opacity: 0; transform: translateY(-6px); }
  to   { opacity: 1; transform: translateY(0); }
}
.presence-popover.is-open .presence-list .presence-item:nth-child(1) { animation-delay: 0.02s; }
.presence-popover.is-open .presence-list .presence-item:nth-child(2) { animation-delay: 0.06s; }
.presence-popover.is-open .presence-list .presence-item:nth-child(3) { animation-delay: 0.10s; }
.presence-popover.is-open .presence-list .presence-item:nth-child(4) { animation-delay: 0.14s; }
.presence-popover.is-open .presence-list .presence-item:nth-child(5) { animation-delay: 0.18s; }
.presence-popover.is-open .presence-list .presence-item:nth-child(6) { animation-delay: 0.22s; }
.presence-popover.is-open .presence-list .presence-item:nth-child(7) { animation-delay: 0.26s; }
.presence-popover.is-open .presence-list .presence-item:nth-child(8) { animation-delay: 0.30s; }
```
（`@media (prefers-reduced-motion: reduce)` 已有全局把动画时长压到 0.01ms，无需另处理。）

---

## 验收（贴真实输出）
- `node scripts/check-frontend-ids.mjs < /dev/null` → OK 34 ids
- `node --check src/main/resources/static/layout.js` → 无输出
- `node --check src/main/resources/static/presence.js` → 无输出
- `git diff --check` → 无输出（忽略 autocrlf 警告）
- `git --no-pager diff --stat` → 列出改动的 4 个文件
