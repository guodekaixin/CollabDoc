/**
 * Version history panel for CollabDoc (WO-18).
 *
 * Talks to the existing version backend:
 *   GET    /api/docs/{docId}/versions
 *   POST   /api/docs/{docId}/versions                  {"label":"..."}
 *   GET    /api/docs/{docId}/versions/diff?from=N&to=current|M
 *   POST   /api/docs/{docId}/versions/{N}/restore      {"checkpoint":true|false}
 *   DELETE /api/docs/{docId}/versions/{N}              (OWNER only)
 *
 * The current session comes from window.CollabDocBridge.getSession(), which
 * editor.js exposes.  State changes arrive as a `<app>:state` CustomEvent
 * dispatched at the end of editor.js updateDocUi().  Restoring appends
 * operations to the live room, so the editor updates through the existing
 * WebSocket path; this file never touches #editor or the CRDT.
 */
(function () {
  'use strict';

  var TOKEN_KEY = 'collabdoc.token';
  var STATE_EVENT = 'collabdoc:state';

  var panel = document.getElementById('history-panel');
  var countEl = document.getElementById('history-count');
  var form = document.getElementById('version-form');
  var labelInput = document.getElementById('version-label');
  var createButton = document.getElementById('version-create');
  var listEl = document.getElementById('version-list');
  var messageEl = document.getElementById('version-message');
  var diffPanel = document.getElementById('history-diff');
  var diffBack = document.getElementById('history-diff-back');
  var diffTitle = document.getElementById('history-diff-title');
  var toSelect = document.getElementById('history-to');
  var diffClose = document.getElementById('history-diff-close');
  var diffBody = document.getElementById('history-diff-body');
  var restoreButton = document.getElementById('version-restore');
  var restoreConfirmArea = document.getElementById('restore-confirm-area');
  var restoreCheckpoint = document.getElementById('restore-checkpoint');
  var restoreConfirm = document.getElementById('restore-confirm');
  var restoreCancel = document.getElementById('restore-cancel');
  // WO-24: translucent full-screen layer behind the restore modal.  It is
  // optional so an older index.html without the backdrop still works.
  var restoreBackdrop = document.getElementById('restore-modal-backdrop');

  // A missing element must not break the rest of the page.
  if (!panel || !countEl || !form || !labelInput || !createButton ||
      !listEl || !messageEl || !diffPanel || !diffTitle || !toSelect ||
      !diffClose || !diffBody || !restoreButton || !restoreConfirmArea ||
      !restoreCheckpoint || !restoreConfirm || !restoreCancel) {
    return;
  }

  // ---- Session state ------------------------------------------------------

  var loggedIn = false;
  var currentDocId = '';
  var currentRole = null;
  var currentUsername = '';

  var versions = [];          // newest first
  var loadedDocId = null;     // document the cached `versions` belong to
  var listError = '';         // last list failure, rendered as the empty state
  var loadSeq = 0;            // guards against out-of-order list responses
  var diffSeq = 0;            // guards against out-of-order diff responses
  var lastSignature = '';     // debounces duplicate state events
  var selectedVersionNo = null;
  var diffOpen = false;
  var creating = false;
  var restoring = false;
  var deletingVersionNo = null;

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

  function canWrite() {
    return currentRole === 'OWNER' || currentRole === 'EDITOR';
  }

  // ---- HTTP ---------------------------------------------------------------

  function endpoint(path) {
    return '/api/docs/' + encodeURIComponent(currentDocId) +
      '/versions' + (path || '');
  }

  function request(method, path, body) {
    var headers = {};
    var bearer = token();
    if (bearer) {
      headers['Authorization'] = 'Bearer ' + bearer;
    }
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

  function describeFailure(result) {
    if (result.network || result.status === 0) {
      return '网络错误，无法连接服务器，请稍后重试。';
    }
    if (result.status === 401) {
      return '登录已失效，请重新登录';
    }
    if (result.status === 403) {
      return '无权进行此操作';
    }
    if (result.status === 404) {
      return '版本不存在';
    }
    if (result.data && typeof result.data.error === 'string' && result.data.error) {
      return result.data.error;
    }
    return '操作失败（HTTP ' + result.status + '）。';
  }

  // ---- Small UI helpers ---------------------------------------------------

  function notify(message, tone) {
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

  function pad2(value) {
    return value < 10 ? '0' + value : String(value);
  }

  /** Local-time label for an ISO instant; empty string when unparseable. */
  function formatTime(iso) {
    var parsed = Date.parse(iso);
    if (isNaN(parsed)) {
      return '';
    }
    var date = new Date(parsed);
    var now = new Date();
    var hhmm = pad2(date.getHours()) + ':' + pad2(date.getMinutes());
    if (date.getFullYear() === now.getFullYear() &&
        date.getMonth() === now.getMonth() &&
        date.getDate() === now.getDate()) {
      return hhmm;
    }
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' +
      pad2(date.getDate()) + ' ' + hhmm;
  }

  function emptyList(message, kind) {
    listEl.textContent = '';
    if (kind !== 'empty') {
      var item = document.createElement('li');
      item.className = 'version-empty';
      item.textContent = message;
      listEl.appendChild(item);
      return;
    }
    var box = document.createElement('li');
    box.className = 'version-empty empty-state';
    var icon = document.createElement('span');
    icon.className = 'empty-state-icon';
    icon.setAttribute('aria-hidden', 'true');
    var title = document.createElement('p');
    title.className = 'empty-state-title';
    title.textContent = '暂无版本记录';
    var desc = document.createElement('p');
    desc.className = 'empty-state-desc';
    desc.textContent = '点击上方按钮保存当前内容为一个版本。';
    box.appendChild(icon);
    box.appendChild(title);
    box.appendChild(desc);
    listEl.appendChild(box);
  }

  function isVersion(value) {
    return value && typeof value === 'object' &&
      typeof value.versionNo === 'number';
  }

  function findVersion(versionNo) {
    for (var i = 0; i < versions.length; i += 1) {
      if (versions[i].versionNo === versionNo) {
        return versions[i];
      }
    }
    return null;
  }

  // ---- Permission UI ------------------------------------------------------

  function updatePermissions() {
    var ready = loggedIn && !!currentDocId;

    labelInput.disabled = !ready || creating;
    createButton.disabled = !ready || creating;

    restoreButton.disabled = !ready || restoring || !canWrite();
    restoreConfirm.disabled = !ready || restoring || !canWrite();

    if (!loggedIn) {
      restoreButton.title = '请先登录后再恢复版本';
    } else if (!currentDocId) {
      restoreButton.title = '请先打开文档后再恢复版本';
    } else if (currentRole === 'VIEWER') {
      restoreButton.title = '只读权限（VIEWER）无法恢复版本';
    } else if (!canWrite()) {
      restoreButton.title = '当前权限无法恢复版本，只有 OWNER 或 EDITOR 可以操作';
    } else {
      restoreButton.title = '恢复到此版本（可选择是否先保存当前内容为检查点）';
    }
  }

  // P8: the confirm modal is a real dialog for keyboard users - the page behind
  // it goes inert, Tab cycles inside, and closing hands focus back.
  var restoreReturnFocus = null;

  function restoreBackgroundNodes() {
    return [document.querySelector('.app-shell'), document.querySelector('.app-header')];
  }

  function setRestoreBackgroundInert(on) {
    // R1: the auth gate also owns inert on these nodes. Closing the restore
    // modal must not hand keyboard access back to a workspace that is still
    // behind the signed-out gate, so a gate lock keeps them inert.
    var gateLocked = document.documentElement.classList.contains('auth-locked');
    restoreBackgroundNodes().forEach(function (node) {
      if (node) node.inert = on || gateLocked;
    });
  }

  function restoreFocusables() {
    var nodes = restoreConfirmArea.querySelectorAll(
      'button, input, select, textarea, [tabindex]:not([tabindex="-1"])');
    return Array.prototype.filter.call(nodes, function (node) {
      return !node.disabled && node.offsetParent !== null;
    });
  }

  function showRestoreConfirm() {
    restoreReturnFocus = document.activeElement;
    restoreConfirmArea.hidden = false;
    if (restoreBackdrop) {
      restoreBackdrop.hidden = false;
    }
    setRestoreBackgroundInert(true);
  }

  function hideRestoreConfirm() {
    var wasOpen = !restoreConfirmArea.hidden;
    restoreConfirmArea.hidden = true;
    if (restoreBackdrop) {
      restoreBackdrop.hidden = true;
    }
    setRestoreBackgroundInert(false);
    var target = restoreReturnFocus;
    restoreReturnFocus = null;
    if (wasOpen && target && target.focus && document.contains(target)) {
      target.focus();
    }
  }

  function onRestoreKeydown(event) {
    if (restoreConfirmArea.hidden) return;
    if (event.key === 'Escape' || event.key === 'Esc') {
      hideRestoreConfirm();
      return;
    }
    if (event.key !== 'Tab') return;
    var items = restoreFocusables();
    if (!items.length) return;
    var first = items[0];
    var last = items[items.length - 1];
    if (event.shiftKey) {
      if (document.activeElement === first || !restoreConfirmArea.contains(document.activeElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last ||
        !restoreConfirmArea.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  }

  // ---- Version list -------------------------------------------------------

  function renderList() {
    listEl.textContent = '';
    countEl.textContent = String(versions.length);

    if (!loggedIn) {
      countEl.textContent = '0';
      return;
    }
    if (!currentDocId) {
      emptyList('请先打开文档后查看版本历史。');
      return;
    }
    if (loadedDocId !== currentDocId) {
      emptyList('正在加载版本…');
      return;
    }
    if (listError) {
      emptyList(listError);
      return;
    }
    if (!versions.length) {
      emptyList('暂无版本记录', 'empty');
      return;
    }

    versions.forEach(function (version) {
      var item = document.createElement('li');

      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'version-item';
      button.dataset.versionNo = String(version.versionNo);
      if (version.versionNo === selectedVersionNo) {
        button.setAttribute('aria-current', 'true');
      }
      button.addEventListener('click', function () {
        selectVersion(version.versionNo);
      });

      var head = document.createElement('span');
      head.className = 'version-head';

      var no = document.createElement('span');
      no.className = 'version-no';
      no.textContent = 'v' + version.versionNo;
      head.appendChild(no);

      var title = document.createElement('span');
      title.className = 'version-title';
      title.textContent = version.label ? String(version.label) : '未命名';
      head.appendChild(title);

      var time = document.createElement('time');
      time.className = 'version-time';
      if (version.createdAt) {
        time.dateTime = String(version.createdAt);
      }
      time.textContent = formatTime(version.createdAt);
      head.appendChild(time);

      var preview = document.createElement('span');
      preview.className = 'version-preview';
      preview.textContent = version.preview ? String(version.preview) : '（空内容）';

      var meta = document.createElement('span');
      meta.className = 'version-meta';

      var author = document.createElement('span');
      author.className = 'version-author';
      author.textContent = version.createdBy
        ? String(version.createdBy)
        : '未知用户';
      meta.appendChild(author);

      var ops = document.createElement('span');
      ops.className = 'version-ops';
      ops.textContent = String(
        typeof version.opCount === 'number' ? version.opCount : 0) + ' 个操作';
      meta.appendChild(ops);

      button.appendChild(head);
      button.appendChild(preview);
      button.appendChild(meta);
      item.appendChild(button);

      // Only the OWNER may delete a saved version.
      if (currentRole === 'OWNER') {
        item.style.display = 'flex';
        item.style.alignItems = 'center';
        item.style.gap = '6px';
        button.style.flex = '1 1 auto';
        button.style.width = 'auto';

        var remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'comment-action comment-action-danger version-delete';
        remove.textContent = '删除';
        remove.title = '删除版本 v' + version.versionNo;
        remove.dataset.versionNo = String(version.versionNo);
        if (deletingVersionNo === version.versionNo) {
          remove.disabled = true;
        }
        remove.addEventListener('click', function () {
          deleteVersion(version.versionNo);
        });
        item.appendChild(remove);
      }

      listEl.appendChild(item);
    });
  }

  function deleteVersion(versionNo) {
    if (deletingVersionNo !== null || currentRole !== 'OWNER') {
      return;
    }
    var confirmed = window.confirm(
      '删除版本 v' + versionNo + '? 不影响文档内容和操作日志。');
    if (!confirmed) {
      return;
    }

    deletingVersionNo = versionNo;
    renderList();
    notify('', '');

    request('DELETE', '/' + encodeURIComponent(versionNo)).then(function (result) {
      deletingVersionNo = null;
      if (!result.ok) {
        renderList();
        notify(describeFailure(result), 'error');
        return;
      }

      if (selectedVersionNo === versionNo) {
        selectedVersionNo = null;
        closeDiff();
      }
      loadVersionList().then(function (ok) {
        if (ok) {
          notify('已删除 v' + versionNo, 'ok');
        }
      });
    });
  }

  function loadVersionList(quiet) {
    if (!loggedIn || !currentDocId) {
      return Promise.resolve(false);
    }
    var doc = currentDocId;
    var sequence = ++loadSeq;

    if (loadedDocId !== doc) {
      versions = [];
      listError = '';
      renderList();
    }

    return request('GET', '').then(function (result) {
      if (sequence !== loadSeq || doc !== currentDocId || !loggedIn) {
        return false;
      }
      if (!result.ok) {
        versions = [];
        loadedDocId = doc;
        listError = describeFailure(result);
        renderList();
        notify(listError, 'error');
        lastSignature = '';
        return false;
      }

      var data = Array.isArray(result.data) ? result.data : [];
      versions = data.filter(isVersion);
      // The server already sorts newest-first; keep that guarantee locally too.
      versions.sort(function (a, b) {
        return b.versionNo - a.versionNo;
      });
      loadedDocId = doc;
      listError = '';
      renderList();
      if (!quiet) {
        notify('', '');
      }
      updateDropdown();

      // A refresh (create/restore) must keep an open diff open.
      if (selectedVersionNo !== null && !findVersion(selectedVersionNo)) {
        selectedVersionNo = null;
        closeDiff();
      } else if (diffOpen && selectedVersionNo !== null) {
        loadDiff();
      }
      return true;
    });
  }

  // ---- Diff ---------------------------------------------------------------

  function updateDropdown() {
    var previous = toSelect.value;
    toSelect.textContent = '';

    var current = document.createElement('option');
    current.value = 'current';
    current.textContent = '当前';
    toSelect.appendChild(current);

    versions.forEach(function (version) {
      // Comparing a version with itself is not useful, so omit the selection.
      if (version.versionNo === selectedVersionNo) {
        return;
      }
      var option = document.createElement('option');
      option.value = String(version.versionNo);
      option.textContent = 'v' + version.versionNo +
        (version.label ? ' · ' + version.label : '');
      toSelect.appendChild(option);
    });

    var keep = previous && previous !== String(selectedVersionNo) &&
      Array.prototype.some.call(toSelect.options, function (option) {
        return option.value === previous;
      });
    toSelect.value = keep ? previous : 'current';
  }

  // R4: the diff is a nested sub-view of the history panel.  `diffOpen` stays
  // the single source of truth; every transition goes through this helper so
  // the diff, the create form, and the version list never disagree.
  function applyDiffView() {
    diffPanel.hidden = !diffOpen;
    form.hidden = diffOpen;
    listEl.hidden = diffOpen;
  }

  function selectVersion(versionNo) {
    var same = selectedVersionNo === versionNo;
    selectedVersionNo = versionNo;
    diffOpen = true;
    hideRestoreConfirm();

    renderList();
    updateDropdown();
    if (!same) {
      toSelect.value = 'current';
    }

    applyDiffView();
    loadDiff();
  }

  function closeDiff() {
    diffOpen = false;
    hideRestoreConfirm();
    diffBody.textContent = '';
    diffTitle.textContent = '版本对比';
    applyDiffView();
  }

  function diffMarker(type) {
    if (type === 'add') {
      return '+';
    }
    if (type === 'remove') {
      return '-';
    }
    return ' ';
  }

  function renderDiff(data) {
    var lines = data && Array.isArray(data.lines) ? data.lines : [];
    var additions = data && typeof data.additions === 'number'
      ? data.additions
      : 0;
    var deletions = data && typeof data.deletions === 'number'
      ? data.deletions
      : 0;

    var from = data && typeof data.from === 'number'
      ? data.from
      : selectedVersionNo;
    var toValue = toSelect.value || 'current';
    var toLabel = toValue === 'current' ? '当前' : 'v' + toValue;
    diffTitle.textContent = 'v' + from + ' → ' + toLabel +
      ' · +' + additions + ' / -' + deletions + ' 行';

    diffBody.textContent = '';
    if (!lines.length) {
      var empty = document.createElement('p');
      empty.className = 'diff-empty';
      empty.textContent = '两个版本内容相同。';
      diffBody.appendChild(empty);
      return;
    }

    var fragment = document.createDocumentFragment();
    lines.forEach(function (line) {
      if (!line || typeof line !== 'object') {
        return;
      }
      var type = line.type === 'add' || line.type === 'remove'
        ? line.type
        : 'equal';

      var row = document.createElement('div');
      row.className = 'diff-row diff-' + type;

      var marker = document.createElement('span');
      marker.className = 'diff-marker';
      marker.textContent = diffMarker(type);
      marker.setAttribute('aria-hidden', 'true');

      var text = document.createElement('span');
      text.className = 'diff-text';
      text.textContent = typeof line.text === 'string' ? line.text : '';

      row.appendChild(marker);
      row.appendChild(text);
      fragment.appendChild(row);
    });
    diffBody.appendChild(fragment);
  }

  function loadDiff() {
    if (!diffOpen || selectedVersionNo === null ||
        !loggedIn || !currentDocId) {
      return;
    }
    var from = selectedVersionNo;
    var to = toSelect.value || 'current';
    var doc = currentDocId;
    var sequence = ++diffSeq;

    diffTitle.textContent = '版本对比 v' + from;
    diffBody.textContent = '';
    var loading = document.createElement('p');
    loading.className = 'diff-empty';
    loading.textContent = '正在加载对比…';
    diffBody.appendChild(loading);

    request('GET', '/diff?from=' + encodeURIComponent(from) +
      '&to=' + encodeURIComponent(to)).then(function (result) {
      if (sequence !== diffSeq || doc !== currentDocId || !diffOpen ||
          selectedVersionNo !== from) {
        return;
      }
      if (!result.ok) {
        var message = describeFailure(result);
        diffBody.textContent = '';
        var error = document.createElement('p');
        error.className = 'diff-empty';
        error.textContent = message;
        diffBody.appendChild(error);
        diffTitle.textContent = '版本对比 v' + from;
        notify(message, 'error');
        return;
      }
      renderDiff(result.data);
      updatePermissions();
    });
  }

  // ---- Create -------------------------------------------------------------

  form.addEventListener('submit', function (event) {
    event.preventDefault();

    if (!loggedIn || !currentDocId) {
      notify('请先登录并打开文档。', 'error');
      return;
    }
    if (currentRole === 'VIEWER') {
      notify('无权进行此操作', 'error');
      return;
    }
    if (creating) {
      return;
    }

    creating = true;
    createButton.setAttribute('aria-busy', 'true');
    createButton.textContent = '保存中…';
    updatePermissions();
    notify('', '');

    var label = labelInput.value.trim();
    request('POST', '', { label: label || null }).then(function (result) {
      creating = false;
      createButton.setAttribute('aria-busy', 'false');
      createButton.textContent = '保存当前版本';
      updatePermissions();
      if (!result.ok) {
        notify(describeFailure(result), 'error');
        return;
      }

      labelInput.value = '';
      var versionNo = result.data && typeof result.data.versionNo === 'number'
        ? result.data.versionNo
        : null;
      notify(versionNo !== null ? '已保存 v' + versionNo : '已保存版本', 'ok');

      // The list refresh re-opens the current diff itself when one is open.
      loadVersionList(true);
    });
  });

  // ---- Restore ------------------------------------------------------------

  restoreButton.addEventListener('click', function () {
    if (selectedVersionNo === null) {
      return;
    }
    if (!loggedIn || !currentDocId) {
      notify('请先登录并打开文档。', 'error');
      return;
    }
    if (!canWrite()) {
      notify('无权进行此操作', 'error');
      return;
    }

    // Modal confirm, so the user can decide about the checkpoint.
    restoreCheckpoint.checked = false;
    showRestoreConfirm();
    restoreConfirm.disabled = !canWrite() || restoring;
    restoreConfirm.focus();
  });

  restoreCancel.addEventListener('click', function () {
    hideRestoreConfirm();
  });

  // Clicking the translucent backdrop behaves exactly like Cancel.
  if (restoreBackdrop) {
    restoreBackdrop.addEventListener('click', function () {
      hideRestoreConfirm();
    });
  }

  // Escape closes the modal while it is open; Tab stays inside it.
  document.addEventListener('keydown', onRestoreKeydown);

  restoreConfirm.addEventListener('click', function () {
    if (selectedVersionNo === null || restoring) {
      return;
    }
    if (!loggedIn || !currentDocId || !canWrite()) {
      hideRestoreConfirm();
      notify('无权进行此操作', 'error');
      return;
    }

    var versionNo = selectedVersionNo;
    var checkpoint = Boolean(restoreCheckpoint.checked);
    hideRestoreConfirm();

    restoring = true;
    updatePermissions();
    notify('', '');

    request('POST', '/' + encodeURIComponent(versionNo) + '/restore',
      { checkpoint: checkpoint })
      .then(function (result) {
        restoring = false;
        updatePermissions();
        if (!result.ok) {
          notify(describeFailure(result), 'error');
          return;
        }

        var data = result.data || {};
        var restored = typeof data.restoredVersionNo === 'number'
          ? data.restoredVersionNo
          : versionNo;
        var appended = typeof data.appendedOperations === 'number'
          ? data.appendedOperations
          : 0;
        var newVersionNo = typeof data.newVersionNo === 'number'
          ? data.newVersionNo
          : 0;

        var message = '已恢复 v' + restored + '，追加 ' + appended + ' 个操作';
        if (newVersionNo === 0) {
          message += '（未创建检查点）';
        } else {
          message += '，检查点 v' + newVersionNo + '（可再次恢复以撤销）';
        }
        notify(message, 'ok');

        // The editor updates itself through the room broadcast; only refresh
        // our list.  An open diff is re-loaded by loadVersionList().
        loadVersionList(true);
      });
  });

  // ---- Wiring -------------------------------------------------------------

  toSelect.addEventListener('change', function () {
    if (diffOpen) {
      loadDiff();
    }
  });

  diffClose.addEventListener('click', function () {
    // Keep the selected row highlighted so clicking it again reopens the diff.
    closeDiff();
  });

  // R4: "返回列表" is a sub-view return, not a cancel - it keeps the current
  // selection highlighted and hands focus back to that version row.
  if (diffBack) {
    diffBack.addEventListener('click', function () {
      var versionNo = selectedVersionNo;
      closeDiff();
      if (versionNo === null) {
        return;
      }
      var item = listEl.querySelector(
        '.version-item[data-version-no="' + String(versionNo) + '"]');
      if (item && typeof item.focus === 'function') {
        item.focus();
      }
    });
  }

  function clearAll() {
    versions = [];
    loadedDocId = null;
    listError = '';
    selectedVersionNo = null;
    diffOpen = false;
    creating = false;
    createButton.setAttribute('aria-busy', 'false');
    createButton.textContent = '保存当前版本';
    restoring = false;
    deletingVersionNo = null;
    loadSeq += 1;
    diffSeq += 1;

    hideRestoreConfirm();
    countEl.textContent = '0';
    listEl.textContent = '';
    notify('', '');
    applyDiffView();
    diffBody.textContent = '';
    diffTitle.textContent = '版本对比';
    toSelect.textContent = '';
    labelInput.value = '';
    updatePermissions();
  }

  function applySession(detail) {
    var session = (detail && typeof detail === 'object')
      ? detail
      : readSession();

    var docId = typeof session.docId === 'string' ? session.docId : '';
    var role = typeof session.role === 'string' && session.role
      ? session.role
      : null;
    var username = typeof session.username === 'string'
      ? session.username
      : '';
    var isLoggedIn = typeof session.loggedIn === 'boolean'
      ? session.loggedIn
      : Boolean(token());

    var docChanged = docId !== currentDocId;

    currentDocId = docId;
    currentRole = role;
    currentUsername = username;
    loggedIn = isLoggedIn;

    if (!loggedIn) {
      panel.hidden = true;
      lastSignature = '';
      clearAll();
      return;
    }

    panel.hidden = false;

    if (docChanged) {
      // Nothing cached from the previous document may leak into the new one.
      versions = [];
      loadedDocId = null;
      listError = '';
      selectedVersionNo = null;
      diffOpen = false;
      deletingVersionNo = null;
      applyDiffView();
      hideRestoreConfirm();
      diffBody.textContent = '';
      diffTitle.textContent = '版本对比';
      loadSeq += 1;
      diffSeq += 1;
      notify('', '');
    }

    updatePermissions();

    if (!currentDocId) {
      versions = [];
      loadedDocId = null;
      renderList();
      notify('请先打开文档后查看版本历史。', 'info');
      lastSignature = '';
      return;
    }

    var signature = currentDocId + '|' + (loggedIn ? '1' : '0') + '|' +
      (currentRole || '') + '|' + (token() ? '1' : '0');
    if (signature === lastSignature && !docChanged) {
      return;
    }
    lastSignature = signature;
    loadVersionList();
  }

  window.addEventListener(STATE_EVENT, function (event) {
    applySession(event.detail);
  });

  // editor.js has already booted by the time this script runs, so seed the
  // panel from the bridge instead of waiting for the next state event.
  applySession(null);
})();
