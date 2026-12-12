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
