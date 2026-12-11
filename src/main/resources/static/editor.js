/**
 * Browser editor glue for CollabDoc.
 *
 * Access flow (WO-8.5b):
 *   login -> GET /api/docs/{docId}/role -> WebSocket
 *
 *   401                  session really expired: clear token, ask to log in
 *   200 role != null     connect (OWNER / EDITOR / VIEWER)
 *   200 role == null,
 *       claimed == true   signed in but not on the ACL: keep the token and
 *                         explain that the document must be shared
 *   200 role == null,
 *       claimed == false  unclaimed: connect; the handshake makes this user
 *                         the OWNER
 *
 * A refused WebSocket handshake is resolved by asking the same role endpoint,
 * so a 401 (expired) is never confused with a 403 (no permission) or with a
 * dead server.
 *
 * Text flow: contenteditable "input" -> char-level diff against the last
 * rendered text -> RgaDocument.localInsert/localDelete -> one WebSocket frame
 * per Operation.  Remote frames (SYNC wrapper or plain broadcast Operation)
 * go through RgaDocument.applyRemote and trigger a full re-render.
 */
(function () {
  'use strict';

  const RECONNECT_DELAY_MS = 2000;
  const NULL_CHAR = '\u0000';
  const ROLE_LABELS = {
    OWNER: '所有者',
    EDITOR: '可编辑',
    VIEWER: '只读'
  };
  const ROLE_OWNER = 'OWNER';
  const ROLE_EDITOR = 'EDITOR';
  const ROLE_VIEWER = 'VIEWER';

  // WO-22: a comment click asks for a bright flash at its CharId anchor.
  const FOCUS_ANCHOR_EVENT = 'collabdoc:focus-anchor';
  const ANCHOR_FLASH_MS = 1600;

  const editor = document.getElementById('editor');
  const editorArea = document.querySelector('.editor-area');
  const anchorFlashEl = document.getElementById('anchor-flash');
  const statusbar = document.getElementById('statusbar');
  const connectionEl = document.getElementById('status-connection');
  const docEl = document.getElementById('status-doc');
  const roleEl = document.getElementById('status-role');
  const siteEl = document.getElementById('status-site');
  const charsEl = document.getElementById('status-chars');
  const errorEl = document.getElementById('status-error');
  const syncStatusEl = document.getElementById('sync-status');

  const authForm = document.getElementById('auth-form');
  const authFields = document.getElementById('auth-fields');
  const usernameInput = document.getElementById('auth-username');
  const passwordInput = document.getElementById('auth-password');
  const loginButton = document.getElementById('auth-login');
  const registerButton = document.getElementById('auth-register');
  const logoutButton = document.getElementById('auth-logout');
  const authUserEl = document.getElementById('auth-user');
  const authMessageEl = document.getElementById('auth-message');
  const authOpenButton = document.getElementById('auth-open');
  const accountMenu = document.getElementById('account-menu');
  const accountAvatarEl = document.getElementById('account-avatar');
  const authDialog = document.getElementById('auth-dialog');
  const authDialogClose = document.getElementById('auth-dialog-close');
  const authDialogGate = document.getElementById('auth-dialog-gate');
  const authGate = document.getElementById('auth-gate');

  const docForm = document.getElementById('doc-form');
  const docInput = document.getElementById('doc-input');
  const docOpenButton = document.getElementById('doc-open');
  const docNewButton = document.getElementById('doc-new');
  const docSummaryEl = document.querySelector('.doc-summary');
  const docCurrentEl = document.getElementById('doc-current');
  const docRoleEl = document.getElementById('doc-role');
  const docMessageEl = document.getElementById('doc-message');

  const recentDocs = document.getElementById('recent-docs');
  const recentDocsList = document.getElementById('recent-docs-list');

  const membersPanel = document.getElementById('members-panel');
  const membersList = document.getElementById('members-list');
  const grantForm = document.getElementById('grant-form');
  const grantUsernameInput = document.getElementById('grant-username');
  const grantRoleSelect = document.getElementById('grant-role');
  const grantSubmitButton = document.getElementById('grant-submit');
  const grantMessageEl = document.getElementById('grant-message');

  if (!window.RgaDocument || !editor) {
    if (errorEl) {
      errorEl.textContent = '页面初始化失败：缺少 RgaDocument 或编辑区元素。';
      errorEl.hidden = false;
    }
    return;
  }

  // ---- Identity -----------------------------------------------------------

  /**
   * A replica id.  A fresh one is minted for every opened document so that
   * (lamport, siteId) pairs cannot be reused after switching away and back.
   */
  function newSiteId() {
    return 'c-' + Math.random().toString(36).slice(2, 10);
  }

  let siteId = newSiteId();
  let crdt = new window.RgaDocument(siteId);

  // Text rendered in the DOM last time.  Used as the "old" side of the diff.
  let renderedText = '';
  // Visible (non-tombstoned) character ids in document order.  Index i maps
  // the i-th character of the DOM text to its CharId.
  let visibleIds = [];

  let currentDocId = '';
  let currentRole = null;
  let roleNeedsConfirmation = false;
  // Signed in, role pre-check answered 200 with a null role: this document is
  // somebody else's.  Kept separate from currentRole so the badge can say
  // "无权限" instead of the misleading "校验中".
  let accessDenied = false;
  // Incremented on every document switch / logout.  Async responses carrying
  // an older epoch are ignored so a slow reply cannot overwrite newer state.
  let accessEpoch = 0;

  siteEl.textContent = siteId;

  // ---- Auth state ---------------------------------------------------------

  // The token comes from POST /api/auth/login and is kept in localStorage so a
  // reload keeps the session until the token expires (or the user logs out).
  const TOKEN_KEY = 'collabdoc.token';
  const USERNAME_KEY = 'collabdoc.username';
  const RECENT_KEY_PREFIX = TOKEN_KEY.replace(/token$/, 'recentDocs') + '.';

  let authToken = '';
  let authUsername = '';
  let authBusy = false;
  let grantBusy = false;
  // 'login' or 'register'. The two existing auth buttons double as the mode
  // switch: the active one is the submit button, the other switches modes.
  let authMode = 'login';

  function readStorage(key) {
    try {
      return window.localStorage.getItem(key) || '';
    } catch (error) {
      // Storage can be unavailable (privacy mode, disabled cookies).
      return '';
    }
  }

  function writeStorage(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch (error) {
      // Non-fatal: the session still works until the page is reloaded.
    }
  }

  function removeStorage(key) {
    try {
      window.localStorage.removeItem(key);
    } catch (error) {
      // Nothing else to do.
    }
  }

  // ---- Recent documents ---------------------------------------------------
  //
  // One list per account: the key is derived from the token key so the two
  // stay in step, and the username suffix keeps accounts on one browser apart.
  // The list only ever holds ids that a real role check accepted.

  const RECENT_DOCS_MAX = 6;

  function recentDocsKey() {
    return RECENT_KEY_PREFIX + authUsername;
  }

  /** True for a usable document id: non-empty, short enough, no slash. */
  function isRecentDocCandidate(value) {
    if (typeof value !== 'string') {
      return false;
    }
    const doc = value.trim();
    return Boolean(doc) && doc.length <= 128 && doc.indexOf('/') === -1;
  }

  /** Stored ids, sanitised, de-duplicated and capped, newest first. */
  function readRecentDocs() {
    const raw = readStorage(recentDocsKey());
    if (!raw) {
      return [];
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return [];
    }
    if (!Array.isArray(parsed)) {
      return [];
    }
    const docs = [];
    for (const item of parsed) {
      if (!isRecentDocCandidate(item)) {
        continue;
      }
      const doc = item.trim();
      if (docs.indexOf(doc) === -1) {
        docs.push(doc);
      }
      if (docs.length >= RECENT_DOCS_MAX) {
        break;
      }
    }
    return docs;
  }

  /** Records a document id only after a role check actually succeeded. */
  function rememberRecentDoc(doc) {
    if (!authToken || !authUsername || !isRecentDocCandidate(doc)) {
      return;
    }
    const value = doc.trim();
    const docs = readRecentDocs().filter(function (item) {
      return item !== value;
    });
    docs.unshift(value);
    writeStorage(recentDocsKey(), JSON.stringify(docs.slice(0, RECENT_DOCS_MAX)));
    renderRecentDocs();
  }

  function renderRecentDocs() {
    if (!recentDocs || !recentDocsList) {
      return;
    }
    const docs = authToken ? readRecentDocs() : [];
    if (!authToken || docs.length === 0) {
      recentDocs.hidden = true;
      recentDocsList.textContent = '';
      return;
    }
    recentDocsList.textContent = '';
    for (const doc of docs) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'recent-doc';
      button.dataset.doc = doc;
      button.textContent = doc;
      button.addEventListener('click', function () {
        enterDoc(doc, { history: 'push' });
      });
      item.appendChild(button);
      recentDocsList.appendChild(item);
    }
    recentDocs.hidden = false;
  }

  /**
   * Reads the username from the JWT payload when the stored username is
   * missing (for example after a partial storage failure).  The payload is
   * only displayed; the server remains the authority on the signature.
   */
  function usernameFromToken(token) {
    try {
      const payload = token.split('.')[1];
      if (!payload) {
        return '';
      }
      let base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
      while (base64.length % 4 !== 0) {
        base64 += '=';
      }
      const claims = JSON.parse(window.atob(base64));
      return typeof claims.sub === 'string' ? claims.sub : '';
    } catch (error) {
      return '';
    }
  }

  authToken = readStorage(TOKEN_KEY);
  authUsername = readStorage(USERNAME_KEY) || usernameFromToken(authToken);

  // ---- Small UI helpers ---------------------------------------------------

  var toastRegion = document.getElementById('toast-region');

  function showToast(message, tone) {
    if (!toastRegion || !message) return;
    var toast = document.createElement('div');
    toast.className = 'toast';
    toast.dataset.tone = tone || 'ok';
    toast.textContent = message;
    toastRegion.appendChild(toast);
    while (toastRegion.querySelectorAll('.toast').length > 3) {
      var oldest = toastRegion.querySelector('.toast');
      if (oldest) oldest.remove();
    }
    window.setTimeout(function () {
      toast.classList.add('is-leaving');
      window.setTimeout(function () {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 180);
    }, 3500);
  }

  window.CollabDocToast = { show: showToast };

  function setNotice(element, message, tone) {
    if (!element) return;
    if (tone === 'ok') {
      showToast(message, 'ok');
      element.textContent = '';
      delete element.dataset.tone;
      return;
    }
    element.textContent = message || '';
    if (tone) element.dataset.tone = tone;
    else delete element.dataset.tone;
  }

  function setAuthBusy(busy) {
    authBusy = busy;
    [usernameInput, passwordInput, loginButton, registerButton].forEach(function (el) {
      if (el) {
        el.disabled = busy;
      }
    });
    authForm.setAttribute('aria-busy', busy ? 'true' : 'false');
  }

  /**
   * The active mode owns the primary button; the other button is the switch.
   * aria-pressed exposes the same state to assistive technology, and the
   * submit label spells out what pressing it will do.
   */
  function setAuthMode(mode, options) {
    authMode = mode === 'register' ? 'register' : 'login';
    const registering = authMode === 'register';
    authForm.dataset.mode = authMode;
    loginButton.textContent = registering ? '账号登录' : '登录并进入工作台';
    registerButton.textContent = registering ? '注册并创建私有工作区' : '注册新账号';
    loginButton.setAttribute('aria-pressed', registering ? 'false' : 'true');
    registerButton.setAttribute('aria-pressed', registering ? 'true' : 'false');
    loginButton.classList.toggle('auth-btn-primary', !registering);
    registerButton.classList.toggle('auth-btn-primary', registering);
    // Browsers offer a different password manager flow for the two modes.
    passwordInput.setAttribute('autocomplete', registering ? 'new-password' : 'current-password');
    if (!(options && options.keepNotice)) {
      setNotice(authMessageEl, '');
    }
  }

  function setConnectionState(state, label) {
    statusbar.dataset.state = state;
    connectionEl.textContent = label;

    if (syncStatusEl) {
      if (state === 'online') {
        syncStatusEl.textContent = '已保存';
        syncStatusEl.dataset.state = 'idle';
        syncStatusEl.hidden = false;
      } else if (state === 'connecting') {
        syncStatusEl.textContent = '同步中…';
        syncStatusEl.dataset.state = 'syncing';
        syncStatusEl.hidden = false;
      } else if (state === 'offline') {
        syncStatusEl.textContent = '离线，改动将在重连后同步';
        syncStatusEl.dataset.state = 'offline';
        syncStatusEl.hidden = false;
      } else if (state === 'error') {
        syncStatusEl.textContent = '同步异常';
        syncStatusEl.dataset.state = 'error';
        syncStatusEl.hidden = false;
      } else {
        // 'locked' or any unknown state: nothing to report.
        syncStatusEl.hidden = true;
      }
    }
  }

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = false;
  }

  function clearError() {
    errorEl.hidden = true;
    errorEl.textContent = '';
  }

  function normalizeRole(value) {
    if (value === ROLE_OWNER || value === ROLE_EDITOR || value === ROLE_VIEWER) {
      return value;
    }
    return null;
  }

  function canWrite() {
    return Boolean(authToken) &&
      (currentRole === ROLE_OWNER || currentRole === ROLE_EDITOR);
  }

  function lockEditor(mode) {
    editor.contentEditable = 'false';
    editor.classList.toggle('locked', mode === 'locked');
    editor.classList.toggle('readonly', mode === 'viewer');
    editor.classList.toggle('blocked', mode === 'blocked');
    editor.classList.toggle('checking', mode === 'checking');
    editor.setAttribute('aria-readonly', 'true');
  }

  function unlockEditor() {
    editor.contentEditable = 'true';
    editor.classList.remove('locked', 'readonly', 'blocked', 'checking');
    editor.setAttribute('aria-readonly', 'false');
  }

  function applyEditorPermission() {
    if (!authToken) {
      lockEditor('locked');
      return;
    }
    if (currentRole === ROLE_OWNER || currentRole === ROLE_EDITOR) {
      unlockEditor();
      return;
    }
    if (currentRole === ROLE_VIEWER) {
      lockEditor('viewer');
      return;
    }
    // Signed in, but this document is not shared with the user.
    lockEditor('blocked');
  }

  function updateDocUi() {
    const doc = currentDocId;
    const loginKnown = Boolean(authToken);

    // Logged out: the doc summary would only read "未打开 / 未登录" next to
    // the login button, so hide the whole segment.
    if (docSummaryEl) docSummaryEl.hidden = !loginKnown;

    docCurrentEl.textContent = doc || '未打开';
    docEl.textContent = doc || '—';

    let roleLabel;
    if (!loginKnown) {
      roleLabel = '未登录';
    } else if (!doc) {
      roleLabel = '未打开';
    } else if (currentRole) {
      roleLabel = ROLE_LABELS[currentRole] || currentRole;
    } else if (accessDenied) {
      roleLabel = '无权访问此文档';
    } else {
      roleLabel = '正在校验权限';
    }
    docRoleEl.textContent = roleLabel;
    docRoleEl.dataset.role = currentRole || 'none';
    // The enum stays available on hover and in ?debug=1, the badge speaks Chinese.
    if (currentRole) {
      docRoleEl.title = currentRole;
    } else {
      docRoleEl.removeAttribute('title');
    }
    roleEl.textContent = currentRole || '—';

    membersPanel.hidden = !(loginKnown && currentRole === ROLE_OWNER);
    var membersRailButton = document.getElementById('rail-tab-members');
    if (membersRailButton) membersRailButton.hidden = membersPanel.hidden;

    const controlsEnabled = loginKnown;
    docInput.disabled = !controlsEnabled;
    docOpenButton.disabled = !controlsEnabled;
    docNewButton.disabled = !controlsEnabled;
    docInput.placeholder = authUsername
      ? '输入文档 ID，例如 ' + authUsername
      : '输入文档 ID';

    // Notify the comments panel (WO-16) about document/login/role changes.
    window.dispatchEvent(new CustomEvent('collabdoc:state', {
      detail: {
        docId: currentDocId,
        role: currentRole,
        username: authUsername,
        loggedIn: Boolean(authToken)
      }
    }));
  }

  function applyAuthState() {
    const loggedIn = Boolean(authToken);
    if (authOpenButton) {
      authOpenButton.hidden = loggedIn;
    }
    if (accountMenu) {
      accountMenu.hidden = !loggedIn;
    }
    logoutButton.hidden = !loggedIn;
    authUserEl.textContent = loggedIn ? (authUsername || '已登录') : '未登录';
    if (accountAvatarEl) {
      const initial = (authUsername || '').trim().charAt(0).toUpperCase();
      accountAvatarEl.textContent = initial || '?';
    }

    // The gate is the signed-out entry. <html> carries the pre-paint class
    // (index.html head script); <body> carries the scroll lock. Both are kept
    // in sync here so logout, expired tokens and boot all land in one place.
    document.documentElement.classList.toggle('auth-locked', !loggedIn);
    document.body.classList.toggle('auth-gate-open', !loggedIn);
    if (authGate) {
      authGate.hidden = loggedIn;
    }
    if (authDialog) {
      authDialog.hidden = true;
    }
    setBackgroundInert(!loggedIn);

    if (!loggedIn) {
      currentRole = null;
      currentDocId = currentDocId || '';
      lockEditor('locked');
      setConnectionState('locked', '未登录');
      // Keep the current mode while a failed submit is on screen; a fresh
      // logout goes back to the login tab (clearAuth resets it explicitly).
      setAuthMode(authMode, { keepNotice: true });
      if (authGate && !authGate.contains(document.activeElement)) {
        usernameInput.focus();
      }
    }
    updateDocUi();
    renderRecentDocs();
  }

  // ---- Auth gate ----------------------------------------------------------
  //
  // R1 replaces the modal entry point with a full-screen gate. The focus
  // trap, inert background and Esc handling move with it; the old dialog is
  // only a compatibility shell that redirects here.

  const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const GATE_INERT_TARGETS = [
    '.app-header', '.app-shell', '#statusbar', '#status-error', '.mobile-bar',
    '#auth-dialog', '#presence-popover', '#theme-popover',
    '#restore-modal-backdrop', '#restore-confirm-area', '#sheet-backdrop'
  ];

  /** Focusable nodes inside the gate that are actually visible. */
  function gateFocusable() {
    if (!authGate) {
      return [];
    }
    return Array.prototype.filter.call(
      authGate.querySelectorAll(FOCUSABLE_SELECTOR),
      function (el) {
        return el.offsetParent !== null;
      }
    );
  }

  function setBackgroundInert(on) {
    GATE_INERT_TARGETS.forEach(function (selector) {
      const targets = document.querySelectorAll(selector);
      Array.prototype.forEach.call(targets, function (target) {
        if (on) {
          target.setAttribute('aria-hidden', 'true');
          target.inert = true;
        } else {
          target.removeAttribute('aria-hidden');
          target.inert = false;
        }
      });
    });
  }

  /** Shows the gate (or just returns focus to it) and focuses the username. */
  function openAuthDialog() {
    if (!authGate) {
      return;
    }
    authGate.hidden = false;
    document.documentElement.classList.add('auth-locked');
    document.body.classList.add('auth-gate-open');
    if (authDialog) {
      authDialog.hidden = true;
    }
    setBackgroundInert(true);
    usernameInput.focus();
  }

  /** Called after a successful login: the gate must already be hidden. */
  function closeAuthDialog(options) {
    if (authDialog) {
      authDialog.hidden = true;
    }
    document.body.classList.remove('dialog-open');
    if (!authToken) {
      return;
    }
    document.documentElement.classList.remove('auth-locked');
    document.body.classList.remove('auth-gate-open');
    if (authGate) {
      authGate.hidden = true;
    }
    setBackgroundInert(false);
    if (!(options && options.restoreFocus === false) &&
        authDialogReturnFocus &&
        typeof authDialogReturnFocus.focus === 'function') {
      authDialogReturnFocus.focus();
    }
    authDialogReturnFocus = null;
  }

  let authDialogReturnFocus = null;

  if (authOpenButton) {
    authOpenButton.addEventListener('click', openAuthDialog);
  }
  if (authDialogClose) {
    authDialogClose.addEventListener('click', function () {
      if (!authBusy) {
        authDialog.hidden = true;
      }
    });
  }
  if (authDialog) {
    const authDialogBackdrop = authDialog.querySelector('.dialog-backdrop');
    if (authDialogBackdrop) {
      authDialogBackdrop.addEventListener('click', function () {
        if (!authBusy) {
          authDialog.hidden = true;
        }
      });
    }
  }
  if (authDialogGate) {
    authDialogGate.addEventListener('click', function () {
      openAuthDialog();
    });
  }

  document.addEventListener('keydown', function (event) {
    if (!authGate || authGate.hidden) {
      return;
    }
    if (event.key === 'Escape' || event.key === 'Esc') {
      // Signing in is mandatory, so Esc cannot dismiss the gate. Returning
      // focus to the form keeps the keyboard path predictable.
      event.preventDefault();
      usernameInput.focus();
      return;
    }
    if (event.key !== 'Tab') {
      return;
    }
    const focusable = gateFocusable();
    if (!focusable.length) {
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  // ---- URL <-> document ---------------------------------------------------

  function readDocFromUrl() {
    try {
      const value = new URLSearchParams(window.location.search).get('doc');
      return value ? value.trim() : '';
    } catch (error) {
      return '';
    }
  }

  function updateUrlDoc(doc, mode) {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('doc', doc);
      if (mode === 'push') {
        window.history.pushState({ doc: doc }, '', url.href);
      } else {
        window.history.replaceState({ doc: doc }, '', url.href);
      }
    } catch (error) {
      // History API unavailable: the app still works for this page view.
    }
  }

  /** Creates an unclaimed document id prefixed with the current username. */
  function newPrivateDocId() {
    const base = (authUsername || 'doc')
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'doc';
    return base + '-' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2, 6);
  }

  // ---- HTTP helpers -------------------------------------------------------

  function readJson(response) {
    try {
      return response.json();
    } catch (error) {
      return Promise.resolve(null);
    }
  }

  function authHeaders() {
    return {
      'Authorization': 'Bearer ' + authToken,
      'Accept': 'application/json'
    };
  }

  function roleUrl(doc) {
    return '/api/docs/' + encodeURIComponent(doc) + '/role';
  }

  function membersUrl(doc) {
    return '/api/docs/' + encodeURIComponent(doc) + '/members';
  }

  function grantUrl(doc) {
    return '/api/docs/' + encodeURIComponent(doc) + '/grant';
  }

  /**
   * Describes a non-2xx API response without pretending it was a bad password.
   */
  function describeServerFailure(response, body, action) {
    if (body && typeof body.error === 'string' && body.error) {
      return action + '失败：' + body.error;
    }
    return action + '失败：服务器返回 HTTP ' + response.status + '。';
  }

  // ---- Auth actions -------------------------------------------------------

  async function submitAuth(mode) {
    if (authBusy) {
      return;
    }
    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    if (!username || !password) {
      setNotice(authMessageEl, '请输入用户名和密码。', 'error');
      (username ? passwordInput : usernameInput).focus();
      return;
    }

    setAuthBusy(true);
    setNotice(authMessageEl, mode === 'register' ? '正在注册…' : '正在登录…', 'info');
    // Focus moves only after setAuthBusy(false): a disabled input ignores it.
    let focusTarget = null;

    try {
      if (mode === 'register') {
        let registerResponse;
        try {
          registerResponse = await fetch('/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: username, password: password })
          });
        } catch (error) {
          throw new Error('网络错误：无法连接服务器，请检查网络后重试。');
        }
        if (registerResponse.status !== 201) {
          const registerBody = await readJson(registerResponse);
          if (registerResponse.status === 409) {
            throw new Error('注册失败：用户名已存在。');
          }
          if (registerResponse.status === 400) {
            throw new Error('注册失败：用户名和密码不能为空。');
          }
          throw new Error(describeServerFailure(registerResponse, registerBody, '注册'));
        }
      }

      let loginResponse;
      try {
        loginResponse = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: username, password: password })
        });
      } catch (error) {
        throw new Error('网络错误：无法连接服务器，请检查网络后重试。');
      }

      const loginBody = await readJson(loginResponse);
      if (loginResponse.status === 401) {
        throw new Error('登录失败：用户名或密码错误。');
      }
      if (!loginResponse.ok) {
        throw new Error(describeServerFailure(loginResponse, loginBody, '登录'));
      }
      if (!loginBody || typeof loginBody.token !== 'string' || !loginBody.token) {
        throw new Error('登录失败：服务器响应缺少 token。');
      }

      authToken = loginBody.token;
      authUsername = loginBody.username || username;
      writeStorage(TOKEN_KEY, authToken);
      writeStorage(USERNAME_KEY, authUsername);
      passwordInput.value = '';
      applyAuthState();
      setNotice(authMessageEl,
        mode === 'register' ? '注册成功，已登录。' : '登录成功。', 'ok');
      closeAuthDialog({ restoreFocus: false });
      // The next visitor to this gate starts on the login tab.
      setAuthMode('login', { keepNotice: true });

      // Login no longer forces ?doc=demo: an explicit ?doc wins, otherwise the
      // user's own (private) document is opened and, if unclaimed, becomes
      // theirs at handshake time.
      const targetDoc = readDocFromUrl() || authUsername;
      enterDoc(targetDoc, { history: 'replace' });
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      setNotice(authMessageEl, message, 'error');
      // Send the keyboard back to the field the server complained about.
      if (message.indexOf('用户名或密码错误') !== -1) {
        focusTarget = passwordInput;
      } else if (message.indexOf('用户名已存在') !== -1 ||
                 message.indexOf('用户名和密码不能为空') !== -1 ||
                 message.indexOf('请输入用户名和密码') !== -1) {
        focusTarget = usernameInput;
      } else if (!usernameInput.value.trim()) {
        focusTarget = usernameInput;
      } else if (!passwordInput.value) {
        focusTarget = passwordInput;
      }
    } finally {
      setAuthBusy(false);
      applyAuthState();
      if (focusTarget && typeof focusTarget.focus === 'function') {
        focusTarget.focus();
        if (focusTarget === passwordInput) {
          passwordInput.select();
        }
      }
    }
  }

  /**
   * Drops the session: clears the persisted token, tears down the socket,
   * stops reconnects and empties the local CRDT so the next user cannot see
   * the previous session's document.
   */
  function clearAuth(message, tone) {
    const previousUsername = authUsername;
    authToken = '';
    authUsername = '';
    removeStorage(TOKEN_KEY);
    removeStorage(USERNAME_KEY);

    if (previousUsername) {
      usernameInput.value = previousUsername;
    }
    passwordInput.value = '';
    currentRole = null;
    roleNeedsConfirmation = false;
    accessDenied = false;
    accessEpoch += 1;

    disconnect();
    resetDocument();
    setNotice(docMessageEl, '');
    setNotice(grantMessageEl, '');
    membersPanel.hidden = true;
    setAuthMode('login');
    applyAuthState();
    lockEditor('locked');
    setConnectionState('locked', '未登录');
    if (message) {
      setNotice(authMessageEl, message, tone || 'error');
      if ((tone || 'error') === 'error') {
        openAuthDialog();
      }
    }
  }

  // ---- Document access ----------------------------------------------------

  /**
   * Switches to {@doc} and pre-checks the caller's role before opening a
   * WebSocket.  `options.history` is 'push' (explicit switch), 'replace'
   * (login / first load) or 'none' (popstate).
   */
  function enterDoc(rawDoc, options) {
    const doc = (rawDoc || '').trim();
    if (!doc) {
      setNotice(docMessageEl, '请输入文档 ID。', 'error');
      docInput.focus();
      return;
    }
    if (doc.length > 128) {
      setNotice(docMessageEl, '文档 ID 不能超过 128 个字符。', 'error');
      return;
    }
    if (doc.indexOf('/') !== -1) {
      setNotice(docMessageEl, '文档 ID 不能包含 “/”。', 'error');
      return;
    }

    const historyMode = (options && options.history) || 'replace';
    if (historyMode !== 'none') {
      updateUrlDoc(doc, historyMode);
    }

    currentDocId = doc;
    currentRole = null;
    roleNeedsConfirmation = false;
    accessDenied = false;
    accessEpoch += 1;
    const epoch = accessEpoch;

    disconnect();
    resetDocument();
    clearError();
    membersPanel.hidden = true;
    setNotice(docMessageEl, '');
    setNotice(grantMessageEl, '');
    docInput.value = doc;
    updateDocUi();
    lockEditor(authToken ? 'checking' : 'locked');

    if (!authToken) {
      setConnectionState('locked', '未登录');
      return;
    }

    setConnectionState('connecting', '正在校验文档权限…');
    void checkAccess(epoch);
  }

  /**
   * GET /api/docs/{docId}/role.  Distinguishes the four cases from the spec.
   */
  async function checkAccess(epoch) {
    const doc = currentDocId;
    const token = authToken;
    if (!doc || !token) {
      return;
    }

    let response;
    try {
      response = await fetch(roleUrl(doc), {
        headers: authHeaders(),
        cache: 'no-store'
      });
    } catch (error) {
      if (epoch !== accessEpoch || doc !== currentDocId || token !== authToken) {
        return;
      }
      setConnectionState('offline', '无法连接服务器');
      setNotice(docMessageEl,
        '网络错误：无法连接服务器，请检查网络后点击“打开”重试。', 'error');
      return;
    }

    if (epoch !== accessEpoch || doc !== currentDocId || token !== authToken) {
      return;
    }

    if (response.status === 401) {
      // The only genuine "login expired" answer in this flow.
      clearAuth('登录已失效，请重新登录。', 'error');
      return;
    }
    if (!response.ok) {
      setConnectionState('error', '服务端错误');
      setNotice(docMessageEl,
        '服务端错误：权限校验失败（HTTP ' + response.status + '），请稍后重试。',
        'error');
      return;
    }

    const body = await readJson(response);
    if (epoch !== accessEpoch || doc !== currentDocId) {
      return;
    }
    if (!body || typeof body !== 'object') {
      setConnectionState('error', '服务端响应异常');
      setNotice(docMessageEl, '服务端响应异常：无法读取文档权限信息。', 'error');
      return;
    }

    const role = normalizeRole(body.role);
    const claimed = body.claimed === true;

    if (role) {
      currentRole = role;
      rememberRecentDoc(doc);
      accessDenied = false;
      updateDocUi();
      applyEditorPermission();
      setNotice(docMessageEl,
        '已打开文档 “' + doc + '”（' + (ROLE_LABELS[role] || role) + '）。',
        'ok');
      if (role === ROLE_OWNER) {
        void loadMembers(epoch);
      }
      connect();
      return;
    }

    if (claimed) {
      // Signed in, but this document belongs to somebody else: keep the token.
      showNoAccess(doc);
      return;
    }

    // Unclaimed: the handshake will create the OWNER row for this user.
    roleNeedsConfirmation = true;
    currentRole = null;
    accessDenied = false;
    updateDocUi();
    setNotice(docMessageEl,
      '文档 “' + doc + '” 还没有认领人，正在连接并把你设为所有者…', 'info');
    connect();
  }

  function showNoAccess(doc) {
    currentRole = null;
    roleNeedsConfirmation = false;
    accessDenied = true;
    updateDocUi();
    lockEditor('blocked');
    setConnectionState('locked', '无访问权限');
    setNotice(docMessageEl,
      '无权访问文档 “' + doc + '”，请联系所有者授权或换一个文档 ID。', 'error');
  }

  /**
   * After a successful WELCOME on an unclaimed document, the handshake has
   * made this user the OWNER.  Confirm with the role endpoint to keep the
   * badge, member list and editor permission honest.
   */
  async function confirmClaim(epoch) {
    const doc = currentDocId;
    const token = authToken;
    if (!doc || !token) {
      return;
    }

    let response;
    try {
      response = await fetch(roleUrl(doc), {
        headers: authHeaders(),
        cache: 'no-store'
      });
    } catch (error) {
      // The socket is already open and we were allowed to claim; do not tear
      // the session down for a transient refresh failure.
      return;
    }
    if (epoch !== accessEpoch || doc !== currentDocId || token !== authToken) {
      return;
    }
    if (response.status === 401) {
      clearAuth('登录已失效，请重新登录。', 'error');
      return;
    }
    if (!response.ok) {
      return;
    }

    const body = await readJson(response);
    if (epoch !== accessEpoch || doc !== currentDocId) {
      return;
    }
    const role = body ? normalizeRole(body.role) : null;
    if (role) {
      currentRole = role;
      rememberRecentDoc(doc);
      accessDenied = false;
      updateDocUi();
      applyEditorPermission();
      if (role === ROLE_OWNER) {
        void loadMembers(epoch);
      }
      return;
    }
    if (body && body.claimed === true) {
      // Somebody else won the claim race; stop editing and explain.
      disconnect();
      showNoAccess(doc);
    }
  }

  // ---- Members & grants ---------------------------------------------------

  function renderMembers(members) {
    membersList.textContent = '';
    if (!Array.isArray(members) || members.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'members-empty empty-state';
      const emptyIcon = document.createElement('span');
      emptyIcon.className = 'empty-state-icon';
      emptyIcon.setAttribute('aria-hidden', 'true');
      const emptyTitle = document.createElement('p');
      emptyTitle.className = 'empty-state-title';
      emptyTitle.textContent = '暂无成员';
      const emptyDesc = document.createElement('p');
      emptyDesc.className = 'empty-state-desc';
      emptyDesc.textContent = '在下方输入用户名并选择角色即可授权。';
      empty.appendChild(emptyIcon);
      empty.appendChild(emptyTitle);
      empty.appendChild(emptyDesc);
      membersList.appendChild(empty);
      return;
    }
    for (const member of members) {
      if (!member || typeof member.username !== 'string') {
        continue;
      }
      const item = document.createElement('li');
      item.className = 'member-item';

      const name = document.createElement('span');
      name.className = 'member-name';
      name.textContent = member.username +
        (member.username === authUsername ? '（你）' : '');

      const badge = document.createElement('span');
      badge.className = 'role-badge';
      const memberRole = normalizeRole(member.role);
      badge.dataset.role = memberRole || 'none';
      badge.textContent = memberRole || '未知';

      item.appendChild(name);
      item.appendChild(badge);
      membersList.appendChild(item);
    }
  }

  async function loadMembers(epoch) {
    if (!authToken || currentRole !== ROLE_OWNER || !currentDocId) {
      membersPanel.hidden = true;
      return;
    }
    const doc = currentDocId;
    const token = authToken;
    membersPanel.hidden = false;
    membersList.textContent = '';
    const loading = document.createElement('li');
    loading.className = 'members-empty';
    loading.textContent = '加载中…';
    membersList.appendChild(loading);

    let response;
    try {
      response = await fetch(membersUrl(doc), {
        headers: authHeaders(),
        cache: 'no-store'
      });
    } catch (error) {
      if (epoch !== accessEpoch || doc !== currentDocId) {
        return;
      }
      setNotice(grantMessageEl, '网络错误：成员列表加载失败，请稍后重试。', 'error');
      return;
    }

    if (epoch !== accessEpoch || doc !== currentDocId || token !== authToken) {
      return;
    }
    if (response.status === 401) {
      clearAuth('登录已失效，请重新登录。', 'error');
      return;
    }
    if (!response.ok) {
      const body = await readJson(response);
      setNotice(grantMessageEl,
        describeServerFailure(response, body, '加载成员'), 'error');
      return;
    }

    const body = await readJson(response);
    if (epoch !== accessEpoch || doc !== currentDocId) {
      return;
    }
    if (!body || !Array.isArray(body.members)) {
      setNotice(grantMessageEl, '服务端响应异常：成员列表格式不正确。', 'error');
      return;
    }
    renderMembers(body.members);
  }

  async function submitGrant(event) {
    event.preventDefault();
    if (grantBusy) {
      return;
    }
    if (!authToken) {
      setNotice(grantMessageEl, '请先登录。', 'error');
      return;
    }
    if (currentRole !== ROLE_OWNER) {
      setNotice(grantMessageEl, '授权失败：只有该文档的 OWNER 可以授权。', 'error');
      return;
    }

    const username = grantUsernameInput.value.trim();
    const role = grantRoleSelect.value;
    if (!username) {
      setNotice(grantMessageEl, '请输入要授权的用户名。', 'error');
      grantUsernameInput.focus();
      return;
    }
    if (role !== ROLE_EDITOR && role !== ROLE_VIEWER) {
      setNotice(grantMessageEl, '授权失败：角色只能是 EDITOR 或 VIEWER。', 'error');
      return;
    }

    const doc = currentDocId;
    const token = authToken;
    grantBusy = true;
    grantSubmitButton.disabled = true;
    grantSubmitButton.setAttribute('aria-busy', 'true');
    grantSubmitButton.textContent = '授权中…';
    grantUsernameInput.disabled = true;
    grantRoleSelect.disabled = true;
    setNotice(grantMessageEl, '正在授权…', 'info');

    try {
      let response;
      try {
        response = await fetch(grantUrl(doc), {
          method: 'POST',
          headers: {
            'Authorization': 'Bearer ' + token,
            'Content-Type': 'application/json',
            'Accept': 'application/json'
          },
          body: JSON.stringify({ username: username, role: role })
        });
      } catch (error) {
        setNotice(grantMessageEl, '网络错误：授权请求未送达服务器，请检查网络。', 'error');
        return;
      }

      if (token !== authToken || doc !== currentDocId) {
        return;
      }
      if (response.status === 401) {
        clearAuth('登录已失效，请重新登录。', 'error');
        return;
      }

      const body = await readJson(response);
      if (response.status === 403) {
        setNotice(grantMessageEl, '授权失败：你不是该文档的 OWNER。', 'error');
        return;
      }
      if (!response.ok) {
        setNotice(grantMessageEl,
          describeServerFailure(response, body, '授权'), 'error');
        return;
      }

      setNotice(grantMessageEl,
        '授权成功：已将 “' + username + '” 设为' + (ROLE_LABELS[role] || role) + '。', 'ok');
      grantUsernameInput.value = '';
      await loadMembers(accessEpoch);
    } finally {
      grantBusy = false;
      grantSubmitButton.disabled = false;
      grantSubmitButton.setAttribute('aria-busy', 'false');
      grantSubmitButton.textContent = '授权';
      grantUsernameInput.disabled = false;
      grantRoleSelect.disabled = false;
    }
  }

  // ---- Status / CRDT helpers ---------------------------------------------

  function refreshCharCount() {
    charsEl.textContent = String(crdt.visibleChars());
  }

  function syncVisibleIds() {
    visibleIds = [];
    for (const node of crdt.sequence) {
      if (!node.tombstone) {
        visibleIds.push(node.id);
      }
    }
  }

  function resetDocument() {
    // New document (or a fresh open of the same one): start a new replica.
    // The Lamport clock restarts at 0, so the handshake asks the server for
    // the full history; the new siteId keeps ids generated before the replay
    // from colliding with characters created earlier in this page session.
    siteId = newSiteId();
    siteEl.textContent = siteId;
    crdt = new window.RgaDocument(siteId);
    renderedText = '';
    visibleIds = [];
    outbox.length = 0;
    editor.textContent = '';
    syncVisibleIds();
    refreshCharCount();
  }

  // ---- Local input: diff -> operations ------------------------------------

  /**
   * Turns one DOM text change into RGA operations.
   *
   * Finds the common prefix and suffix of oldText/newText.  The middle of the
   * old text is removed (DELETE ops, using the pre-change id snapshot), then
   * the middle of the new text is inserted (INSERT ops) after the visible
   * character just before the change point.  A chain of refs keeps pasted
   * characters in order.
   */
  function diffToOperations(oldText, newText) {
    let prefix = 0;
    const prefixLimit = Math.min(oldText.length, newText.length);
    while (prefix < prefixLimit &&
           oldText.charAt(prefix) === newText.charAt(prefix)) {
      prefix += 1;
    }

    let suffix = 0;
    const suffixLimit = Math.min(oldText.length - prefix, newText.length - prefix);
    while (suffix < suffixLimit &&
           oldText.charAt(oldText.length - 1 - suffix) ===
             newText.charAt(newText.length - 1 - suffix)) {
      suffix += 1;
    }

    const removedCount = oldText.length - prefix - suffix;
    const insertedText = newText.slice(prefix, newText.length - suffix);
    const operations = [];

    for (let i = 0; i < removedCount; i += 1) {
      const targetId = visibleIds[prefix + i];
      if (!targetId) {
        throw new Error('可见字符索引与文档不一致');
      }
      crdt.localDelete(targetId);
      operations.push({
        type: 'DELETE',
        targetId: targetId,
        refId: null,
        value: NULL_CHAR
      });
    }
    if (removedCount > 0) {
      visibleIds.splice(prefix, removedCount);
    }

    let refId = prefix === 0 ? null : visibleIds[prefix - 1];
    let insertPos = prefix;
    for (let i = 0; i < insertedText.length; i += 1) {
      const value = insertedText.charAt(i);
      const targetId = crdt.localInsert(value, refId);
      visibleIds.splice(insertPos, 0, targetId);
      insertPos += 1;
      operations.push({
        type: 'INSERT',
        targetId: targetId,
        refId: refId,
        value: value
      });
      refId = targetId;
    }

    return operations;
  }

  /**
   * Text offset of the caret inside #editor, measured in characters.  Returns
   * null when the selection is not inside the editor.
   */
  function caretTextOffset() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
      return null;
    }
    const range = selection.getRangeAt(0);
    const node = range.startContainer;
    if (!node || (node !== editor && !editor.contains(node))) {
      return null;
    }
    const before = document.createRange();
    before.selectNodeContents(editor);
    try {
      before.setEnd(range.startContainer, range.startOffset);
    } catch (error) {
      return null;
    }
    return before.toString().length;
  }

  /** Puts the caret `offset` characters into the (plain) editor text. */
  function restoreCaretAt(offset) {
    const selection = window.getSelection();
    if (!selection) {
      return;
    }
    const position = Math.max(0, Math.min(offset, editor.textContent.length));
    const range = document.createRange();
    if (editor.firstChild && editor.firstChild.nodeType === Node.TEXT_NODE) {
      range.setStart(editor.firstChild, position);
    } else {
      range.setStart(editor, 0);
    }
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  /**
   * Repairs a polluted editor DOM.  A rich-text paste (from before this
   * handler existed, or a browser that ignores the paste hook) or a non-text
   * drop can leave <div>/<span>/<img> nodes behind, but the diff, visibleIds
   * mapping and anchorAtCaret() all assume exactly one text node.
   *
   * Returns true when the DOM was rewritten; the caller must then wait for the
   * next input event before diffing, so the caret stays where the user left it.
   */
  function normalizeEditorDom() {
    const nodes = editor.childNodes;
    if (nodes.length === 0 ||
        (nodes.length === 1 && nodes[0].nodeType === Node.TEXT_NODE)) {
      return false;
    }
    const offset = caretTextOffset();
    const text = editor.textContent;
    editor.textContent = text;
    if (offset !== null) {
      restoreCaretAt(offset);
    }
    return true;
  }

  function handleInput() {
    if (!canWrite()) {
      renderFromCrdt();
      return;
    }

    // Never diff against a mutated DOM: flatten it to plain text first.
    if (normalizeEditorDom()) {
      return;
    }

    // CRDT content is plain text with no newline normalisation, so
    // textContent (not innerText) is the correct "current" side of the diff.
    const current = editor.textContent;
    if (current === renderedText) {
      refreshCharCount();
      return;
    }

    // Guards against DOM/CRDT drift: nothing to do.
    if (current === crdt.content()) {
      renderedText = current;
      refreshCharCount();
      return;
    }

    let operations;
    try {
      operations = diffToOperations(renderedText, current);
    } catch (error) {
      showError('本地操作失败：' + (error && error.message ? error.message : error));
      renderFromCrdt();
      return;
    }

    // Local edits are already in the CRDT; do not re-render the DOM here or
    // the caret would jump.  Only persist the diff baseline and broadcast.
    renderedText = current;
    for (const operation of operations) {
      sendOperation(operation);
    }
    refreshCharCount();
  }

  /**
   * Clipboard paste: keep only text/plain.  text/html is never read, so the
   * editor cannot receive <img>/<span> nodes from clipboard data.  Inserting
   * through execCommand keeps the caret natural and lets the normal input
   * event drive diffToOperations().
   */
  function handlePaste(event) {
    event.preventDefault();
    const clipboardData = event.clipboardData;
    if (!clipboardData || !canWrite()) {
      return;
    }
    const text = clipboardData.getData('text/plain');
    if (!text) {
      // Clipboard holds only HTML/image data: insert nothing.
      return;
    }
    document.execCommand('insertText', false, text);
  }

  /**
   * Drag/drop: the same plain-text-only policy.  The default drop is always
   * prevented, so file and image drops are ignored.
   */
  function handleDrop(event) {
    event.preventDefault();
    const dataTransfer = event.dataTransfer;
    if (!dataTransfer || !canWrite()) {
      return;
    }
    const text = dataTransfer.getData('text/plain');
    if (!text) {
      return;
    }
    document.execCommand('insertText', false, text);
  }

  // ---- Remote input: apply -> re-render -----------------------------------

  function applyRemoteOperation(operation) {
    if (!operation || typeof operation !== 'object') {
      return;
    }
    try {
      crdt.applyRemote(operation);
    } catch (error) {
      showError('应用远程操作失败：' + (error && error.message ? error.message : error));
      return;
    }
    renderFromCrdt();
  }

  function renderFromCrdt() {
    const text = crdt.content();
    editor.textContent = text;
    renderedText = text;
    syncVisibleIds();
    refreshCharCount();
    moveCaretToEnd();
  }

  function moveCaretToEnd() {
    const selection = window.getSelection();
    if (!selection) {
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  // ---- WebSocket ----------------------------------------------------------

  let socket = null;
  let reconnectTimer = null;
  const outbox = [];

  function socketUrl(doc) {
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    // The token rides in the query string because browsers cannot attach an
    // Authorization header to a WebSocket handshake.
    const params = new URLSearchParams({
      siteId: siteId,
      lastLamport: String(crdt.lamportClock),
      token: authToken
    });
    return scheme + '://' + window.location.host +
      '/ws/doc/' + encodeURIComponent(doc) + '?' + params.toString();
  }

  function flushOutbox() {
    while (outbox.length > 0 &&
           socket &&
           socket.readyState === WebSocket.OPEN) {
      socket.send(outbox.shift());
    }
  }

  function sendOperation(operation) {
    const payload = JSON.stringify(operation);
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(payload);
    } else {
      // Reconnected later; the server will merge it after replaying history.
      outbox.push(payload);
    }
  }

  function handleFrame(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch (error) {
      showError('收到无法解析的服务端消息。');
      return;
    }
    if (!message || typeof message !== 'object') {
      return;
    }

    switch (message.type) {
      case 'WELCOME':
        clearError();
        setConnectionState('online', '已连接');
        if (!currentRole && roleNeedsConfirmation) {
          roleNeedsConfirmation = false;
          // The handshake only succeeds for an unclaimed document if it gave
          // this user the OWNER row, so this is safe to show immediately.
          currentRole = ROLE_OWNER;
          updateDocUi();
          applyEditorPermission();
          setNotice(docMessageEl,
            '已连接，你已成为文档 “' + currentDocId + '” 的 OWNER。', 'ok');
          void loadMembers(accessEpoch);
          void confirmClaim(accessEpoch);
        }
        break;
      case 'SYNC':
        applyRemoteOperation(message.operation);
        break;
      case 'INSERT':
      case 'DELETE':
        // Broadcast of another client's operation.
        applyRemoteOperation(message);
        break;
      case 'ERROR':
        setConnectionState('error', '服务端错误');
        showError('服务端错误：' + (message.message || '服务端返回错误。'));
        break;
      case 'AWARENESS':
      case 'AWARENESS_SNAPSHOT':
        // Presence is ephemeral UI state: hand it to presence.js, never apply
        // it to the CRDT.
        window.dispatchEvent(new CustomEvent('collabdoc:awareness', {
          detail: message
        }));
        break;
      default:
        break;
    }
  }

  /**
   * A WebSocket close before `open` means the HTTP upgrade was refused.
   * Browsers hide the status code (the close event only carries 1006), so ask
   * the role endpoint again: 401 clears the session, 200 with a null role
   * means "no permission" (the token is still valid), and an unreachable
   * server is retried.
   */
  async function handleHandshakeFailure(epoch) {
    const doc = currentDocId;
    const token = authToken;
    if (!doc || !token) {
      return;
    }
    setConnectionState('offline', '连接被拒绝，正在重新校验权限…');

    let response;
    try {
      response = await fetch(roleUrl(doc), {
        headers: authHeaders(),
        cache: 'no-store'
      });
    } catch (error) {
      if (epoch !== accessEpoch || doc !== currentDocId || token !== authToken) {
        return;
      }
      setConnectionState('offline', '无法连接服务器，2 秒后重试');
      setNotice(docMessageEl, '网络错误：无法连接服务器，正在重试…', 'error');
      scheduleReconnect();
      return;
    }

    if (epoch !== accessEpoch || doc !== currentDocId || token !== authToken) {
      return;
    }

    if (response.status === 401) {
      clearAuth('登录已失效，请重新登录。', 'error');
      return;
    }
    if (response.status === 403) {
      showNoAccess(doc);
      return;
    }
    if (!response.ok) {
      setConnectionState('error', '服务端错误');
      setNotice(docMessageEl,
        '服务端错误：无法重新校验权限（HTTP ' + response.status + '），2 秒后重试。',
        'error');
      scheduleReconnect();
      return;
    }

    const body = await readJson(response);
    if (epoch !== accessEpoch || doc !== currentDocId) {
      return;
    }
    if (!body) {
      setConnectionState('error', '服务端响应异常');
      scheduleReconnect();
      return;
    }

    const role = normalizeRole(body.role);
    if (role) {
      currentRole = role;
      accessDenied = false;
      updateDocUi();
      applyEditorPermission();
      setConnectionState('offline', '连接中断，2 秒后重连…');
      scheduleReconnect();
      return;
    }

    // 403, or 200 with a null role: the token is valid but this document is
    // not shared with the user.  Keep the token; explain the real problem.
    // This message is deliberately different from the 401 "session expired"
    // message above.
    showNoAccess(doc);
  }

  function disconnect() {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (!socket) {
      return;
    }
    const previous = socket;
    socket = null; // Detach handlers so the old socket cannot drive state.
    previous.onopen = null;
    previous.onmessage = null;
    previous.onerror = null;
    previous.onclose = null;
    try {
      previous.close();
    } catch (ignored) {
      // Already closed.
    }
  }

  function scheduleReconnect() {
    if (!authToken || !currentDocId || reconnectTimer !== null) {
      return;
    }
    reconnectTimer = window.setTimeout(function () {
      reconnectTimer = null;
      connect();
    }, RECONNECT_DELAY_MS);
  }

  function connect() {
    if (!authToken || !currentDocId) {
      // Logged out / no document: never open a WebSocket.
      setConnectionState('locked', '未登录');
      return;
    }

    disconnect();
    setConnectionState('connecting', '连接中…');
    clearError();

    let ws;
    try {
      ws = new WebSocket(socketUrl(currentDocId));
    } catch (error) {
      setConnectionState('offline', '无法建立连接，2 秒后重试');
      scheduleReconnect();
      return;
    }
    socket = ws;
    const epoch = accessEpoch;
    let opened = false;

    ws.onopen = function () {
      if (socket !== ws) {
        return;
      }
      opened = true;
      // Operations produced while offline.
      flushOutbox();
    };

    ws.onmessage = function (event) {
      if (socket !== ws) {
        return;
      }
      if (typeof event.data === 'string') {
        handleFrame(event.data);
      }
    };

    ws.onerror = function () {
      if (socket !== ws || !opened) {
        // A refused handshake fires onerror; onclose below decides whether it
        // was auth, permission or a dead server.
        return;
      }
      setConnectionState('offline', '连接出错');
    };

    ws.onclose = function () {
      if (socket !== ws) {
        return;
      }
      socket = null;
      if (!opened) {
        // The upgrade was refused before the socket became usable.
        void handleHandshakeFailure(epoch);
        return;
      }
      setConnectionState('offline', '已断开，2 秒后重连…');
      // The next handshake carries the latest Lamport clock, so the server
      // replays missed operations as SYNC frames.
      scheduleReconnect();
    };
  }

  // ---- Boot ---------------------------------------------------------------

  // P4: site id and raw role are diagnostic only.
  try {
    var debugMode = new URLSearchParams(window.location.search).get('debug') === '1';
    if (debugMode) {
      var debugItems = document.querySelectorAll('#statusbar .status-debug');
      for (var di = 0; di < debugItems.length; di++) {
        debugItems[di].hidden = false;
      }
    }
  } catch (err) { /* ignore: status bar simply stays tidy */ }

  editor.addEventListener('input', handleInput);
  editor.addEventListener('paste', handlePaste);
  editor.addEventListener('drop', handleDrop);

  authForm.addEventListener('submit', function (event) {
    event.preventDefault();
    submitAuth(authMode);
  });
  // The active mode button submits; the other one switches modes. aria-pressed
  // mirrors the mode for assistive technology.
  loginButton.addEventListener('click', function (event) {
    if (authMode !== 'login') {
      event.preventDefault();
      setAuthMode('login');
    }
  });
  registerButton.addEventListener('click', function (event) {
    if (authMode !== 'register') {
      event.preventDefault();
      setAuthMode('register');
    }
  });
  logoutButton.addEventListener('click', function () {
    clearAuth('已退出登录。', 'info');
  });

  docForm.addEventListener('submit', function (event) {
    event.preventDefault();
    const value = docInput.value.trim();
    if (!value) {
      setNotice(docMessageEl, '请输入文档 ID。', 'error');
      docInput.focus();
      return;
    }
    const mode = value === currentDocId ? 'none' : 'push';
    enterDoc(value, { history: mode });
  });

  docNewButton.addEventListener('click', function () {
    if (!authToken) {
      setNotice(authMessageEl, '请先登录。', 'error');
      return;
    }
    enterDoc(newPrivateDocId(), { history: 'push' });
  });

  grantForm.addEventListener('submit', submitGrant);

  window.addEventListener('popstate', function () {
    const urlDoc = readDocFromUrl();
    if (!authToken) {
      currentDocId = urlDoc;
      updateDocUi();
      return;
    }
    const target = urlDoc || authUsername;
    if (!target || target === currentDocId) {
      return;
    }
    enterDoc(target, { history: 'none' });
  });

  setAuthMode('login', { keepNotice: true });
  applyAuthState();
  refreshCharCount();

  const initialDoc = readDocFromUrl() || authUsername;
  if (authToken && initialDoc) {
    enterDoc(initialDoc, { history: 'replace' });
  } else if (authToken) {
    // A token is stored but no document/username can be derived from it.
    clearAuth('登录状态异常，请重新登录。', 'error');
  } else {
    setNotice(authMessageEl, '请先登录或注册，然后开始协同编辑。', 'info');
  }

  // ---- Comment anchor flash (WO-22) ---------------------------------------
  //
  // comments.js asks the bridge to point at a comment's stored CharId.  The
  // CharId is mapped back to an index in visibleIds (the same technique
  // presence.js uses for remote carets), measured in the DOM, and drawn as an
  // absolutely positioned bar over the editor area.  The marker is decorative:
  // it never touches #editor's textContent or the selection.

  let anchorFlashTimer = 0;
  // Set by the event listener during a synchronous dispatch; flashAnchor()
  // reads it to return true/false while still emitting a real CustomEvent.
  let anchorFlashHandled = false;

  /** Index of `anchor` in visibleIds, or -1 when it is not visible. */
  function visibleIndexFor(anchor) {
    if (!anchor || typeof anchor.lamport !== 'number' ||
        typeof anchor.siteId !== 'string') {
      return -1;
    }
    for (let i = 0; i < visibleIds.length; i += 1) {
      const id = visibleIds[i];
      if (id && id.lamport === anchor.lamport && id.siteId === anchor.siteId) {
        return i;
      }
    }
    return -1;
  }

  /**
   * Geometry of the character at `anchor` in .editor-area content space.
   * Returns {left, top, height} or null when the character is not present.
   */
  function anchorRectOf(anchor) {
    if (!anchor || typeof anchor.lamport !== 'number' ||
        typeof anchor.siteId !== 'string') {
      return null;
    }
    const offset = visibleIndexFor(anchor);
    if (offset < 0 || !editorArea) return null;
    const textNode = editor.firstChild;
    if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return null;
    const length = textNode.textContent.length;
    if (offset >= length) return null;
    const range = document.createRange();
    try {
      range.setStart(textNode, offset);
      range.setEnd(textNode, offset + 1);
    } catch (error) {
      return null;
    }
    const rect = range.getBoundingClientRect();
    if (!rect) return null;
    const areaRect = editorArea.getBoundingClientRect();
    let height = rect.height;
    if (!height) {
      const lineHeight = parseFloat(window.getComputedStyle(editor).lineHeight);
      height = lineHeight || 20;
    }
    return {
      left: rect.left - areaRect.left + editorArea.scrollLeft,
      top: rect.top - areaRect.top + editorArea.scrollTop,
      height: Math.max(height, 12),
      // Right edge of the writing column, in the same space, for the pins.
      edge: editor.offsetLeft + editor.offsetWidth - editorArea.scrollLeft
    };
  }

  /** Shows the marker at `anchor`; returns false without flashing when lost. */
  function flashAnchorAt(anchor, orphaned) {
    if (orphaned === true) {
      return false;
    }
    if (!anchorFlashEl) {
      return false;
    }
    // Coordinates are relative to .editor-area's padding box and expressed in
    // scrollable-content space, matching the remote-caret overlay.
    const rect = anchorRectOf(anchor);
    if (!rect) {
      return false;
    }
    const left = rect.left;
    const top = rect.top;
    const height = rect.height;

    anchorFlashEl.style.left = left + 'px';
    anchorFlashEl.style.top = top + 'px';
    anchorFlashEl.style.height = height + 'px';

    // Restart the pulse even when the same marker is clicked twice.
    anchorFlashEl.classList.remove('active');
    void anchorFlashEl.offsetWidth;
    anchorFlashEl.classList.add('active');

    // Bring the marker into view when it landed outside the visible box.
    const viewTop = editorArea.scrollTop;
    const viewBottom = viewTop + editorArea.clientHeight;
    if (top < viewTop) {
      editorArea.scrollTop = Math.max(0, top - 32);
    } else if (top + height > viewBottom) {
      editorArea.scrollTop = top + height - editorArea.clientHeight + 32;
    }

    if (anchorFlashTimer) {
      window.clearTimeout(anchorFlashTimer);
    }
    anchorFlashTimer = window.setTimeout(function () {
      anchorFlashTimer = 0;
      anchorFlashEl.classList.remove('active');
    }, ANCHOR_FLASH_MS);

    return true;
  }

  window.addEventListener(FOCUS_ANCHOR_EVENT, function (event) {
    const detail = event && event.detail ? event.detail : null;
    if (!detail || typeof detail !== 'object') {
      anchorFlashHandled = false;
      return;
    }
    anchorFlashHandled = flashAnchorAt(
      { lamport: detail.lamport, siteId: detail.siteId },
      detail.orphaned === true);
  });

  // ---- Comments bridge (WO-16) -------------------------------------------
  //
  // The comments panel (comments.js) needs read access to the current session
  // and to the character under the caret.  Everything else stays private to
  // this IIFE.

  /**
   * Returns the CharId ({lamport, siteId}) of the character at the current
   * caret, or null when the caret is outside #editor or the document is empty.
   * The editor renders the document as a single text node, so the DOM caret
   * offset is also the index into visibleIds.  A caret at the very end maps to
   * the last visible character.
   */
  function anchorAtCaret() {
    try {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) {
        return null;
      }
      if (visibleIds.length === 0) {
        return null;
      }

      const range = selection.getRangeAt(0);
      const node = range.startContainer;
      if (!node || (node !== editor && !editor.contains(node))) {
        return null;
      }

      let offset;
      if (node === editor) {
        // Element-level range: offset is a child index.  With the single text
        // node this is either before the text (start) or after it (end).
        offset = range.startOffset === 0 ? 0 : editor.textContent.length;
      } else if (node.nodeType === 3) {
        offset = range.startOffset;
      } else {
        return null;
      }

      if (offset === visibleIds.length) {
        return visibleIds[visibleIds.length - 1] || null;
      }
      if (offset >= 0 && offset < visibleIds.length) {
        return visibleIds[offset] || null;
      }
      return null;
    } catch (error) {
      return null;
    }
  }

  window.CollabDocBridge = {
    getSession: function () {
      return {
        docId: currentDocId,
        token: authToken,
        username: authUsername,
        role: currentRole
      };
    },
    getAnchor: anchorAtCaret,

    /**
     * Dispatches `<app>:focus-anchor` and reports synchronously whether the
     * marker was actually shown.  `anchor` is a {lamport, siteId} CharId;
     * `orphaned` comes from the comment.  A false return means the anchor is
     * gone or not part of this replica, so the caller can show a fallback.
     */
    flashAnchor: function (anchor, orphaned) {
      if (!anchor || typeof anchor.lamport !== 'number' ||
          typeof anchor.siteId !== 'string') {
        return false;
      }
      anchorFlashHandled = false;
      try {
        window.dispatchEvent(new CustomEvent(FOCUS_ANCHOR_EVENT, {
          detail: {
            lamport: anchor.lamport,
            siteId: anchor.siteId,
            orphaned: orphaned === true
          }
        }));
      } catch (error) {
        return false;
      }
      return anchorFlashHandled === true;
    },

    /**
     * WO-37b: geometry of a comment anchor in .editor-area content space, or
     * null when the character is no longer visible.  Read-only: comments.js
     * draws its inline marks from this, so the math lives here once.
     */
    getAnchorRect: function (anchor) {
      return anchorRectOf(anchor);
    },

    /**
     * Sends one ephemeral AWARENESS_UPDATE frame.  Awareness is never queued:
     * when the socket is not OPEN the update is simply dropped, because a
     * stale caret position would be worse than none.
     */
    sendAwareness: function (cursor, selectionEnd) {
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        return;
      }
      try {
        socket.send(JSON.stringify({
          type: 'AWARENESS_UPDATE',
          cursor: cursor || null,
          selectionEnd: selectionEnd === undefined ? null : selectionEnd
        }));
      } catch (error) {
        // Ephemeral: a failed presence send must never disturb editing.
      }
    },

    /** Plain copy of the visible CharIds, index i = i-th DOM character. */
    getVisibleIds: function () {
      return visibleIds.map(function (id) {
        return { lamport: id.lamport, siteId: id.siteId };
      });
    }
  };
})();
