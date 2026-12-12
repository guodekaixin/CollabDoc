# 工作单：把系统里其余原生 select 全部换成自绘下拉

沿用评论筛选那套视觉（触发按钮 + 圆角卡片弹层 + 选中项浅蓝高亮）。做成一个通用组件，自动接管所有尚未自定义的原生 `<select>`。

涉及三个文件：新建 `ui-select.js`，改 `index.html`（只加一个 script 标签），改 `style.css`（加一段样式）。不要改 `comments.js`、`layout.js`、`history.js`、`editor.js`；不要 git commit。

## 现状

- `#comments-filter` 已经是自绘（隐藏原生 select + wrapper），不要动。
- `#grant-role`（成员与授权 → 角色，可编辑/只读）：原生 select，需要接管。
- `#history-to`（版本对比 → 对比目标版本）：原生 select，`history.js` 会清空并重建 `<option>`，需要 MutationObserver 同步。
- 这两个 select 的 `.value` 仍被 `editor.js` / `history.js` 读取，所以原生 select 必须保留在 DOM 中（隐藏即可），自绘层只负责写回 `.value` 并派发 `change`。

## 关键约束

面板内容容器 `.panel-body-inner { overflow: hidden }` 会裁切弹层，所以新组件的菜单必须 **append 到 document.body，用 position:fixed 定位**，不能放在 select 的父容器里。评论筛选的菜单在 `.panel-head` 里，不受影响，保持原样。

## 1) 新建 ui-select.js

写入下面完整内容（UTF-8）：

```js
/* Generic custom dropdown for native selects. Keeps the original <select> in
   the DOM (hidden) so existing code can still read .value and listen to change.
   The popup is appended to <body> and fixed-positioned: panel bodies use
   overflow:hidden for the collapse animation and would clip an inline popup. */
(function () {
  'use strict';

  function makeWrap(select) {
    if (!select || select.classList.contains('ui-select-native')) return;
    if (select.parentElement && select.parentElement.classList.contains('ui-select')) return;

    var wrap = document.createElement('div');
    wrap.className = 'ui-select';
    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(select);
    select.classList.add('ui-select-native');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');

    var trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'ui-select-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-label', select.getAttribute('aria-label') || '下拉选择');
    trigger.innerHTML = '<span class="ui-select-label"></span>' +
      '<svg class="ui-select-caret" aria-hidden="true" focusable="false"><use href="#i-chevron-down"></use></svg>';

    var menu = document.createElement('ul');
    menu.className = 'ui-select-menu';
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;
    wrap.appendChild(trigger);

    function syncLabel() {
      var label = trigger.querySelector('.ui-select-label');
      var opt = select.options[select.selectedIndex];
      label.textContent = opt ? opt.textContent.trim() : '';
      Array.prototype.forEach.call(menu.querySelectorAll('.ui-select-option'), function (li) {
        li.setAttribute('aria-selected',
          li.getAttribute('data-value') === select.value ? 'true' : 'false');
      });
    }

    function rebuild() {
      menu.textContent = '';
      Array.prototype.forEach.call(select.options, function (opt) {
        var li = document.createElement('li');
        li.className = 'ui-select-option';
        li.setAttribute('role', 'option');
        li.setAttribute('data-value', opt.value);
        li.setAttribute('aria-selected', opt.value === select.value ? 'true' : 'false');
        li.tabIndex = 0;
        li.textContent = opt.textContent;
        li.addEventListener('click', function (e) {
          e.stopPropagation();
          choose(opt.value);
        });
        li.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            choose(opt.value);
          }
        });
        menu.appendChild(li);
      });
      syncLabel();
    }

    function position() {
      var r = trigger.getBoundingClientRect();
      menu.style.visibility = 'hidden';
      menu.hidden = false;
      var w = Math.max(r.width, menu.offsetWidth);
      menu.style.width = w + 'px';
      var left = Math.min(Math.max(8, r.right - w), Math.max(8, window.innerWidth - w - 8));
      var top = r.bottom + 6;
      if (top + menu.offsetHeight > window.innerHeight - 8) {
        top = Math.max(8, r.top - menu.offsetHeight - 6);
      }
      menu.style.left = left + 'px';
      menu.style.top = top + 'px';
      menu.style.visibility = '';
    }

    function onDocClick(e) {
      if (!wrap.contains(e.target) && !menu.contains(e.target)) close();
    }
    function onKey(e) {
      if (e.key === 'Escape') { close(); trigger.focus(); }
    }
    function onViewport() { close(); }

    function open() {
      syncLabel();
      rebuild();
      document.body.appendChild(menu);
      position();
      trigger.setAttribute('aria-expanded', 'true');
      document.addEventListener('click', onDocClick, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('scroll', onViewport, true);
      window.addEventListener('resize', onViewport);
    }
    function close() {
      menu.hidden = true;
      if (menu.parentNode === document.body) document.body.removeChild(menu);
      trigger.setAttribute('aria-expanded', 'false');
      document.removeEventListener('click', onDocClick, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onViewport, true);
      window.removeEventListener('resize', onViewport);
    }
    function choose(value) {
      if (select.value !== value) {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      syncLabel();
      close();
      trigger.focus();
    }

    trigger.addEventListener('click', function (e) {
      e.stopPropagation();
      if (menu.hidden) open(); else close();
    });
    trigger.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (menu.hidden) open();
      }
    });
    select.addEventListener('change', syncLabel);
    if (window.MutationObserver) {
      new MutationObserver(function () { rebuild(); })
        .observe(select, { childList: true, subtree: true });
    }
    rebuild();
  }

  function init() {
    var selects = document.querySelectorAll('select');
    Array.prototype.forEach.call(selects, function (select) {
      if (select.classList.contains('comments-filter-native')) return;
      makeWrap(select);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
```

