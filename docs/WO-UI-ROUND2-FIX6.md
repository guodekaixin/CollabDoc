# 工作单：把评论筛选改成自绘下拉（含弹层列表）

原生 `<select>` 的弹出列表由系统渲染、CSS 改不了，所以换成"按钮 + 自定义 listbox"。同时保留一个隐藏的原生 `#comments-filter` 作为数据源，保证 `comments.js` 的 `filterSelect.value` 和 `change` 事件照旧工作。

改 3 个文件：`index.html`、`style.css`、`comments.js`。不改其它文件，不做 git commit。

## 1) index.html

把现在的这块（约 322-326 行，评论面板 `.panel-head` 里的 select）：
```html
<select id="comments-filter" class="comments-filter" aria-label="评论筛选">
  <option value="open">未解决</option>
  <option value="all" selected>全部</option>
  <option value="resolved">已解决</option>
</select>
```
替换为：
```html
<div id="comments-filter-wrap" class="comments-filter">
  <select id="comments-filter" class="comments-filter-native" tabindex="-1" aria-hidden="true">
    <option value="open">未解决</option>
    <option value="all" selected>全部</option>
    <option value="resolved">已解决</option>
  </select>
  <button type="button" id="comments-filter-button" class="comments-filter-trigger"
          aria-haspopup="listbox" aria-expanded="false" aria-label="评论筛选">
    <span id="comments-filter-label" class="comments-filter-label">全部</span>
    <svg class="comments-filter-caret" aria-hidden="true" focusable="false"><use href="#i-chevron-down"></use></svg>
  </button>
  <ul id="comments-filter-menu" class="comments-filter-menu" role="listbox" hidden>
    <li class="comments-filter-option" role="option" data-value="open" aria-selected="false">未解决</li>
    <li class="comments-filter-option" role="option" data-value="all" aria-selected="true">全部</li>
    <li class="comments-filter-option" role="option" data-value="resolved" aria-selected="false">已解决</li>
  </ul>
</div>
```
注意：`id="comments-filter"` 仍在这个隐藏 select 上（comments.js 依赖它）。

## 2) style.css

把现有 `.comments-filter`、`.comments-filter:hover`、`.comments-filter:focus-visible` 三条（约 1435-1462 行）整体替换为：
```css
/* 自绘评论筛选下拉：wrapper / 隐藏原生 select / 触发按钮 / 弹出列表 */
.comments-filter {
  position: relative;
  display: inline-flex;
}
.comments-filter-native {
  display: none;
}
.comments-filter-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-soft);
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  cursor: pointer;
  transition: border-color var(--dur-base) var(--ease),
    background-color var(--dur-base) var(--ease),
    box-shadow var(--dur-base) var(--ease);
}
.comments-filter-trigger:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
}
.comments-filter-trigger[aria-expanded="true"] {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.comments-filter-caret {
  width: 12px;
  height: 12px;
  flex: none;
  transition: transform 0.2s var(--ease);
}
.comments-filter-trigger[aria-expanded="true"] .comments-filter-caret {
  transform: rotate(180deg);
}
.comments-filter-menu {
  position: absolute;
  z-index: 40;
  top: calc(100% + 6px);
  right: 0;
  min-width: 100%;
  margin: 0;
  padding: 4px;
  list-style: none;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  box-shadow: var(--shadow-md);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.comments-filter-menu[hidden] {
  display: none;
}
.comments-filter-option {
  padding: 6px 10px;
  border-radius: var(--radius-xs);
  color: var(--text-soft);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.comments-filter-option:hover {
  background: var(--surface-hover);
  color: var(--text);
}
.comments-filter-option[aria-selected="true"] {
  background: var(--accent-soft);
  color: var(--accent-strong, var(--accent));
  font-weight: 600;
}
.comments-filter-option:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
```
要点：列表 `z-index:40`（必须高于 `.panel-head::after` 那层点击蒙版的 z-index:0）；wrapper `position:relative` 作为列表定位参照；隐藏 select 用 `display:none` 但仍可读写 `.value`。

## 3) comments.js

在 wiring 这一行之后（约 1139 行 `filterSelect.addEventListener('change', renderComments);` 下面）加入自绘下拉控制器（它在该 IIFE 作用域内，能访问 `filterSelect`）：
```js
  /* Custom dropdown UI for the comment filter. Drives the hidden #comments-filter
     select so filterMode()/renderComments keep working unchanged. */
  (function initCommentsFilterDropdown() {
    var wrap = document.getElementById('comments-filter-wrap');
    var trigger = document.getElementById('comments-filter-button');
    var menu = document.getElementById('comments-filter-menu');
    var label = document.getElementById('comments-filter-label');
    if (!filterSelect || !wrap || !trigger || !menu || !label) return;

    function optionNodes() {
      return Array.prototype.slice.call(menu.querySelectorAll('.comments-filter-option'));
    }
    function currentValue() {
      var v = filterSelect.value;
      return v === 'open' || v === 'resolved' ? v : 'all';
    }
    function sync() {
      var v = currentValue();
      optionNodes().forEach(function (opt) {
        var on = opt.getAttribute('data-value') === v;
        opt.setAttribute('aria-selected', on ? 'true' : 'false');
        if (on) label.textContent = opt.textContent.trim();
      });
    }
    function onDocClick(e) {
      if (!wrap.contains(e.target)) close();
    }
    function onKey(e) {
      if (e.key === 'Escape') { close(); trigger.focus(); }
    }
    function open() {
      menu.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      document.addEventListener('click', onDocClick, true);
      document.addEventListener('keydown', onKey, true);
    }
    function close() {
      menu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      document.removeEventListener('click', onDocClick, true);
      document.removeEventListener('keydown', onKey, true);
    }
    function choose(value) {
      if (filterSelect.value !== value) {
        filterSelect.value = value;
        filterSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
      sync();
      close();
      trigger.focus();
    }

    trigger.addEventListener('click', function (e) {
      e.stopPropagation();
      if (menu.hidden) open(); else close();
    });
    optionNodes().forEach(function (opt) {
      opt.tabIndex = 0;
      opt.addEventListener('click', function (e) {
        e.stopPropagation();
        choose(opt.getAttribute('data-value'));
      });
      opt.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          choose(opt.getAttribute('data-value'));
        }
      });
    });
    sync();
  })();
```
说明：选项/按钮点击都 `stopPropagation`，避免冒泡到 `.panel-head` 触发面板折叠；选中后对隐藏 select 赋值并派发 `change`，`renderComments` 照常过滤。

## 验收（贴真实输出）
- `node --check src/main/resources/static/comments.js` → 无输出
- `node scripts/check-frontend-ids.mjs < /dev/null` → OK 34 ids
- `git diff --check` → 无输出（忽略 autocrlf 警告）
- `git --no-pager diff --stat` → 列出 3 个文件
