/**
 * Presence card and remote-cursor overlay for CollabDoc (WO-17).
 *
 * editor.js re-broadcasts the server's AWARENESS / AWARENESS_SNAPSHOT frames as
 * `<app>:awareness` CustomEvents and exposes the open socket and the visible
 * CharIds through window.CollabDocBridge.  This file owns every piece of
 * presence DOM; it never touches the CRDT or #editor's textContent.
 *
 * Backend protocol (already implemented):
 *   -> {"type":"AWARENESS_UPDATE","cursor":{lamport,siteId}|null,"selectionEnd":...}
 *   <- {"type":"AWARENESS_SNAPSHOT","users":[...]}, {"type":"AWARENESS","users":[...]}
 */
(function () {
  'use strict';

  var AWARENESS_EVENT = 'collabdoc:awareness';
  var STATE_EVENT = 'collabdoc:state';
  var THROTTLE_MS = 150;

  var presencePanel = document.getElementById('presence-panel');
  var presenceList = document.getElementById('presence-list');
  /* R2: the rail's permanent avatar stack; the popover keeps the full list. */
  var railAvatars = document.getElementById('rail-presence-avatars');
  var presenceCount = presencePanel
    ? presencePanel.querySelector('.presence-count')
    : null;
  var overlay = document.getElementById('remote-cursors');
  var editor = document.getElementById('editor');
  var editorArea = document.querySelector('.editor-area');

  // A missing element must not break the rest of the page.
  if (!presencePanel || !presenceList || !overlay || !editor || !editorArea) {
    return;
  }

  // ---- Colours ------------------------------------------------------------

  // Small fixed palette; a stable hash keeps each username on one colour.
  // Dark mode gets a brighter step of the same hues: the light values sit too
  // close to #0b1220 to read as carets and member dots.
  var PALETTE_LIGHT = [
    '#4f46e5', '#0891b2', '#059669', '#d97706',
    '#dc2626', '#7c3aed', '#db2777', '#2563eb'
  ];
  var PALETTE_DARK = [
    '#818cf8', '#22d3ee', '#34d399', '#fbbf24',
    '#f87171', '#a78bfa', '#f472b6', '#60a5fa'
  ];

  function currentPalette() {
    return document.documentElement.getAttribute('data-theme') === 'dark'
      ? PALETTE_DARK
      : PALETTE_LIGHT;
  }

  function colorFor(username) {
    var hash = 0;
    var text = String(username || '');
    for (var i = 0; i < text.length; i += 1) {
      hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
    }
    var palette = currentPalette();
    return palette[hash % palette.length];
  }

  function initialOf(username) {
    var text = String(username || '').trim();
    return text ? text.charAt(0).toUpperCase() : '?';
  }

  // ---- Session ------------------------------------------------------------

  var loggedIn = false;
  var currentUsername = '';
  var currentDocId = '';
  var users = []; // last full awareness list received from the server

  function readSession() {
    try {
      if (window.CollabDocBridge &&
          typeof window.CollabDocBridge.getSession === 'function') {
        var session = window.CollabDocBridge.getSession();
        if (session && typeof session === 'object') {
          return session;
        }
      }
    } catch (error) {
      // Fall through to the empty session.
    }
    return {};
  }

  function getAnchor() {
    try {
      if (window.CollabDocBridge &&
          typeof window.CollabDocBridge.getAnchor === 'function') {
        var anchor = window.CollabDocBridge.getAnchor();
        if (anchor && typeof anchor.lamport === 'number' &&
            typeof anchor.siteId === 'string') {
          return anchor;
        }
      }
    } catch (error) {
      // Treat any bridge failure as "no caret".
    }
    return null;
  }

  function getVisibleIds() {
    try {
      if (window.CollabDocBridge &&
          typeof window.CollabDocBridge.getVisibleIds === 'function') {
        var ids = window.CollabDocBridge.getVisibleIds();
        if (Array.isArray(ids)) {
          return ids;
        }
      }
    } catch (error) {
      // No ids is the same as an empty document.
    }
    return [];
  }

  function sendAwareness(cursor) {
    try {
      if (window.CollabDocBridge &&
          typeof window.CollabDocBridge.sendAwareness === 'function') {
        window.CollabDocBridge.sendAwareness(cursor, null);
      }
    } catch (error) {
      // Presence is ephemeral; never let it surface as an error.
    }
  }

  // ---- Sending our caret (<= one frame per 150ms) -------------------------

  var lastSentAt = 0;
  var sendTimer = 0;

  function caretInsideEditor() {
    try {
      var selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) {
        return false;
      }
      var node = selection.getRangeAt(0).startContainer;
      return Boolean(node) && (node === editor || editor.contains(node));
    } catch (error) {
      return false;
    }
  }

  function sendCaretNow() {
    sendTimer = 0;
    if (!loggedIn) {
      return;
    }
    var anchor = getAnchor();
    if (!anchor) {
      return;
    }
    lastSentAt = Date.now();
    sendAwareness({ lamport: anchor.lamport, siteId: anchor.siteId });
  }

  function scheduleSend() {
    if (!loggedIn) {
      return;
    }
    var wait = lastSentAt + THROTTLE_MS - Date.now();
    if (wait <= 0) {
      sendCaretNow();
      return;
    }
    if (!sendTimer) {
      sendTimer = window.setTimeout(sendCaretNow, wait);
    }
  }

  // ---- Presence list ------------------------------------------------------

  function emptyPresenceRow() {
    presenceList.textContent = '';
    var empty = document.createElement('li');
    empty.className = 'presence-empty';
    empty.textContent = '只有你一个人在线';
    presenceList.appendChild(empty);
  }

  /* At most five names in the rail; anything beyond becomes the ellipsis. */
  var RAIL_AVATAR_LIMIT = 5;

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

  function renderRailAvatars() {
    if (!railAvatars) {
      return;
    }
    railAvatars.textContent = '';
    if (!loggedIn) {
      return;
    }

    var names = presenceDisplayList();

    for (var i = 0; i < names.length && i < RAIL_AVATAR_LIMIT; i += 1) {
      var item = document.createElement('li');
      item.className = 'rail-avatar';
      item.style.backgroundColor = colorFor(names[i].username);
      item.textContent = initialOf(names[i].username);
      item.title = names[i].username;
      railAvatars.appendChild(item);
    }

    if (names.length > RAIL_AVATAR_LIMIT) {
      var more = document.createElement('li');
      more.className = 'rail-avatars-more';
      more.textContent = '…';
      railAvatars.appendChild(more);
    }
  }

  function renderPresence() {
    renderRailAvatars();
    if (!loggedIn) {
      presencePanel.hidden = true;
      presenceList.textContent = '';
      if (presenceCount) {
        presenceCount.textContent = '0';
      }
      return;
    }

    presencePanel.hidden = false;
    var list = presenceDisplayList();
    if (presenceCount) {
      presenceCount.textContent = String(list.length);
    }

    if (!list.length) {
      emptyPresenceRow();
      return;
    }

    presenceList.textContent = '';
    list.forEach(function (user) {
      if (!user || typeof user.username !== 'string') {
        return;
      }

      var item = document.createElement('li');
      item.className = 'presence-item';

      var avatar = document.createElement('span');
      avatar.className = 'presence-avatar';
      avatar.style.backgroundColor = colorFor(user.username);
      avatar.textContent = initialOf(user.username);
      avatar.setAttribute('aria-hidden', 'true');

      var name = document.createElement('span');
      name.className = 'presence-name';
      name.textContent = user.username;

      item.appendChild(avatar);
      item.appendChild(name);

      if (user.username === currentUsername) {
        var self = document.createElement('span');
        self.className = 'presence-self';
        self.textContent = '（你）';
        item.appendChild(self);
      }
      presenceList.appendChild(item);
    });
  }

  // ---- Remote cursors -----------------------------------------------------

  /** Maps an awareness cursor to its index in getVisibleIds(), or -1. */
  function offsetOf(cursor) {
    if (!cursor || typeof cursor.lamport !== 'number' ||
        typeof cursor.siteId !== 'string') {
      return -1;
    }
    var ids = getVisibleIds();
    for (var i = 0; i < ids.length; i += 1) {
      if (ids[i] && ids[i].lamport === cursor.lamport &&
          ids[i].siteId === cursor.siteId) {
        return i;
      }
    }
    return -1;
  }

  /** Flat length of the editor text, including implicit paragraph breaks. */
  function plainTextLength() {
    try {
      if (window.CollabDocBridge &&
          typeof window.CollabDocBridge.getPlainText === 'function') {
        var text = window.CollabDocBridge.getPlainText();
        if (typeof text === 'string') {
          return text.length;
        }
      }
    } catch (error) {
      // Fall back to the DOM text below.
    }
    return editor.textContent.length;
  }

  /** DOM position for `offset` characters into one top-level node. */
  function positionInsideNode(node, offset) {
    var limit = Math.max(0, offset);
    if (node.nodeType === Node.TEXT_NODE) {
      return {
        node: node,
        offset: Math.min(limit, node.textContent.length)
      };
    }
    var walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, null);
    var remaining = limit;
    var last = null;
    var textNode = walker.nextNode();
    while (textNode) {
      var length = textNode.textContent.length;
      if (remaining <= length) {
        return { node: textNode, offset: remaining };
      }
      remaining -= length;
      last = textNode;
      textNode = walker.nextNode();
    }
    if (last) {
      return { node: last, offset: last.textContent.length };
    }
    return { node: node, offset: 0 };
  }

  /**
   * Maps a flat character offset to a DOM text position.  editor.js owns the
   * paragraph/blocks mapping and exposes it through the bridge; the local
   * fallback repeats the same walk (blocks separated by one implicit '\n')
   * for pages where editor.js did not boot.
   */
  function textPositionAt(offset) {
    try {
      if (window.CollabDocBridge &&
          typeof window.CollabDocBridge.getTextPosition === 'function') {
        var position = window.CollabDocBridge.getTextPosition(offset);
        if (position && position.node) {
          return position;
        }
      }
    } catch (error) {
      // Fall through to the DOM walk.
    }

    var target = Math.max(0, offset);
    var nodes = editor.childNodes;
    var current = 0;
    var previousWasParagraph = false;
    var last = null;
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i];
      var isParagraph = node.nodeType === Node.ELEMENT_NODE &&
        node.getAttribute('data-paragraph') === '1';
      if (isParagraph && previousWasParagraph) {
        current += 1;
      }
      var length = (node.textContent || '').length;
      if (target <= current + length) {
        return positionInsideNode(node, target - current);
      }
      current += length;
      last = { node: node, offset: length };
      previousWasParagraph = isParagraph;
    }
    if (last) {
      return positionInsideNode(last.node, last.offset);
    }
    return null;
  }

  /**
   * Viewport-independent coordinates for the character at `offset`, relative
   * to .editor-area's padding box and expressed in scrollable-content space
   * (hence the added scroll offsets).
   */
  function caretCoordinates(offset) {
    var length = plainTextLength();
    if (offset < 0 || offset >= length) {
      return null;
    }
    var startPos = textPositionAt(offset);
    var endPos = textPositionAt(offset + 1);
    if (!startPos || !endPos) {
      return null;
    }

    var range = document.createRange();
    try {
      range.setStart(startPos.node, startPos.offset);
      range.setEnd(endPos.node, endPos.offset);
    } catch (error) {
      return null;
    }

    var rect = range.getBoundingClientRect();
    if (!rect) {
      return null;
    }
    var areaRect = editorArea.getBoundingClientRect();
    var height = rect.height;
    if (!height) {
      var lineHeight = parseFloat(window.getComputedStyle(editor).lineHeight);
      height = lineHeight || 18;
    }
    return {
      left: rect.left - areaRect.left + editorArea.scrollLeft,
      top: rect.top - areaRect.top + editorArea.scrollTop,
      height: height
    };
  }

  function renderCursors() {
    overlay.textContent = '';
    if (!loggedIn || !users.length) {
      return;
    }

    users.forEach(function (user) {
      if (!user || typeof user.username !== 'string' ||
          user.username === currentUsername) {
        return;
      }
      var offset = offsetOf(user.cursor);
      if (offset < 0) {
        return;
      }
      var coords = caretCoordinates(offset);
      if (!coords) {
        return;
      }

      var color = colorFor(user.username);

      var caret = document.createElement('div');
      caret.className = 'remote-caret';
      caret.style.left = coords.left + 'px';
      caret.style.top = coords.top + 'px';
      caret.style.height = Math.max(coords.height, 12) + 'px';
      caret.style.borderLeftColor = color;

      var label = document.createElement('span');
      label.className = 'remote-caret-label';
      label.style.backgroundColor = color;
      label.textContent = user.username;

      caret.appendChild(label);
      overlay.appendChild(caret);
    });
  }

  // ---- Events -------------------------------------------------------------

  function handleAwareness(message) {
    var list = message && Array.isArray(message.users) ? message.users : [];
    users = list.filter(function (user) {
      return user && typeof user === 'object' &&
        typeof user.username === 'string';
    });
    renderPresence();
    renderCursors();
  }

  function applyState(detail) {
    var session = detail && typeof detail === 'object' ? detail : readSession();

    var docId = typeof session.docId === 'string' ? session.docId : '';
    var username = typeof session.username === 'string' ? session.username : '';
    var isLoggedIn = typeof session.loggedIn === 'boolean'
      ? session.loggedIn
      : Boolean(session.token);

    // A new document (or logging out) invalidates every cached caret.
    var reset = !isLoggedIn || docId !== currentDocId;

    currentDocId = docId;
    currentUsername = username;
    loggedIn = isLoggedIn;

    if (reset) {
      users = [];
      overlay.textContent = '';
      if (sendTimer) {
        window.clearTimeout(sendTimer);
        sendTimer = 0;
      }
      lastSentAt = 0;
    }

    renderPresence();
    if (reset) {
      renderCursors();
    }
  }

  document.addEventListener('selectionchange', function () {
    if (caretInsideEditor()) {
      scheduleSend();
    }
  });

  editor.addEventListener('input', function () {
    // Local edits reflow the text, so remote carets move with it.
    renderCursors();
    scheduleSend();
  });

  editorArea.addEventListener('scroll', renderCursors);
  window.addEventListener('resize', renderCursors);

  window.addEventListener(AWARENESS_EVENT, function (event) {
    handleAwareness(event.detail);
  });
  window.addEventListener(STATE_EVENT, function (event) {
    applyState(event.detail);
  });

  // editor.js has already booted; seed from the bridge instead of waiting for
  // the next state event (the first one fired before this listener existed).
  applyState(null);

  // Theme flips (layout.js) change the caret and member-dot colours; repaint
  // both views with the palette that now applies.
  document.addEventListener('collabdoc:theme', function () {
    renderPresence();
    renderCursors();
  });
})();
