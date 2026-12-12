/**
 * Comments panel for CollabDoc (WO-16).
 *
 * Talks to the existing comment backend:
 *   GET    /api/docs/{docId}/comments?resolved=all|true|false
 *   POST   /api/docs/{docId}/comments
 *   POST   /api/docs/{docId}/comments/{id}/resolve
 *   DELETE /api/docs/{docId}/comments/{id}
 *
 * The current session and the caret CharId come from window.CollabDocBridge,
 * which editor.js exposes.  State changes arrive as a
 * `<app>:state` CustomEvent dispatched at the end of editor.js updateDocUi().
 */
(function () {
  'use strict';

  var TOKEN_KEY = 'collabdoc.token';
  var STATE_EVENT = 'collabdoc:state';
  var MAX_LENGTH = 2000;

  var panel = document.getElementById('comments-panel');
  var filterSelect = document.getElementById('comments-filter');
  var listEl = document.getElementById('comments-list');
  var anchorHintEl = document.getElementById('comment-anchor-hint');
  var form = document.getElementById('comment-form');
  var input = document.getElementById('comment-input');
  var submitButton = document.getElementById('comment-submit');
  var messageEl = document.getElementById('comment-message');
  var editorEl = document.getElementById('editor');

  // A missing panel must not break the rest of the page.
  if (!panel || !filterSelect || !listEl || !anchorHintEl ||
      !form || !input || !submitButton || !messageEl) {
    return;
  }

  // ---- Session state ------------------------------------------------------

  var loggedIn = false;
  var currentDocId = '';
  var currentRole = null;
  var currentUsername = '';

  var comments = [];         // every comment, newest first (resolved=all)
  var loadedDocId = null;    // document the cached `comments` belong to
  var loadSeq = 0;           // guards against out-of-order responses
  var lastSignature = '';    // debounces duplicate state events
  var busy = false;
  var lastAnchor = null;     // last valid caret anchor, survives focus loss
  var refreshTimer = 0;      // debounces comment refreshes after editor input
  var noticeTimer = 0;       // clears the transient "已添加评论" notice
  var lastPreviewSignature = ''; // WO-24: re-render titles when replica becomes ready
  var previewRetryTimer = 0;      // WO-24: retry rendering while replica is still empty

  // WO-37b: inline anchor marks in the editor, keyed by the card's own #N.
  var sequenceById = {};      // comment id -> the #N shown on its card
  var anchorLayer = document.getElementById('anchor-layer');
  var anchorFrame = 0;

  function readToken() {
    try {
      return window.localStorage.getItem(TOKEN_KEY) || '';
    } catch (error) {
      return '';
    }
  }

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

  function token() {
    var session = readSession();
    if (session && typeof session.token === 'string' && session.token) {
      return session.token;
    }
    return readToken();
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
      // Treat any bridge failure as "no anchor".
    }
    return null;
  }

  // ---- Permissions --------------------------------------------------------

  function canWrite() {
    return currentRole === 'OWNER' || currentRole === 'EDITOR';
  }

  function canReply() {
    return loggedIn && !!currentDocId && canWrite();
  }

  /** OWNER may moderate any comment; an EDITOR only their own. */
  function canModerate(comment) {
    if (!canReply() || !comment) {
      return false;
    }
    if (currentRole === 'OWNER') {
      return true;
    }
    return comment.author === currentUsername;
  }

  // ---- HTTP ---------------------------------------------------------------

  function endpoint(path) {
    return '/api/docs/' + encodeURIComponent(currentDocId) +
      '/comments' + (path || '');
  }

  function request(method, path, body) {
    var headers = { 'Authorization': 'Bearer ' + token() };
    var init = { method: method, headers: headers, cache: 'no-store' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    return fetch(endpoint(path), init).then(function (response) {
      var dataPromise = response.status === 204
        ? Promise.resolve(null)
        : response.text().then(function (text) {
            if (!text) {
              return null;
            }
            try {
              return JSON.parse(text);
            } catch (error) {
              return null;
            }
          });
      return dataPromise.then(function (data) {
        return { ok: response.ok, status: response.status, data: data };
      });
    }).catch(function () {
      return { ok: false, status: 0, data: null, network: true };
    });
  }

  function describeFailure(result, action) {
    if (result.network || result.status === 0) {
      return '网络错误，无法连接服务器，请稍后重试。';
    }
    switch (result.status) {
      case 400:
        return '评论内容或位置无效，请检查后重试。';
      case 401:
        return '登录已过期，请重新登录后再试。';
      case 403:
        return '没有权限' + (action ? '执行「' + action + '」' : '执行该操作') + '。';
      case 404:
        return '评论不存在或已被删除。';
      default:
        if (result.status >= 500) {
          return '服务端错误（HTTP ' + result.status + '），请稍后重试。';
        }
        return '操作失败（HTTP ' + result.status + '）。';
    }
  }

  // ---- Small UI helpers ---------------------------------------------------

  function clearNoticeTimer() {
    if (noticeTimer) {
      window.clearTimeout(noticeTimer);
      noticeTimer = 0;
    }
  }

  function notify(message, tone) {
    clearNoticeTimer();
    if (tone === 'ok' && window.CollabDocToast) {
      window.CollabDocToast.show(message, 'ok');
      messageEl.textContent = '';
      delete messageEl.dataset.tone;
      return;
    }
    messageEl.textContent = message || '';
    if (tone) {
      messageEl.dataset.tone = tone;
    } else {
      delete messageEl.dataset.tone;
    }
  }

  /** Shows "已添加评论" for ~3 seconds without it being cleared by a reload. */
  function notifyAdded() {
    notify('已添加评论', 'ok');
    noticeTimer = window.setTimeout(function () {
      noticeTimer = 0;
      if (messageEl.textContent === '已添加评论') {
        notify('', '');
      }
    }, 3000);
  }

  /** Clears stale load errors but keeps the transient add confirmation. */
  function clearMessageAfterLoad() {
    if (messageEl.textContent === '已添加评论') {
      return;
    }
    notify('', '');
  }

  function setFormEnabled(enabled) {
    input.disabled = !enabled;
    submitButton.disabled = !enabled;
  }

  function updateAnchorHint() {
    var anchor = getAnchor();
    if (anchor) {
      lastAnchor = anchor;
      anchorHintEl.textContent = '将评论添加到光标处';
      anchorHintEl.dataset.state = 'ready';
      return;
    }
    if (lastAnchor) {
      anchorHintEl.textContent = '将评论添加到上次光标处';
      anchorHintEl.dataset.state = 'ready';
      return;
    }
    anchorHintEl.dataset.state = 'idle';
    if (!loggedIn) {
      anchorHintEl.textContent = '请先登录后再评论';
    } else if (!currentDocId) {
      anchorHintEl.textContent = '请先打开文档';
    } else if (currentRole === 'VIEWER') {
      anchorHintEl.textContent = '只读权限，可查看评论';
    } else {
      anchorHintEl.textContent = '在正文中放置光标后即可评论';
    }
  }

  function pad2(value) {
    return value < 10 ? '0' + value : String(value);
  }

  function timeValue(iso) {
    var parsed = Date.parse(iso);
    return isNaN(parsed) ? 0 : parsed;
  }

  function relativeTime(iso) {
    var parsed = Date.parse(iso);
    if (isNaN(parsed)) return '';
    var now = Date.now();
    var diff = now - parsed;
    if (diff < 0) diff = 0;
    var minute = 60000, hour = 3600000, day = 86400000;
    if (diff < minute) return '刚刚';
    if (diff < hour) return Math.floor(diff / minute) + ' 分钟前';
    if (diff < day) return Math.floor(diff / hour) + ' 小时前';
    if (diff < 7 * day) return Math.floor(diff / day) + ' 天前';
    return absoluteTime(iso);
  }

  function absoluteTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function emptyState(message, kind) {
    listEl.textContent = '';
    // WO-37b: no cards means no marks; drop any stale ones.
    sequenceById = {};
    scheduleAnchorLayout();
    if (kind !== 'empty') {
      var line = document.createElement('p');
      line.className = 'comments-empty';
      line.textContent = message;
      listEl.appendChild(line);
      return;
    }
    var box = document.createElement('div');
    box.className = 'comments-empty empty-state';
    var icon = document.createElement('span');
    icon.className = 'empty-state-icon';
    icon.setAttribute('aria-hidden', 'true');
    var title = document.createElement('p');
    title.className = 'empty-state-title';
    title.textContent = message;
    var desc = document.createElement('p');
    desc.className = 'empty-state-desc';
    desc.textContent = emptyDescription(message);
    box.appendChild(icon);
    box.appendChild(title);
    box.appendChild(desc);
    listEl.appendChild(box);
  }

  function emptyDescription(message) {
    if (message === '暂无未解决的评论') return '所有评论都已解决。';
    if (message === '暂无已解决的评论') return '解决一条评论后会出现在这里。';
    return '把光标放在正文里，就能为那段文字添加第一条评论。';
  }

  // ---- Filtering / thread building ---------------------------------------

  function filterMode() {
    var value = filterSelect.value;
    return value === 'open' || value === 'resolved' ? value : 'all';
  }

  function matchesFilter(comment) {
    var mode = filterMode();
    if (mode === 'open') {
      return comment.resolved !== true;
    }
    if (mode === 'resolved') {
      return comment.resolved === true;
    }
    return true;
  }

  function isComment(value) {
    return value && typeof value === 'object' &&
      value.id !== null && value.id !== undefined &&
      typeof value.content === 'string';
  }

  /**
   * Splits the flat list into roots (parentId null or pointing at a comment
   * that is not in the list) and a parent-id -> replies map.  Replies are
   * ordered oldest first so the conversation reads top to bottom.
   */
  function indexComments() {
    var byId = {};
    var roots = [];
    var children = {};

    comments.forEach(function (comment) {
      if (!isComment(comment)) {
        return;
      }
      byId[String(comment.id)] = comment;
    });

    comments.forEach(function (comment) {
      if (!isComment(comment)) {
        return;
      }
      var parentId = comment.parentId;
      if (parentId === null || parentId === undefined ||
          !byId[String(parentId)]) {
        roots.push(comment);
        return;
      }
      var key = String(parentId);
      if (!children[key]) {
        children[key] = [];
      }
      children[key].push(comment);
    });

    Object.keys(children).forEach(function (key) {
      children[key].sort(function (a, b) {
        return timeValue(a.createdAt) - timeValue(b.createdAt);
      });
    });

    return { roots: roots, children: children };
  }

  function collectDescendants(comment, children, out, seen) {
    var replies = children[String(comment.id)] || [];
    replies.forEach(function (reply) {
      var key = String(reply.id);
      if (seen[key]) {
        return;
      }
      seen[key] = true;
      out.push(reply);
      collectDescendants(reply, children, out, seen);
    });
  }

  function threadMatches(root, children) {
    if (matchesFilter(root)) {
      return true;
    }
    var descendants = [];
    var seen = {};
    seen[String(root.id)] = true;
    collectDescendants(root, children, descendants, seen);
    return descendants.some(matchesFilter);
  }

  // ---- Rendering ----------------------------------------------------------

  function badge(text, variant) {
    var span = document.createElement('span');
    span.className = 'comment-badge comment-badge-' + variant;
    span.textContent = text;
    return span;
  }

  function actionButton(label, handler, variant) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'comment-action' +
      (variant ? ' comment-action-' + variant : '');
    button.textContent = label;
    // WO-22: the whole comment row flashes its anchor on click, so an action
    // button must not also trigger that (回复/解决/删除 stay independent).
    button.addEventListener('click', function (event) {
      event.stopPropagation();
    });
    button.addEventListener('click', handler);
    return button;
  }

  /**
   * WO-22: asks editor.js to flash the comment's stored CharId anchor.  The
   * bridge returns false when the anchor is orphaned or not visible in this
   * replica, so a short fallback message is shown instead.
   */
  function focusCommentAnchor(comment) {
    var bridge = window.CollabDocBridge;
    var flashed = false;
    if (bridge && typeof bridge.flashAnchor === 'function') {
      try {
        flashed = bridge.flashAnchor({
          lamport: comment.anchorLamport,
          siteId: comment.anchorSiteId
        }, comment.orphaned === true) === true;
      } catch (error) {
        flashed = false;
      }
    }
    if (flashed) {
      return;
    }
    notify(comment.orphaned === true
      ? '原文已删除，无法定位'
      : '该位置不在当前文档中', 'error');
  }

  // ---- Inline anchor marks (WO-37b) ---------------------------------------

  function scheduleAnchorLayout() {
    if (anchorFrame) return;
    anchorFrame = window.requestAnimationFrame(function () {
      anchorFrame = 0;
      layoutAnchorMarks();
    });
  }

  function layoutAnchorMarks() {
    if (!anchorLayer) return;
    anchorLayer.textContent = '';
    var bridge = window.CollabDocBridge;
    if (!bridge || typeof bridge.getAnchorRect !== 'function') return;
    if (!loggedIn || !currentDocId || loadedDocId !== currentDocId) return;

    // Only unresolved ROOT comments get a mark; replies belong to the thread.
    var roots = comments.filter(function (c) {
      return isComment(c) && !c.parentId && c.resolved !== true &&
        c.orphaned !== true;
    });

    roots.forEach(function (comment) {
      var seq = sequenceById[String(comment.id)];
      if (!seq) return;
      var rect = null;
      try {
        rect = bridge.getAnchorRect({
          lamport: comment.anchorLamport,
          siteId: comment.anchorSiteId
        });
      } catch (error) {
        rect = null;
      }
      if (!rect) return;

      var mark = document.createElement('span');
      mark.className = 'anchor-mark';
      mark.style.left = rect.left + 'px';
      mark.style.top = rect.top + 'px';
      mark.style.height = rect.height + 'px';

      var pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'anchor-pin';
      pin.textContent = String(seq);
      pin.setAttribute('aria-label', '定位第 ' + seq + ' 条评论');
      pin.style.left = (rect.edge + 8) + 'px';
      pin.style.top = rect.top + 'px';
      pin.addEventListener('click', function (event) {
        event.stopPropagation();
        revealComment(comment);
      });

      anchorLayer.appendChild(mark);
      anchorLayer.appendChild(pin);
    });
  }

  /** Opens the comments tab, scrolls the card into view, flashes the anchor. */
  function revealComment(comment) {
    var tab = document.getElementById('rail-tab-comments');
    if (tab && tab.getAttribute('aria-selected') !== 'true') tab.click();
    var card = listEl.querySelector(
      '[data-comment-id="' + String(comment.id) + '"]');
    if (card) {
      card.scrollIntoView({ block: 'center', behavior: 'smooth' });
      card.classList.add('is-highlighted');
      window.setTimeout(function () {
        card.classList.remove('is-highlighted');
      }, 1200);
    }
    focusCommentAnchor(comment);
  }

  var PREVIEW_CHARS = 24;
  var PREVIEW_ORPHANED = '（原文已删除）';

  /**
   * WO-24: one snapshot of the editor text + visible CharId list per render
   * pass.  A missing bridge (or any bridge failure) just yields no ids.
   */
  function anchorSnapshot() {
    var snapshot = { ids: null, text: '' };
    try {
      var bridge = window.CollabDocBridge;
      // WO-STYLE-PHASE3: editorPlainText() includes the implicit '\n' between
      // paragraph blocks, so anchor indices line up with getVisibleIds().
      if (bridge && typeof bridge.getPlainText === 'function') {
        snapshot.text = String(bridge.getPlainText() || '');
      } else {
        snapshot.text = editorEl ? String(editorEl.textContent || '') : '';
      }
      if (bridge && typeof bridge.getVisibleIds === 'function') {
        var ids = bridge.getVisibleIds();
        if (Array.isArray(ids)) {
          snapshot.ids = ids;
        }
      }
    } catch (error) {
      snapshot.ids = null;
    }
    return snapshot;
  }

  /**
   * WO-24: the last 24 characters of document text before the comment anchor,
   * whitespace collapsed, with an ellipsis when shortened or when more text
   * follows the anchor.  Orphaned / unresolvable anchors fall back to a label.
   */
  function previewBeforeAnchor(comment, snapshot) {
    if (!comment || comment.orphaned === true) {
      return PREVIEW_ORPHANED;
    }
    var lamport = comment.anchorLamport;
    var siteId = comment.anchorSiteId;
    var ids = snapshot && snapshot.ids;
    if (typeof lamport !== 'number' || typeof siteId !== 'string' || !ids) {
      return PREVIEW_ORPHANED;
    }

    var anchorIndex = -1;
    for (var i = 0; i < ids.length; i += 1) {
      var id = ids[i];
      if (id && id.lamport === lamport && id.siteId === siteId) {
        anchorIndex = i;
        break;
      }
    }
    if (anchorIndex < 0) {
      return PREVIEW_ORPHANED;
    }

    var text = typeof snapshot.text === 'string' ? snapshot.text : '';
    var before = text.slice(0, anchorIndex);
    var truncated = before.length > PREVIEW_CHARS;
    var tail = truncated ? before.slice(-PREVIEW_CHARS) : before;
    var cleaned = tail.replace(/\s+/g, ' ').trim();
    var hasAfter = anchorIndex < text.length;
    if (!cleaned) {
      return (hasAfter || truncated) ? '…' : PREVIEW_ORPHANED;
    }
    return (truncated || hasAfter) ? cleaned + '…' : cleaned;
  }

  function renderComment(comment, context, depth, sequence) {
    var article = document.createElement('article');
    article.className = 'comment';
    article.dataset.commentId = String(comment.id);
    if (comment.resolved === true) {
      article.dataset.resolved = 'true';
    }
    if (comment.orphaned === true) {
      article.dataset.orphaned = 'true';
    }

    // WO-22: clicking the comment row points the editor at its anchor.
    article.addEventListener('click', function (event) {
      var target = event.target;
      if (target && target.closest &&
          target.closest('.comment-actions, .comment-reply-form')) {
        return;
      }
      focusCommentAnchor(comment);
    });

    var head = document.createElement('div');
    head.className = 'comment-head';

    var time = document.createElement('time');
    time.className = 'comment-time';
    if (comment.createdAt) {
      time.dateTime = String(comment.createdAt);
      time.title = absoluteTime(comment.createdAt);
    }
    time.textContent = relativeTime(comment.createdAt);
    head.appendChild(time);

    // WO-24: location title — "#<n>" plus the text just before the anchor.
    var preview = previewBeforeAnchor(comment, context.snapshot);
    var title = document.createElement('div');
    title.className = 'comment-title';
    title.title = preview;

    var seq = document.createElement('span');
    seq.className = 'comment-title-seq';
    seq.textContent = '#' + sequence;
    title.appendChild(seq);

    title.appendChild(document.createTextNode('  '));

    // WO-24: if the server says the anchor is alive but we could not map it
    // yet, the replica is still syncing.  Flag it so the caller retries.
    if (preview === PREVIEW_ORPHANED && comment.orphaned !== true &&
        context.retryState) {
      context.retryState.needed = true;
    }
    var previewEl = document.createElement('span');
    previewEl.className = 'comment-title-preview';
    previewEl.textContent = preview;
    title.appendChild(previewEl);

    head.insertBefore(title, time);
    article.appendChild(head);

    // P8: the row itself is focusable so the anchor can be reached from the
    // keyboard.  role="group" (not "button") because the row contains real
    // buttons - a button role here would nest interactive controls.
    article.tabIndex = 0;
    article.setAttribute('role', 'group');
    article.setAttribute(
      'aria-label', '评论 #' + sequence + '：' + (preview || '原文已删除'));
    article.addEventListener('keydown', function (event) {
      if (event.target !== article) return;
      if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') {
        return;
      }
      event.preventDefault();
      focusCommentAnchor(comment);
    });

    // WO-30: body reads "<author>：<content>" so the author stays visible
    // on the card while the title above remains the anchor-location label.
    var body = document.createElement('p');
    body.className = 'comment-body';
    var authorName = comment.author || '未知用户';
    var bodyText = comment.content || '';
    body.textContent = authorName + '\uff1a' + bodyText;
    article.appendChild(body);

    var meta = document.createElement('div');
    meta.className = 'comment-meta';
    if (comment.orphaned === true) {
      meta.appendChild(badge('原文已删除', 'orphan'));
    }
    if (comment.resolved === true) {
      meta.appendChild(badge('已解决', 'resolved'));
    }
    if (meta.childNodes.length) {
      article.appendChild(meta);
    }

    var actions = document.createElement('div');
    actions.className = 'comment-actions';
    if (canReply()) {
      actions.appendChild(actionButton('回复', function () {
        toggleReply(article, comment);
      }));
    }
    if (canModerate(comment)) {
      actions.appendChild(actionButton(
        comment.resolved === true ? '取消解决' : '解决',
        function () {
          resolveComment(comment);
        }, 'resolve'));
      actions.appendChild(actionButton('删除', function () {
        deleteComment(comment);
      }, 'danger'));
    }
    if (actions.childNodes.length) {
      article.appendChild(actions);
    }

    if (depth < 20) {
      var replies = context.children[String(comment.id)] || [];
      if (replies.length) {
        var repliesEl = document.createElement('div');
        repliesEl.className = 'comment-replies';
        replies.forEach(function (reply) {
          var key = String(reply.id);
          if (context.seen[key]) {
            return;
          }
          context.seen[key] = true;
          context.counter.value += 1;
          repliesEl.appendChild(
            renderComment(reply, context, depth + 1, context.counter.value));
        });
        if (repliesEl.childNodes.length) {
          article.appendChild(repliesEl);
        }
      }
    }

    return article;
  }

  function renderComments() {
    listEl.textContent = '';
    sequenceById = {};

    if (!loggedIn || !currentDocId) {
      emptyState('请先登录并打开文档后查看评论。');
      return;
    }
    if (loadedDocId !== currentDocId) {
      emptyState('正在加载评论…');
      return;
    }

    var index = indexComments();
    var visibleRoots = index.roots.filter(function (root) {
      return threadMatches(root, index.children);
    });

    if (!visibleRoots.length) {
      var mode = filterMode();
      if (!comments.length) {
        emptyState('还没有评论', 'empty');
      } else if (mode === 'open') {
        emptyState('还没有未解决的评论', 'empty');
      } else if (mode === 'resolved') {
        emptyState('还没有已解决的评论', 'empty');
      } else {
        emptyState('还没有评论', 'empty');
      }
      return;
    }

    // WO-24: the sequence counter spans every visible root and its replies,
    // and the anchor snapshot is shared by the whole render pass.
    var counter = { value: 0 };
    var snapshot = anchorSnapshot();
    var retryState = { needed: false };

    visibleRoots.forEach(function (root) {
      var thread = document.createElement('div');
      thread.className = 'comment-thread';
      var context = {
        children: index.children,
        seen: {},
        counter: counter,
        snapshot: snapshot,
        retryState: retryState
      };
      context.seen[String(root.id)] = true;
      counter.value += 1;
      sequenceById[String(root.id)] = counter.value;
      thread.appendChild(renderComment(root, context, 0, counter.value));
      listEl.appendChild(thread);
    });

    // WO-24: on a fresh load the comment HTTP response can arrive before the
    // CRDT replica syncs, so every preview would wrongly read "original
    // deleted".  Retry a few times as the replica fills in.
    schedulePreviewRetry(retryState);

    // WO-37b: marks mirror the cards that were just rendered.
    scheduleAnchorLayout();
  }

  /**
   * WO-24: if any title fell back to "original deleted" while the server says
   * the anchor is alive, the local replica was still syncing.  Re-render a few
   * times until it catches up, so the preview is accurate.
   */
  function schedulePreviewRetry(retryState) {
    if (previewRetryTimer) {
      window.clearTimeout(previewRetryTimer);
      previewRetryTimer = 0;
    }
    if (!retryState || !retryState.needed) {
      return;
    }
    var tries = 0;
    function retry() {
      previewRetryTimer = 0;
      tries += 1;
      renderComments();
      // renderComments schedules the next retry only if a mismatch remains.
      if (tries >= 16) {
        return;
      }
    }
    previewRetryTimer = window.setTimeout(retry, 300);
  }

  // ---- Loading ------------------------------------------------------------

  function loadComments() {
    if (!loggedIn || !currentDocId) {
      return;
    }
    var doc = currentDocId;
    var sequence = ++loadSeq;

    if (loadedDocId !== doc) {
      comments = [];
      emptyState('正在加载评论…');
    }

    request('GET', '?resolved=all').then(function (result) {
      if (sequence !== loadSeq || doc !== currentDocId) {
        return;
      }
      if (!result.ok) {
        comments = [];
        loadedDocId = null;
        if (result.status === 401) {
          notify('登录已过期，请重新登录后再查看评论。', 'error');
          emptyState('请重新登录后查看评论。');
        } else if (result.status === 403) {
          notify('无权查看该文档的评论。', 'error');
          emptyState('无权查看该文档的评论。');
        } else {
          notify(describeFailure(result, '读取评论'), 'error');
          emptyState('评论加载失败，请稍后重试。');
        }
        return;
      }

      var data = Array.isArray(result.data) ? result.data : [];
      comments = data.filter(isComment);
      loadedDocId = doc;
      clearMessageAfterLoad();
      var scrollTop = listEl.scrollTop;
      renderComments();
      lastPreviewSignature = previewSignature();
      listEl.scrollTop = scrollTop;
    });
  }

  // ---- Actions ------------------------------------------------------------

  function replaceComment(updated) {
    for (var i = 0; i < comments.length; i += 1) {
      if (String(comments[i].id) === String(updated.id)) {
        comments[i] = Object.assign({}, comments[i], updated);
        return;
      }
    }
    comments.push(updated);
  }

  function findDirectChild(parent, className) {
    for (var i = 0; i < parent.children.length; i += 1) {
      if (parent.children[i].classList.contains(className)) {
        return parent.children[i];
      }
    }
    return null;
  }

  function toggleReply(article, comment) {
    var existing = findDirectChild(article, 'comment-reply-form');
    if (existing) {
      existing.hidden = !existing.hidden;
      if (!existing.hidden) {
        var field = existing.querySelector('textarea');
        if (field) {
          field.focus();
        }
      }
      return;
    }

    var replyForm = document.createElement('form');
    replyForm.className = 'comment-reply-form';
    replyForm.noValidate = true;

    var field = document.createElement('textarea');
    field.className = 'comment-input comment-reply-input';
    field.rows = 2;
    field.maxLength = MAX_LENGTH;
    field.spellcheck = false;
    field.placeholder = '回复 ' + (comment.author || '该评论') + '…';

    var replyActions = document.createElement('div');
    replyActions.className = 'comment-reply-actions';

    var sendButton = document.createElement('button');
    sendButton.type = 'submit';
    sendButton.className = 'comment-action comment-action-primary';
    sendButton.textContent = '发送';

    var cancelButton = document.createElement('button');
    cancelButton.type = 'button';
    cancelButton.className = 'comment-action';
    cancelButton.textContent = '取消';
    cancelButton.addEventListener('click', function () {
      replyForm.remove();
    });

    replyActions.appendChild(sendButton);
    replyActions.appendChild(cancelButton);
    replyForm.appendChild(field);
    replyForm.appendChild(replyActions);

    replyForm.addEventListener('submit', function (event) {
      event.preventDefault();
      var content = field.value.trim();
      if (!content) {
        notify('请输入回复内容。', 'error');
        field.focus();
        return;
      }
      if (!canReply()) {
        notify('当前权限无法回复评论。', 'error');
        return;
      }
      sendButton.disabled = true;
      notify('', '');
      request('POST', '', {
        content: content,
        anchorLamport: comment.anchorLamport,
        anchorSiteId: comment.anchorSiteId,
        parentId: comment.id
      }).then(function (result) {
        sendButton.disabled = false;
        if (!result.ok) {
          notify(describeFailure(result, '回复'), 'error');
          return;
        }
        replyForm.remove();
        notify('已回复', 'ok');
        loadComments();
      });
    });

    // Keep the form above any nested replies.
    var repliesEl = findDirectChild(article, 'comment-replies');
    if (repliesEl) {
      article.insertBefore(replyForm, repliesEl);
    } else {
      article.appendChild(replyForm);
    }
    field.focus();
  }

  function resolveComment(comment) {
    var nextResolved = comment.resolved !== true;
    request('POST', '/' + encodeURIComponent(comment.id) + '/resolve',
      { resolved: nextResolved }).then(function (result) {
      if (!result.ok) {
        notify(describeFailure(result,
          nextResolved ? '标记已解决' : '取消解决'), 'error');
        return;
      }
      var updated = result.data;
      if (updated && typeof updated === 'object' &&
          updated.id !== null && updated.id !== undefined) {
        replaceComment(updated);
      } else {
        comment.resolved = nextResolved;
      }
      notify(nextResolved ? '已标记为已解决' : '已取消解决', 'ok');
      renderComments();
    });
  }

  function deleteComment(comment) {
    var confirmed = window.confirm('确定要删除这条评论吗？它的回复也会一并删除。');
    if (!confirmed) {
      return;
    }
    request('DELETE', '/' + encodeURIComponent(comment.id)).then(function (result) {
      if (!result.ok) {
        notify(describeFailure(result, '删除'), 'error');
        return;
      }
      notify('已删除评论', 'ok');
      loadComments();
    });
  }

  // ---- Session sync -------------------------------------------------------

  /** WO-24: changes only when the visible text/CharIds actually change. */
  function previewSignature() {
    try {
      var ids = window.CollabDocBridge &&
        typeof window.CollabDocBridge.getVisibleIds === 'function'
        ? window.CollabDocBridge.getVisibleIds() : null;
      var text = editorEl ? String(editorEl.textContent || '') : '';
      return (ids ? ids.length : 0) + '|' + text.length;
    } catch (error) {
      return '0|0';
    }
  }

  function applySession() {
    var session = readSession();

    var docId = typeof session.docId === 'string' ? session.docId : '';
    var role = typeof session.role === 'string' && session.role
      ? session.role
      : null;
    var username = typeof session.username === 'string' ? session.username : '';
    var isLoggedIn = session.loggedIn === true || Boolean(token());

    var changed = docId !== currentDocId || role !== currentRole ||
      username !== currentUsername || isLoggedIn !== loggedIn;
    var docChanged = docId !== currentDocId;

    currentDocId = docId;
    currentRole = role;
    currentUsername = username;
    loggedIn = isLoggedIn;

    // The cached anchor belongs to the previous document (or session).
    if (docChanged || !isLoggedIn) {
      lastAnchor = null;
      lastPreviewSignature = '';
    }

    setFormEnabled(canReply());
    updateAnchorHint();

    if (!loggedIn || !currentDocId) {
      comments = [];
      loadedDocId = null;
      lastSignature = '';
      loadSeq += 1;
      if (!loggedIn) {
        emptyState('请先登录并打开文档后查看评论。');
        notify('', '');
      } else {
        emptyState('请先打开文档后查看评论。');
      }
      return;
    }

    if (!changed) {
      // WO-24: titles depend on the editor replica, which may still be empty
      // when comments first load.  Re-render (no HTTP) once it becomes ready.
      var previewSig = previewSignature();
      if (loadedDocId === currentDocId && previewSig !== lastPreviewSignature) {
        lastPreviewSignature = previewSig;
        renderComments();
      }
      return;
    }

    var signature = currentDocId + '|' + (currentRole || '') + '|' +
      (loggedIn ? '1' : '0');
    if (signature === lastSignature) {
      return;
    }
    lastSignature = signature;
    loadComments();
  }

  // ---- Editor-change refresh ----------------------------------------------

  /** True while the caret/focus is in an input inside the comments panel. */
  function typingInPanel() {
    var active = document.activeElement;
    if (!active) {
      return false;
    }
    var tag = active.tagName;
    if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
      return false;
    }
    return panel.contains(active);
  }

  function refreshFromEditor() {
    refreshTimer = 0;
    if (!loggedIn || !currentDocId) {
      return;
    }
    // Never yank the list out from under someone typing a comment/reply; a
    // later edit (or reload) will pick the new orphaned state up.
    if (typingInPanel()) {
      return;
    }
    loadComments();
  }

  function scheduleEditorRefresh() {
    if (refreshTimer) {
      window.clearTimeout(refreshTimer);
    }
    refreshTimer = window.setTimeout(refreshFromEditor, 1000);
  }

  // ---- Wiring -------------------------------------------------------------

  filterSelect.addEventListener('change', renderComments);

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

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (busy) {
      notify('正在提交评论，请稍候…');
      return;
    }
    if (!loggedIn || !currentDocId) {
      notify('请先登录并打开文档。', 'error');
      return;
    }
    if (!canWrite()) {
      notify('当前权限无法添加评论。', 'error');
      return;
    }

    var content = input.value.trim();
    if (!content) {
      notify('请输入评论内容。', 'error');
      input.focus();
      return;
    }

    var anchor = getAnchor() || lastAnchor;
    if (!anchor) {
      notify('请先在文档中把光标放到要评论的位置', 'error');
      return;
    }

    busy = true;
    submitButton.disabled = true;
    submitButton.setAttribute('aria-busy', 'true');
    submitButton.textContent = '添加中…';
    notify('', '');

    request('POST', '', {
      content: content,
      anchorLamport: anchor.lamport,
      anchorSiteId: anchor.siteId
    }).then(function (result) {
      busy = false;
      submitButton.disabled = !canReply();
      submitButton.setAttribute('aria-busy', 'false');
      submitButton.textContent = '添加评论';
      if (!result.ok) {
        notify(describeFailure(result, '添加评论'), 'error');
        return;
      }
      input.value = '';
      notifyAdded();
      loadComments();
    });
  });

  document.addEventListener('selectionchange', updateAnchorHint);
  if (editorEl) {
    editorEl.addEventListener('input', function () {
      updateAnchorHint();
      // Orphaned state is derived server-side, so re-fetch after edits.
      scheduleEditorRefresh();
    });
  }

  // WO-37b: keep the inline marks aligned with the text as it reflows.  No
  // polling: input, DOM mutations and resize all coalesce into one rAF pass.
  var anchorEditorEl = document.getElementById('editor');
  if (anchorEditorEl) {
    anchorEditorEl.addEventListener('input', scheduleAnchorLayout);
    var anchorObserver = new MutationObserver(function () {
      scheduleAnchorLayout();
    });
    anchorObserver.observe(anchorEditorEl, {
      childList: true,
      characterData: true,
      subtree: true
    });
  }
  window.addEventListener('resize', scheduleAnchorLayout);

  window.addEventListener(STATE_EVENT, applySession);

  // editor.js has already booted by the time this script runs, so seed the
  // panel from the bridge instead of waiting for the next state event.
  applySession();
})();