## 2) index.html

在 `<script src="layout.js"></script>` 之前加一行：
```html
  <script src="ui-select.js"></script>
```
其它 HTML 一律不动（`#grant-role`、`#history-to` 的 id 和 option 保持原样）。

## 3) style.css

在文件末尾（或紧接评论筛选样式之后）加入下面这段。视觉与 `.comments-filter-*` 一致；菜单改为 fixed（JS 会设置 left/top）：
```css
/* Generic dropdown for the remaining native selects. Same look as the
   comments filter; the menu is portaled to <body> to escape panel clipping. */
.ui-select {
  position: relative;
  display: inline-flex;
  min-width: 0;
}
.ui-select-native {
  display: none;
}
.ui-select-trigger {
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
.ui-select-trigger:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
}
.ui-select-trigger[aria-expanded="true"] {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.ui-select-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 180px;
}
.ui-select-caret {
  width: 12px;
  height: 12px;
  flex: none;
  transition: transform 0.2s var(--ease);
}
.ui-select-trigger[aria-expanded="true"] .ui-select-caret {
  transform: rotate(180deg);
}
.ui-select-menu {
  position: fixed;
  z-index: 60;
  min-width: 96px;
  max-width: 260px;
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
.ui-select-menu[hidden] {
  display: none;
}
.ui-select-option {
  padding: 6px 10px;
  border-radius: var(--radius-xs);
  color: var(--text-soft);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.ui-select-option:hover {
  background: var(--surface-hover);
  color: var(--text);
}
.ui-select-option[aria-selected="true"] {
  background: var(--accent-soft);
  color: var(--accent-strong, var(--accent));
  font-weight: 600;
}
.ui-select-option:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
```

## 验收（贴真实输出）
- `node --check src/main/resources/static/ui-select.js` → 无输出
- `git diff --check` → 无输出（忽略 autocrlf 警告）
- `git --no-pager diff --stat` → 列出 index.html、style.css，以及新增 ui-select.js
