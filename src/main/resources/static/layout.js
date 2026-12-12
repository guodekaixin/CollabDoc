/* WO-23: collapsible sidebar panels + draggable sidebar width.
   Plain JS, no dependencies. Loaded last from index.html. */
(function () {
  'use strict';

  var STORAGE_PREFIX = 'collabdoc';
  var COLLAPSED_KEY = STORAGE_PREFIX + '.collapsed-panels';
  var WIDTH_KEY = STORAGE_PREFIX + '.sidebar-width';
  /* Mirrored by the inline head script in index.html (it has to run before the
     stylesheet, so it cannot import this). Change both or the first paint and
     the switcher disagree. */
  var THEME_KEY = STORAGE_PREFIX + '.theme';

  var DEFAULT_WIDTH = 380;
  var MIN_WIDTH = 240;
  var MAX_WIDTH = 560;
  var MAX_VIEWPORT_SHARE = 0.45;
  var DESKTOP_MIN = 768;

  var docEl = document.documentElement;

  /* localStorage can throw (private mode, disabled storage, quota): the
     layout must keep working, only persistence is lost. */
  function readStorage(key) {
    try {
      return window.localStorage ? window.localStorage.getItem(key) : null;
    } catch (err) {
      return null;
    }
  }

  function writeStorage(key, value) {
    try {
      if (window.localStorage) window.localStorage.setItem(key, value);
    } catch (err) {
      /* ignore: layout still works without persistence */
    }
  }

  /* ------------------------------------------------------------------------
     Panel collapse
     ------------------------------------------------------------------------ */

  function readCollapsedIds() {
    var raw = readStorage(COLLAPSED_KEY);
    if (!raw) return [];
    try {
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(function (id) {
        return typeof id === 'string';
      });
    } catch (err) {
      return [];
    }
  }

  function writeCollapsedIds(ids) {
    writeStorage(COLLAPSED_KEY, JSON.stringify(ids));
  }

  function toggleButtonOf(panel) {
    for (var i = 0; i < panel.children.length; i++) {
      var child = panel.children[i];
      if (child.classList && child.classList.contains('panel-head')) {
        return child.querySelector('.panel-toggle');
      }
    }
    return null;
  }

  function setPanelCollapsed(panel, collapsed) {
    panel.classList.toggle('collapsed', collapsed);
    var button = toggleButtonOf(panel);
    if (!button) return;
    button.classList.toggle('is-collapsed', collapsed);
    button.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    button.setAttribute('aria-label', collapsed ? '展开面板' : '收起面板');
    var text = button.querySelector('.toggle-text');
    if (text) text.textContent = collapsed ? '展开' : '收起';
  }

  /* The whole head is the hit area, not just the small pill. Clicks on real
     controls (the comments filter) and on the pill itself return: the pill's
     own handler below runs, and stopping here would double-toggle. */
  function onPanelHeadClick(panel, event) {
    var target = event.target;
    if (!target || !target.closest) return;
    if (target.closest('select,input,button,a')) return;
    if (target.closest('.panel-toggle')) return;
    setPanelCollapsed(panel, !panel.classList.contains('collapsed'));
    persistCollapsedPanels();
  }

  function persistCollapsedPanels() {
    var ids = [];
    var panels = document.querySelectorAll('.sidebar .panel.collapsed');
    for (var i = 0; i < panels.length; i++) {
      if (panels[i].id) ids.push(panels[i].id);
    }
    writeCollapsedIds(ids);
  }

  function initPanels() {
    /* R2-fix: only the sidebar panels have a collapse control; the presence
       popover closes from its head instead (initPresencePopover). */
    var buttons = document.querySelectorAll('.sidebar .panel-toggle');
    var collapsedIds = readCollapsedIds();

    for (var i = 0; i < buttons.length; i++) {
      (function (button) {
        var panel = button.closest ? button.closest('.panel') : null;
        if (!panel) return;
        var isCollapsed = panel.id ? collapsedIds.indexOf(panel.id) !== -1 : false;
        setPanelCollapsed(panel, isCollapsed);

        button.addEventListener('click', function () {
          var next = !panel.classList.contains('collapsed');
          setPanelCollapsed(panel, next);
          persistCollapsedPanels();
        });

        var head = button.closest('.panel-head');
        if (head) {
          head.addEventListener('click', function (event) {
            onPanelHeadClick(panel, event);
          });
        }
      })(buttons[i]);
    }
  }

  /* ------------------------------------------------------------------------
     Sidebar width
     ------------------------------------------------------------------------ */

  var dragging = false;
  var lastWidth = 0;
  var activePointerId = null;
  var activeResizer = null;
  var startX = 0;
  var startWidth = 0;

  function viewportWidth() {
    return window.innerWidth || docEl.clientWidth || 0;
  }

  function canResize() {
    return viewportWidth() >= DESKTOP_MIN;
  }

  function clampWidth(px) {
    var max = Math.min(MAX_WIDTH, Math.floor(viewportWidth() * MAX_VIEWPORT_SHARE));
    var value = Math.round(px);
    if (value < MIN_WIDTH) value = MIN_WIDTH;
    if (value > max) value = max;
    return value;
  }

  function applyWidth(px) {
    docEl.style.setProperty('--sidebar-width', px + 'px');
    syncResizerAria(px);
  }

  /* The drag handle is a role="separator": expose the width it controls so a
     keyboard or screen-reader user knows the current value and the bounds. */
  function syncResizerAria(px) {
    var resizer = document.getElementById('sidebar-resizer');
    if (!resizer) return;
    var max = Math.min(MAX_WIDTH, Math.floor(viewportWidth() * MAX_VIEWPORT_SHARE));
    resizer.setAttribute('aria-valuemin', String(MIN_WIDTH));
    resizer.setAttribute('aria-valuemax', String(max));
    resizer.setAttribute('aria-valuenow', String(Math.round(px)));
  }

  function nudgeWidth(step) {
    if (!canResize()) return;
    var current = lastWidth;
    if (!current) {
      var saved = savedWidth();
      current = saved === null ? DEFAULT_WIDTH : saved;
    }
    lastWidth = clampWidth(current + step);
    applyWidth(lastWidth);
    writeStorage(WIDTH_KEY, String(lastWidth));
  }

  function onResizerKeydown(event) {
    if (!canResize()) return;
    var step = event.shiftKey ? 64 : 16;
    var key = event.key;
    if (key === 'ArrowLeft' || key === 'Left') {
      nudgeWidth(-step);
    } else if (key === 'ArrowRight' || key === 'Right') {
      nudgeWidth(step);
    } else if (key === 'Home') {
      nudgeWidth(-100000);
    } else if (key === 'End') {
      nudgeWidth(100000);
    } else {
      return;
    }
    event.preventDefault();
  }

  function currentWidth() {
    if (lastWidth) return lastWidth;
    var declared = parseFloat(
      window.getComputedStyle(docEl).getPropertyValue('--sidebar-width'));
    return isFinite(declared) ? declared : DEFAULT_WIDTH;
  }

  function savedWidth() {
    var saved = parseFloat(readStorage(WIDTH_KEY));
    return isFinite(saved) ? saved : null;
  }

  function restoreWidth() {
    if (!canResize()) return;
    var saved = savedWidth();
    if (saved === null) return;
    lastWidth = clampWidth(saved);
    applyWidth(lastWidth);
  }

  function startDrag(event) {
    if (dragging || !canResize()) return;
    if (typeof event.button === 'number' && event.button !== 0) return;

    var resizer = event.currentTarget;
    dragging = true;
    startX = typeof event.clientX === 'number' ? event.clientX : 0;
    startWidth = currentWidth();
    activeResizer = resizer;
    resizer.classList.add('dragging');
    document.body.classList.add('resizing-sidebar');

    if (typeof event.pointerId === 'number' && resizer.setPointerCapture) {
      activePointerId = event.pointerId;
      try {
        resizer.setPointerCapture(event.pointerId);
      } catch (err) {
        activePointerId = null;
      }
    }
  }

  function moveDrag(event) {
    if (!dragging) return;
    if (typeof event.clientX !== 'number') return;
    lastWidth = clampWidth(startWidth + (event.clientX - startX));
    applyWidth(lastWidth);
  }

  function endDrag() {
    if (!dragging) return;
    dragging = false;

    if (activePointerId !== null && activeResizer && activeResizer.releasePointerCapture) {
      try {
        activeResizer.releasePointerCapture(activePointerId);
      } catch (err) {
        /* pointer already released */
      }
    }
    activePointerId = null;

    if (activeResizer) activeResizer.classList.remove('dragging');
    activeResizer = null;
    document.body.classList.remove('resizing-sidebar');

    if (lastWidth) writeStorage(WIDTH_KEY, String(lastWidth));
  }

  function resetWidth() {
    if (!canResize()) return;
    lastWidth = clampWidth(DEFAULT_WIDTH);
    applyWidth(lastWidth);
    writeStorage(WIDTH_KEY, String(lastWidth));
  }

  function onViewportResize() {
    if (!canResize()) return;
    if (!lastWidth) {
      restoreWidth();
      return;
    }
    lastWidth = clampWidth(lastWidth);
    applyWidth(lastWidth);
  }

  function initResizer() {
    var resizer = document.getElementById('sidebar-resizer');
    if (!resizer) return;

    resizer.addEventListener('pointerdown', startDrag);
    resizer.addEventListener('mousedown', startDrag);
    resizer.addEventListener('dblclick', resetWidth);
    resizer.addEventListener('keydown', onResizerKeydown);

    window.addEventListener('pointermove', moveDrag);
    window.addEventListener('mousemove', moveDrag);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('mouseup', endDrag);
    window.addEventListener('resize', onViewportResize);

    restoreWidth();
    var current = lastWidth;
    if (!current) {
      var declared = parseFloat(
        window.getComputedStyle(docEl).getPropertyValue('--sidebar-width'));
      current = isFinite(declared) ? declared : DEFAULT_WIDTH;
    }
    syncResizerAria(current);
  }

  /* ------------------------------------------------------------------------
     WO-35 P3: icon rail + single panel
     ------------------------------------------------------------------------ */

  var TAB_PANELS = {
    docs: 'doc-panel',
    comments: 'comments-panel',
    history: 'history-panel',
    members: 'members-panel'
  };
  var TAB_BUTTONS = {
    docs: 'rail-tab-docs',
    comments: 'rail-tab-comments',
    history: 'rail-tab-history',
    members: 'rail-tab-members'
  };
  var TAB_ORDER = ['docs', 'comments', 'history', 'members'];
  var DEFAULT_TAB = 'docs';
  var currentTab = DEFAULT_TAB;

  function tabPanel(name) {
    return document.getElementById(TAB_PANELS[name]);
  }

  function tabButton(name) {
    return document.getElementById(TAB_BUTTONS[name]);
  }

  function tabFromHash() {
    var name = (window.location.hash || '').replace(/^#/, '');
    return TAB_PANELS.hasOwnProperty(name) ? name : DEFAULT_TAB;
  }

  /* Selection is the is-active class, never panel.hidden: hidden belongs to
     the modules and means availability, not which tab is showing. */
  function activateTab(name, opts) {
    if (!TAB_PANELS.hasOwnProperty(name)) name = DEFAULT_TAB;
    var panel = tabPanel(name);
    if (!panel || panel.hidden) {
      name = DEFAULT_TAB;
      panel = tabPanel(name);
    }
    if (!panel) return;
    currentTab = name;

    for (var i = 0; i < TAB_ORDER.length; i++) {
      var key = TAB_ORDER[i];
      var item = tabPanel(key);
      if (item) item.classList.toggle('is-active', key === name);
      var button = tabButton(key);
      if (button) {
        button.setAttribute('aria-selected', key === name ? 'true' : 'false');
      }
    }

    /* The bottom bar mirrors the same selection on a phone. */
    var mobile = document.querySelectorAll('.mobile-btn');
    for (var m = 0; m < mobile.length; m += 1) {
      mobile[m].setAttribute(
        'aria-selected',
        mobile[m].getAttribute('data-tab') === name ? 'true' : 'false'
      );
    }

    if (!(opts && opts.skipHash)) {
      try {
        history.replaceState(null, '', '#' + name);
      } catch (err) {
        /* ignore: tab still works without a hash */
      }
    }
  }

  function visibleTabs() {
    var names = [];
    for (var i = 0; i < TAB_ORDER.length; i++) {
      var name = TAB_ORDER[i];
      var button = tabButton(name);
      var panel = tabPanel(name);
      if (button && !button.hidden && panel && !panel.hidden) names.push(name);
    }
    return names;
  }

  function onRailKeydown(event) {
    var key = event.key;
    var mobile = window.matchMedia &&
      window.matchMedia('(max-width: 640px)').matches;
    var visible = visibleTabs();
    if (!visible.length) return;

    var index = visible.indexOf(currentTab);
    if (index === -1) index = 0;
    var next;

    if (key === 'ArrowDown' || (mobile && key === 'ArrowRight')) {
      next = visible[(index + 1) % visible.length];
    } else if (key === 'ArrowUp' || (mobile && key === 'ArrowLeft')) {
      next = visible[(index - 1 + visible.length) % visible.length];
    } else if (key === 'Home') {
      next = visible[0];
    } else if (key === 'End') {
      next = visible[visible.length - 1];
    } else {
      return;
    }

    event.preventDefault();
    activateTab(next);
    var button = tabButton(next);
    if (button) button.focus();
  }

  function initTabs() {
    for (var i = 0; i < TAB_ORDER.length; i++) {
      (function (name) {
        var button = tabButton(name);
        if (!button) return;
        button.addEventListener('click', function () {
          activateTab(name);
        });
        button.addEventListener('keydown', onRailKeydown);
      })(TAB_ORDER[i]);
    }
    activateTab(tabFromHash());
  }

  /* Availability: history.js and editor.js own these panels' hidden state.
     Mirror it onto the rail buttons and fall back if the active tab vanishes. */
  function syncAvailability() {
    var keys = ['history', 'members'];
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var panel = tabPanel(key);
      var button = tabButton(key);
      if (!panel || !button) continue;
      button.hidden = panel.hidden;
      var mobile = document.querySelector('.mobile-btn[data-tab="' + key + '"]');
      if (mobile) mobile.hidden = panel.hidden;
      if (panel.hidden && currentTab === key) {
        activateTab(currentTab);
      }
    }
  }

  function initAvailability() {
    var keys = ['history', 'members'];
    for (var i = 0; i < keys.length; i++) {
      (function (key) {
        var panel = tabPanel(key);
        if (!panel || !window.MutationObserver) return;
        var observer = new MutationObserver(function () {
          syncAvailability();
        });
        observer.observe(panel, {
          attributes: true,
          attributeFilter: ['hidden']
        });
      })(keys[i]);
    }
    syncAvailability();
  }

  /* Unresolved-comment count on the comments rail button. Read-only: it never
     writes into the DOM owned by comments.js. */
  function updateCommentsBadge() {
    var badge = document.getElementById('rail-badge-comments');
    var list = document.getElementById('comments-list');
    if (!badge || !list) return;
    var items = list.querySelectorAll('article.comment');
    var count = 0;
    for (var i = 0; i < items.length; i++) {
      if (items[i].getAttribute('data-resolved') !== 'true') count++;
    }
    badge.textContent = String(count);
    badge.hidden = count === 0;
    var mobileBadge = document.getElementById('mobile-badge-comments');
    if (mobileBadge) {
      mobileBadge.textContent = String(count);
      mobileBadge.hidden = count === 0;
    }
  }

  function initCommentsBadge() {
    var list = document.getElementById('comments-list');
    updateCommentsBadge();
    if (!list || !window.MutationObserver) return;
    var observer = new MutationObserver(function () {
      updateCommentsBadge();
    });
    observer.observe(list, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-resolved']
    });
  }

  /* Presence count mirrored from the module-owned label. */
  function initPresenceBadge() {
    var countEl = document.querySelector('.presence-count');
    var badge = document.getElementById('rail-badge-presence');
    if (!countEl || !badge) return;

    function sync() {
      var text = (countEl.textContent || '').replace(/\s+/g, '');
      badge.textContent = text || '0';
      /* R2: the rail toggle is now an unlabelled chevron, so its label carries
         the count the dot used to imply. */
      var toggle = document.getElementById('presence-toggle');
      if (toggle) {
        toggle.setAttribute('aria-label', '在线成员，' + (text || '0') + ' 人在线');
      }
    }

    sync();
    if (!window.MutationObserver) return;
    var observer = new MutationObserver(sync);
    observer.observe(countEl, {
      childList: true,
      characterData: true,
      subtree: true
    });
  }

  function initPresencePopover() {
    var toggle = document.getElementById('presence-toggle');
    var popover = document.getElementById('presence-popover');
    var railPresence = document.getElementById('rail-presence');
    if (!toggle || !popover) return;

    function isOpen() {
      return !popover.hidden;
    }

    /* R2: the popover hangs off the presence block instead of the bottom of
       the rail. Absolute placement is measured in document space, fixed
       (the phone breakpoint) in viewport space. When the rail is hidden the
       toggle has no box, so the inline offsets are dropped and the phone CSS
       keeps owning the placement (the more menu still opens it there). */
    function positionPopover() {
      var rect = toggle.getBoundingClientRect();
      if (!rect.width && !rect.height) {
        popover.style.top = '';
        popover.style.bottom = '';
        return;
      }
      var fixed = window.getComputedStyle(popover).position === 'fixed';
      popover.style.top = Math.round(rect.top + (fixed ? 0 : window.scrollY)) + 'px';
      popover.style.bottom = 'auto';
    }

    function openPopover() {
      popover.hidden = false;
      if (railPresence) railPresence.classList.add('is-presence-open');
      popover.classList.remove('is-open');
      void popover.offsetWidth; // force reflow so the animation replays
      popover.classList.add('is-open');
      positionPopover();
      toggle.setAttribute('aria-expanded', 'true');
      var first = popover.querySelector(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      );
      if (first) first.focus();
    }

    function closePopover(returnFocus) {
      popover.classList.remove('is-open');
      if (railPresence) railPresence.classList.remove('is-presence-open');
      popover.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      if (returnFocus) toggle.focus();
    }

    var panelHead = popover.querySelector('#presence-panel .panel-head');
    if (panelHead) {
      panelHead.addEventListener('click', function () { closePopover(true); });
    }

    toggle.addEventListener('click', function (event) {
      event.stopPropagation();
      if (isOpen()) closePopover(false);
      else openPopover();
    });

    document.addEventListener('click', function (event) {
      if (!isOpen()) return;
      var target = event.target;
      if (popover.contains(target) || toggle.contains(target)) return;
      closePopover(false);
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && isOpen()) closePopover(true);
    });
  }

  /* ------------------------------------------------------------------------
     Theme
     The head script in index.html applies the stored preference before the
     first paint; this module owns everything after that: the switcher, keeping
     "follow the system" live, and telling the rest of the app (presence.js
     needs a brighter caret palette) that the theme changed.
     ------------------------------------------------------------------------ */

  var THEME_MODES = ['system', 'light', 'dark'];
  var themeMedia = window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

  function readThemeMode() {
    var raw = readStorage(THEME_KEY);
    return THEME_MODES.indexOf(raw) >= 0 ? raw : 'system';
  }

  function resolveTheme(mode) {
    if (mode === 'light' || mode === 'dark') return mode;
    return themeMedia && themeMedia.matches ? 'dark' : 'light';
  }

  function applyTheme(mode) {
    var theme = resolveTheme(mode);
    docEl.setAttribute('data-theme', theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#0b1220' : '#ffffff');
    }
    document.dispatchEvent(
      new CustomEvent(STORAGE_PREFIX + ':theme', { detail: { theme: theme } })
    );
    return theme;
  }

  function markThemeOptions(options, mode) {
    for (var i = 0; i < options.length; i += 1) {
      var value = options[i].getAttribute('data-theme-value');
      options[i].setAttribute('aria-checked', value === mode ? 'true' : 'false');
    }
  }

  function setThemeMode(mode) {
    if (THEME_MODES.indexOf(mode) < 0) return;
    writeStorage(THEME_KEY, mode);
    applyTheme(mode);
    var popover = document.getElementById('theme-popover');
    if (popover) markThemeOptions(popover.querySelectorAll('.theme-option'), mode);
    var menu = document.getElementById('more-menu');
    if (menu) markThemeOptions(menu.querySelectorAll('.more-theme'), mode);
  }

  function initTheme() {
    applyTheme(readThemeMode());

    /* Only "follow the system" reacts to the OS flipping; an explicit choice
       must survive the OS going dark at sunset. */
    function onSystemChange() {
      if (readThemeMode() === 'system') applyTheme('system');
    }

    if (themeMedia) {
      if (themeMedia.addEventListener) {
        themeMedia.addEventListener('change', onSystemChange);
      } else if (themeMedia.addListener) {
        themeMedia.addListener(onSystemChange);
      }
    }

    var toggle = document.getElementById('theme-toggle');
    var popover = document.getElementById('theme-popover');
    if (!toggle || !popover) return;
    var options = popover.querySelectorAll('.theme-option');

    function isOpen() {
      return !popover.hidden;
    }

    function openPopover() {
      markThemeOptions(options, readThemeMode());
      popover.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');
      var checked = popover.querySelector('[aria-checked="true"]');
      if (checked) checked.focus();
    }

    function closePopover(returnFocus) {
      popover.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      if (returnFocus) toggle.focus();
    }

    toggle.addEventListener('click', function (event) {
      event.stopPropagation();
      if (isOpen()) closePopover(false);
      else openPopover();
    });

    for (var i = 0; i < options.length; i += 1) {
      options[i].addEventListener('click', function () {
        setThemeMode(this.getAttribute('data-theme-value'));
        closePopover(true);
      });
    }

    document.addEventListener('click', function (event) {
      if (!isOpen()) return;
      var target = event.target;
      if (popover.contains(target) || toggle.contains(target)) return;
      closePopover(false);
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && isOpen()) closePopover(true);
    });
  }

  /* ------------------------------------------------------------------------
     P7: mobile shell
     Below 768px the sidebar is a bottom sheet driven from a bottom action bar.
     Everything here only toggles attributes and calls the existing tab/dialog
     entry points - no new data source, no duplicate state.
     ------------------------------------------------------------------------ */

  function isMobile() {
    return window.matchMedia
      ? window.matchMedia('(max-width: 767px)').matches
      : false;
  }

  function sheetEl() {
    return document.querySelector('.app-shell');
  }

  function mobileButtons() {
    return document.querySelectorAll('.mobile-btn');
  }

  function setSheet(open, tabName) {
    var shell = sheetEl();
    var backdrop = document.getElementById('sheet-backdrop');
    if (!shell) return;
    if (open && tabName) activateTab(tabName);
    shell.setAttribute('data-sheet', open ? 'open' : 'closed');
    if (backdrop) backdrop.hidden = !open;
    var buttons = mobileButtons();
    for (var i = 0; i < buttons.length; i += 1) {
      buttons[i].setAttribute('aria-expanded', open ? 'true' : 'false');
    }
  }

  function initMobileBar() {
    var buttons = mobileButtons();
    for (var i = 0; i < buttons.length; i += 1) {
      (function (button) {
        button.addEventListener('click', function () {
          var name = button.getAttribute('data-tab');
          var shell = sheetEl();
          var isOpen = shell && shell.getAttribute('data-sheet') === 'open';
          /* Tapping the tab of the open sheet closes it: same button toggles. */
          if (isOpen && currentTab === name) {
            setSheet(false);
            return;
          }
          setSheet(true, name);
        });
      })(buttons[i]);
    }

    var close = document.getElementById('sheet-close');
    if (close) {
      close.addEventListener('click', function () {
        setSheet(false);
      });
    }

    var backdrop = document.getElementById('sheet-backdrop');
    if (backdrop) {
      backdrop.addEventListener('click', function () {
        setSheet(false);
      });
    }

    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      var shell = sheetEl();
      if (!shell || shell.getAttribute('data-sheet') !== 'open') return;
      setSheet(false);
      var active = document.querySelector(
        '.mobile-btn[data-tab="' + currentTab + '"]');
      if (active) active.focus();
    });

    /* A pin or anchor mark in the text opens the sheet on comments: on a phone
       there is no visible sidebar to switch to. */
    document.addEventListener('click', function (event) {
      if (!isMobile() || !event.target || !event.target.closest) return;
      if (!event.target.closest('.anchor-pin, .anchor-mark')) return;
      if (!sheetEl()) return;
      setSheet(true, 'comments');
    }, true);

    /* Leaving the phone layout must not leave an open sheet behind. */
    if (window.addEventListener) {
      window.addEventListener('resize', function () {
        if (isMobile()) return;
        var shell = sheetEl();
        if (shell && shell.getAttribute('data-sheet') === 'open') {
          setSheet(false);
        }
      });
    }

    setSheet(false);
  }

  function initMoreMenu() {
    var toggle = document.getElementById('more-toggle');
    var menu = document.getElementById('more-menu');
    if (!toggle || !menu) return;

    function close(returnFocus) {
      menu.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      if (returnFocus) toggle.focus();
    }

    toggle.addEventListener('click', function (event) {
      event.stopPropagation();
      var open = menu.hidden;
      menu.hidden = !open;
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        var first = menu.querySelector('button:not([hidden])');
        if (first) first.focus();
      }
    });

    document.addEventListener('click', function (event) {
      if (menu.hidden) return;
      if (menu.contains(event.target) || toggle.contains(event.target)) return;
      close(false);
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !menu.hidden) close(true);
    });

    function forward(id) {
      var target = document.getElementById(id);
      if (target) target.click();
      close(true);
    }

    var login = document.getElementById('more-login');
    if (login) login.addEventListener('click', function () {
      /* R1: the gate replaces the old modal. When it is already on screen,
         send focus to the username field instead of re-opening the dialog. */
      var gate = document.getElementById('auth-gate');
      if (gate && !gate.hidden) {
        var username = document.getElementById('auth-username');
        close(true);
        if (username) username.focus();
        return;
      }
      forward('auth-open');
    });
    var logout = document.getElementById('more-logout');
    if (logout) logout.addEventListener('click', function () { forward('auth-logout'); });
    var presence = document.getElementById('more-presence');
    if (presence) presence.addEventListener('click', function (event) {
      /* The forwarded .click() opens the popover; if this original click kept
         bubbling, initPresencePopover's document listener would see a target
         outside the popover/toggle and close it again. */
      event.stopPropagation();
      forward('presence-toggle');
    });

    var themes = menu.querySelectorAll('.more-theme');
    for (var i = 0; i < themes.length; i += 1) {
      themes[i].addEventListener('click', function () {
        setThemeMode(this.getAttribute('data-theme-value'));
        close(true);
      });
    }
    markThemeOptions(menu.querySelectorAll('.more-theme'), readThemeMode());

    /* Login/exit visibility follows the account UI that editor.js drives. */
    var authLogout = document.getElementById('auth-logout');
    if (authLogout) {
      function syncAccount() {
        var signedIn = !authLogout.hidden;
        if (login) login.hidden = signedIn;
        if (logout) logout.hidden = !signedIn;
      }
      syncAccount();
      if (window.MutationObserver) {
        new MutationObserver(syncAccount).observe(authLogout, {
          attributes: true,
          attributeFilter: ['hidden']
        });
      }
    }
  }

  function initMobileStatus() {
    var text = document.getElementById('mobile-conn-text');
    var source = document.getElementById('status-connection');
    var bar = document.querySelector('.mobile-bar');
    var statusbar = document.getElementById('statusbar');
    if (text && source) {
      text.textContent = source.textContent;
      if (window.MutationObserver) {
        new MutationObserver(function () {
          text.textContent = source.textContent;
        }).observe(source, { childList: true, characterData: true, subtree: true });
      }
    }
    if (bar && statusbar) {
      bar.setAttribute('data-state', statusbar.getAttribute('data-state') || '');
      if (window.MutationObserver) {
        new MutationObserver(function () {
          bar.setAttribute('data-state', statusbar.getAttribute('data-state') || '');
        }).observe(statusbar, { attributes: true, attributeFilter: ['data-state'] });
      }
    }
  }

  function init() {
    initTheme();
    initMobileBar();
    initMoreMenu();
    initMobileStatus();
    initPanels();
    initResizer();
    initTabs();
    initAvailability();
    initCommentsBadge();
    initPresenceBadge();
    initPresencePopover();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
