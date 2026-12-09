/* WO-23: collapsible sidebar panels + draggable sidebar width.
   Plain JS, no dependencies. Loaded last from index.html. */
(function () {
  'use strict';

  var STORAGE_PREFIX = 'collabdoc';
  var COLLAPSED_KEY = STORAGE_PREFIX + '.collapsed-panels';
  var WIDTH_KEY = STORAGE_PREFIX + '.sidebar-width';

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
    button.textContent = collapsed ? '+' : '-';
    button.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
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
      })(buttons[i]);
    }
  }

  /* ------------------------------------------------------------------------
     Sidebar width
     ------------------------------------------------------------------------ */

  var dragging = false;
  var lastWidth = 0;
  var shell = null;
  var activePointerId = null;
  var activeResizer = null;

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
    activeResizer = resizer;
    shell = resizer.parentElement;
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

    var left = shell ? shell.getBoundingClientRect().left : 0;
    lastWidth = clampWidth(event.clientX - left);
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

    window.addEventListener('pointermove', moveDrag);
    window.addEventListener('mousemove', moveDrag);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('mouseup', endDrag);
    window.addEventListener('resize', onViewportResize);

    restoreWidth();
  }

  function init() {
    initPanels();
    initResizer();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
