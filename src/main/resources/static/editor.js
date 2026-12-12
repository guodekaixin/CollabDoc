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

  // WO-STYLE-PHASE2: inline style toolbar.  Every lookup is null-guarded so an
  // older index.html (or a stripped-down embed) still boots.
  const styleToolbar = document.getElementById('style-toolbar');
  const styleBoldButton = document.getElementById('style-bold');
  const styleItalicButton = document.getElementById('style-italic');
  const styleUnderlineButton = document.getElementById('style-underline');
  const styleSizeSelect = document.getElementById('style-size');
  const styleColorInput = document.getElementById('style-color');

  // WO-STYLE-PHASE3: paragraph attribute toolbar.  ui-select.js wraps these
  // native selects on boot; only the <select> ids are referenced here.
  const paragraphAlignSelect = document.getElementById('paragraph-align');
  const paragraphIndentSelect = document.getElementById('paragraph-indent');
  const paragraphSpaceBeforeSelect = document.getElementById('paragraph-space-before');
  const paragraphSpaceAfterSelect = document.getElementById('paragraph-space-after');
  const paragraphLineHeightSelect = document.getElementById('paragraph-line-height');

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

  // WO-STYLE-PHASE2: character-anchored inline styles.  Key is
  // "lamport|siteId" (the CharId), value maps attr -> winning write:
  //   { bold: {value: "true", lamport: 7, siteId: "c-abc"} , ... }
  // Merging is last-writer-wins on (lamport, siteId), mirroring StyleService.
  const charStyles = new Map();
  // Separate Lamport clock for style writes.  It must not advance the RGA
  // clock: the handshake's lastLamport drives text SYNC, and an inflated value
  // would make the server skip operations this replica has not seen yet.
  let styleLamportClock = 0;
  const STYLE_BATCH_MAX = 500;
  const STYLE_ATTRS = new Set([
    'bold', 'italic', 'underline', 'fontSize', 'color',
    'paragraph.align', 'paragraph.indent', 'paragraph.spaceBefore',
    'paragraph.spaceAfter', 'paragraph.lineHeight'
  ]);
  const INLINE_STYLE_ATTRS = ['bold', 'italic', 'underline', 'fontSize', 'color'];

  // WO-STYLE-PHASE3: paragraph attributes are anchored to the paragraph's
  // first visible CharId.  The sets below are the only values that may reach
  // an element's style="" (and the values the toolbar offers).
  const PARAGRAPH_ALIGN_VALUES = new Set(['left', 'center', 'right', 'justify']);
  const PARAGRAPH_INDENT_VALUES = new Set(['0', '1', '2', '3', '4']);
  const PARAGRAPH_SPACE_VALUES = new Set(['0', '4', '8', '12', '16', '24']);
  const PARAGRAPH_LINE_HEIGHT_VALUES = new Set(['1', '1.25', '1.5', '1.75', '2']);
  // The wire protocol requires a non-empty value, so "默认" writes the
  // attribute's neutral value instead of deleting the row.  1.75 matches the
  // .editor base line-height.
  const PARAGRAPH_DEFAULT_VALUES = {
    'paragraph.align': 'left',
    'paragraph.indent': '0',
    'paragraph.spaceBefore': '0',
    'paragraph.spaceAfter': '0',
    'paragraph.lineHeight': '1.75'
  };
  // One select per paragraph attribute, in toolbar order.
  const PARAGRAPH_CONTROLS = [
    [paragraphAlignSelect, 'paragraph.align', PARAGRAPH_ALIGN_VALUES],
    [paragraphIndentSelect, 'paragraph.indent', PARAGRAPH_INDENT_VALUES],
    [paragraphSpaceBeforeSelect, 'paragraph.spaceBefore', PARAGRAPH_SPACE_VALUES],
    [paragraphSpaceAfterSelect, 'paragraph.spaceAfter', PARAGRAPH_SPACE_VALUES],
    [paragraphLineHeightSelect, 'paragraph.lineHeight', PARAGRAPH_LINE_HEIGHT_VALUES]
  ];
  // Selection saved before a toolbar control steals focus (the native colour
  // picker and the custom select do).  Only consulted when the live selection
  // is no longer inside #editor.
  let toolbarSavedSelection = null;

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
      syncStyleToolbarPermission();
      return;
    }
    if (currentRole === ROLE_OWNER || currentRole === ROLE_EDITOR) {
      unlockEditor();
      syncStyleToolbarPermission();
      return;
    }
    if (currentRole === ROLE_VIEWER) {
      lockEditor('viewer');
      syncStyleToolbarPermission();
      return;
    }
    // Signed in, but this document is not shared with the user.
    lockEditor('blocked');
    syncStyleToolbarPermission();
  }

  /**
   * WO-STYLE-PHASE2: VIEWER (and locked/blocked) sessions may look at styles
   * but must not operate the toolbar.  The native select is also hidden by
   * ui-select.js, so the wrapper carries aria-disabled and CSS removes its
   * pointer events.
   */
  function syncStyleToolbarPermission() {
    const writable = canWrite();
    if (styleToolbar) {
      styleToolbar.setAttribute('aria-disabled', writable ? 'false' : 'true');
    }
    [styleBoldButton, styleItalicButton, styleUnderlineButton,
      styleSizeSelect, styleColorInput,
      paragraphAlignSelect, paragraphIndentSelect,
      paragraphSpaceBeforeSelect, paragraphSpaceAfterSelect,
      paragraphLineHeightSelect].forEach(function (el) {
      if (el) {
        el.disabled = !writable;
      }
    });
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
    syncStyleToolbarPermission();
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

  // ---- Paragraph text model (WO-STYLE-PHASE3) ----------------------------
  //
  // #editor renders one <div data-paragraph="1"> per '\n'-separated segment.
  // The separator itself is implicit: it is never a text node, but it is a
  // real character in the CRDT.  editorPlainText() reconstructs the document
  // text (and therefore its length) from the block structure, which keeps flat
  // offsets aligned with visibleIds for diffing, carets and anchors.

  /** True for one of the paragraph containers this editor generates. */
  function isParagraphBlockNode(node) {
    return node.nodeType === Node.ELEMENT_NODE &&
      node.getAttribute('data-paragraph') === '1';
  }

  /**
   * Top-level layout of #editor: each entry knows its start/end offset in the
   * reconstructed plain text.  An implicit '\n' sits between two adjacent
   * paragraph blocks, so a block after another one starts one character later.
   */
  function editorPlainLayout() {
    const entries = [];
    let position = 0;
    let previousWasParagraph = false;
    for (const node of editor.childNodes) {
      const isParagraph = isParagraphBlockNode(node);
      if (isParagraph && previousWasParagraph) {
        position += 1;
      }
      const length = (node.textContent || '').length;
      entries.push({
        node: node,
        isParagraph: isParagraph,
        start: position,
        end: position + length
      });
      position += length;
      previousWasParagraph = isParagraph;
    }
    return { entries: entries, length: position };
  }

  /**
   * The full document text represented by #editor.  Paragraph blocks are
   * separated by one '\n'; other top-level nodes (a flattened text node, a
   * legacy style run) contribute their text verbatim.
   */
  function editorPlainText() {
    let text = '';
    let previousWasParagraph = false;
    for (const node of editor.childNodes) {
      const isParagraph = isParagraphBlockNode(node);
      if (isParagraph && previousWasParagraph) {
        text += '\n';
      }
      text += node.textContent || '';
      previousWasParagraph = isParagraph;
    }
    return text;
  }

  /**
   * Flat plain-text offset for a DOM boundary inside #editor, measured with
   * the same implicit-newline rules as editorPlainText().  Returns null when
   * the boundary is outside the editor.
   */
  function plainTextOffsetOf(container, offset) {
    if (!container) {
      return null;
    }
    if (container !== editor && !editor.contains(container)) {
      return null;
    }
    const layout = editorPlainLayout();
    if (container === editor) {
      if (offset < 0 || offset > editor.childNodes.length) {
        return null;
      }
      if (offset >= layout.entries.length) {
        return layout.length;
      }
      return layout.entries[offset].start;
    }
    let top = container;
    while (top.parentNode && top.parentNode !== editor) {
      top = top.parentNode;
    }
    if (top.parentNode !== editor) {
      return null;
    }
    let entry = null;
    for (const item of layout.entries) {
      if (item.node === top) {
        entry = item;
        break;
      }
    }
    if (!entry) {
      return null;
    }
    if (container === top && top.nodeType === Node.TEXT_NODE) {
      return entry.start +
        Math.min(Math.max(offset, 0), (top.textContent || '').length);
    }
    try {
      const range = document.createRange();
      range.selectNodeContents(top);
      range.setEnd(container, offset);
      return entry.start + range.toString().length;
    } catch (error) {
      return null;
    }
  }

  /** Paragraph [start, end) range holding `offset` in a plain-text string. */
  function paragraphBoundsAt(text, offset) {
    const target = Math.max(0, Math.min(offset, text.length));
    let start = 0;
    for (let i = 0; i <= text.length; i += 1) {
      if (i === text.length || text.charAt(i) === '\n') {
        if (target <= i && target >= start) {
          return { start: start, end: i };
        }
        start = i + 1;
      }
    }
    return { start: text.length, end: text.length };
  }

  /**
   * CharId a paragraph's attributes are stored on: its first visible
   * character.  An empty paragraph uses the preceding '\n' character, so
   * attributes survive a paragraph that currently has no text.  An empty
   * first paragraph has neither and returns null.
   */
  function paragraphAnchorForText(text, offset) {
    if (visibleIds.length !== text.length) {
      return null;
    }
    const bounds = paragraphBoundsAt(text, offset);
    if (bounds.start < bounds.end) {
      return visibleIds[bounds.start] || null;
    }
    if (bounds.start > 0) {
      return visibleIds[bounds.start - 1] || null;
    }
    return null;
  }

  function paragraphAnchorForOffset(offset) {
    return paragraphAnchorForText(editorPlainText(), offset);
  }

  /** Raw paragraph.* values stored on `anchor` ('' when unset). */
  function paragraphStyleOf(anchor) {
    const style = {
      align: '',
      indent: '',
      spaceBefore: '',
      spaceAfter: '',
      lineHeight: ''
    };
    if (!anchor) {
      return style;
    }
    style.align = styleValueOf(anchor, 'paragraph.align');
    style.indent = styleValueOf(anchor, 'paragraph.indent');
    style.spaceBefore = styleValueOf(anchor, 'paragraph.spaceBefore');
    style.spaceAfter = styleValueOf(anchor, 'paragraph.spaceAfter');
    style.lineHeight = styleValueOf(anchor, 'paragraph.lineHeight');
    return style;
  }

  /** CSS for a paragraph block; only whitelisted values are ever emitted. */
  function cssTextForParagraph(style) {
    const parts = [];
    if (PARAGRAPH_ALIGN_VALUES.has(style.align)) {
      parts.push('text-align:' + style.align);
    }
    if (PARAGRAPH_INDENT_VALUES.has(style.indent)) {
      parts.push('text-indent:' + style.indent + 'em');
    }
    if (PARAGRAPH_SPACE_VALUES.has(style.spaceBefore)) {
      parts.push('margin-top:' + style.spaceBefore + 'px');
    }
    if (PARAGRAPH_SPACE_VALUES.has(style.spaceAfter)) {
      parts.push('margin-bottom:' + style.spaceAfter + 'px');
    }
    if (PARAGRAPH_LINE_HEIGHT_VALUES.has(style.lineHeight)) {
      parts.push('line-height:' + style.lineHeight);
    }
    return parts.join(';');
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
    charStyles.clear();
    styleLamportClock = 0;
    toolbarSavedSelection = null;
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
   * Text offset of the caret inside #editor, measured in characters of
   * editorPlainText().  Returns null when the selection is not inside the
   * editor.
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
    return plainTextOffsetOf(node, range.startOffset);
  }

  /** DOM position for `offset` characters into one top-level node's text. */
  function positionInsideNode(node, offset) {
    const limit = Math.max(0, offset);
    if (node.nodeType === Node.TEXT_NODE) {
      return {
        node: node,
        offset: Math.min(limit, node.textContent.length)
      };
    }
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, null);
    let remaining = limit;
    let last = null;
    let textNode = walker.nextNode();
    while (textNode) {
      const length = textNode.textContent.length;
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
    // Empty paragraph block: the container itself is the only position.
    return { node: node, offset: 0 };
  }

  /**
   * Maps a flat character offset into editorPlainText() to a DOM position.
   * The implicit '\n' between paragraph blocks has no text node, so a boundary
   * offset resolves to the end of the preceding paragraph.  An end-of-text
   * offset returns the last node's end; an empty editor returns (editor, 0).
   */
  function textPositionAt(offset) {
    const target = Math.max(0, offset);
    const layout = editorPlainLayout();
    if (!layout.entries.length) {
      return { node: editor, offset: 0 };
    }
    for (const entry of layout.entries) {
      if (target < entry.start) {
        continue;
      }
      if (target <= entry.end) {
        return positionInsideNode(entry.node, target - entry.start);
      }
    }
    const last = layout.entries[layout.entries.length - 1];
    return positionInsideNode(last.node, last.end - last.start);
  }

  /** Flat [start, end) character offsets of the selection inside #editor. */
  function captureSelectionOffsets() {
    try {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) {
        return null;
      }
      const range = selection.getRangeAt(0);
      const startContainer = range.startContainer;
      const endContainer = range.endContainer;
      if (!startContainer || (startContainer !== editor && !editor.contains(startContainer)) ||
          !endContainer || (endContainer !== editor && !editor.contains(endContainer))) {
        return null;
      }
      const start = plainTextOffsetOf(startContainer, range.startOffset);
      const end = plainTextOffsetOf(endContainer, range.endOffset);
      if (start === null || end === null) {
        return null;
      }
      return { start: Math.min(start, end), end: Math.max(start, end) };
    } catch (error) {
      return null;
    }
  }

  /** Restores a flat [start, end) selection across the rendered runs. */
  function restoreSelection(start, end) {
    const selection = window.getSelection();
    if (!selection) {
      return;
    }
    const startPos = textPositionAt(start);
    const endPos = textPositionAt(end);
    if (!startPos || !endPos) {
      return;
    }
    const range = document.createRange();
    try {
      range.setStart(startPos.node, startPos.offset);
      range.setEnd(endPos.node, endPos.offset);
    } catch (error) {
      return;
    }
    selection.removeAllRanges();
    selection.addRange(range);
  }

  /** Puts the caret `offset` characters into the rendered editor text. */
  function restoreCaretAt(offset) {
    const selection = window.getSelection();
    if (!selection) {
      return;
    }
    const position = Math.max(0, Math.min(offset, editorPlainText().length));
    const target = textPositionAt(position);
    const range = document.createRange();
    range.setStart(target.node, target.offset);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  /** True for a span this editor generated as a style run. */
  function isStyleRunNode(node) {
    return node.nodeType === Node.ELEMENT_NODE &&
      node.tagName === 'SPAN' &&
      node.getAttribute('data-style-run') === '1';
  }

  /**
   * Repairs a polluted editor DOM.  A rich-text paste (from before this
   * handler existed, or a browser that ignores the paste hook) or a non-text
   * drop can leave <div>/<span>/<img> nodes behind.  Our own style-run spans
   * are legitimate; everything else is flattened back to text.
   *
   * Returns true when the DOM was rewritten; the caller must then wait for the
   * next input event before diffing, so the caret stays where the user left it.
   */
  /** True when a paragraph block only holds text and our own style runs. */
  function paragraphBlockIsClean(node) {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE || isStyleRunNode(child)) {
        continue;
      }
      return false;
    }
    return true;
  }

  function normalizeEditorDom() {
    const nodes = editor.childNodes;
    let polluted = false;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node.nodeType === Node.TEXT_NODE || isStyleRunNode(node)) {
        continue;
      }
      // WO-STYLE-PHASE3: paragraph blocks are legitimate top-level nodes.
      if (isParagraphBlockNode(node) && paragraphBlockIsClean(node)) {
        continue;
      }
      polluted = true;
      break;
    }
    if (!polluted) {
      return false;
    }
    const offset = caretTextOffset();
    const text = editorPlainText();
    editor.textContent = text;
    // If the text still matches the replica (nothing new was pasted in), the
    // flattening lost paragraph/style structure that is safe to rebuild now.
    if (text === crdt.content()) {
      syncVisibleIds();
      renderStyledContent(text);
      renderedText = text;
    }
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

    // CRDT content is plain text with no newline normalisation, so the
    // reconstructed block text (not innerText) is the correct "current" side
    // of the diff: it restores the implicit '\n' between paragraph blocks.
    const current = editorPlainText();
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

    // New characters inherit the inline style of the character they were
    // inserted after.  Generated before renderedText changes, because the
    // refId lookup reads visibleIds/charStyles only.
    const styleOps = inheritedStyleOps(operations);

    // Local edits are already in the CRDT; do not re-render the DOM here or
    // the caret would jump.  Only persist the diff baseline and broadcast.
    renderedText = current;
    for (const operation of operations) {
      sendOperation(operation);
    }
    if (styleOps.length) {
      // Apply locally first so the re-render below paints the inherited style,
      // then push the batch.  The selection is restored around the new text.
      for (const op of styleOps) {
        mergeStyleOp(op);
      }
      sendStyleOps(styleOps);
      renderFromCrdtPreservingSelection();
    }
    refreshCharCount();
  }

  /**
   * Style operations for the characters an edit just inserted.  The whole
   * inserted run inherits the effective style at the change point, taken from
   * the first INSERT's refId.  A run inserted into bold text therefore stays
   * bold without each paste chunk having to be examined separately.
   */
  function inheritedStyleOps(operations) {
    const firstInsert = operations.find(function (op) {
      return op.type === 'INSERT';
    });
    if (!firstInsert || !firstInsert.refId) {
      return [];
    }
    const inherited = inlineStyleOf(firstInsert.refId);
    const attrs = INLINE_STYLE_ATTRS.filter(function (attr) {
      return Object.prototype.hasOwnProperty.call(inherited, attr);
    });
    if (!attrs.length) {
      return [];
    }
    const ops = [];
    for (const operation of operations) {
      if (operation.type !== 'INSERT') {
        continue;
      }
      for (const attr of attrs) {
        ops.push(makeStyleOp(operation.targetId, attr, inherited[attr]));
      }
    }
    return ops;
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

  // ---- Inline style model (WO-STYLE-PHASE2) -------------------------------

  function idKey(id) {
    return id.lamport + '|' + id.siteId;
  }

  function styleEntryFor(id) {
    return charStyles.get(idKey(id)) || null;
  }

  /** Raw winning value for one (character, attribute), or ''. */
  function styleValueOf(id, attr) {
    const entry = styleEntryFor(id);
    return entry && entry[attr] ? entry[attr].value : '';
  }

  /**
   * The inline attributes currently set on a character.  Only attributes that
   * were actually written appear; a stored "false" is kept so that inserting
   * after an explicitly non-bold character can inherit that fact.
   */
  function inlineStyleOf(id) {
    const entry = styleEntryFor(id);
    const style = {};
    if (!entry) {
      return style;
    }
    for (const attr of INLINE_STYLE_ATTRS) {
      if (entry[attr]) {
        style[attr] = entry[attr].value;
      }
    }
    return style;
  }

  /** CSS for a style map; values are re-validated before reaching style="". */
  function cssTextFor(style) {
    const parts = [];
    if (style.bold === 'true') parts.push('font-weight:700');
    if (style.italic === 'true') parts.push('font-style:italic');
    if (style.underline === 'true') parts.push('text-decoration:underline');
    if (typeof style.fontSize === 'string' &&
        /^\d+(\.\d+)?$/.test(style.fontSize)) {
      const size = Number(style.fontSize);
      if (size >= 8 && size <= 72) {
        parts.push('font-size:' + style.fontSize + 'px');
      }
    }
    if (typeof style.color === 'string' &&
        /^#[0-9a-fA-F]{6}$/.test(style.color)) {
      parts.push('color:' + style.color);
    }
    return parts.join(';');
  }

  /**
   * Rebuilds #editor from plain text plus the style tables.  Each
   * '\n'-separated segment becomes one `<div data-paragraph="1"
   * class="para-block">`; the separator itself is never a text node.  Inside a
   * block, consecutive characters with the same effective CSS share one
   * `<span data-style-run="1">` and unstyled runs stay plain text nodes.
   * editorPlainText() therefore stays byte-for-byte equal to `text`.
   */
  function renderStyledContent(text) {
    editor.textContent = '';
    if (!text) {
      return;
    }
    // The id map and the text can disagree while a buffered operation is
    // pending.  Paragraph blocks are still rendered, but without inline spans
    // or paragraph attributes (there is no CharId to anchor them to).
    const inSync = visibleIds.length === text.length;
    const segments = text.split('\n');
    const fragment = document.createDocumentFragment();
    let globalIndex = 0;
    for (const segment of segments) {
      const block = document.createElement('div');
      block.setAttribute('data-paragraph', '1');
      block.className = 'para-block';
      if (inSync) {
        const anchor = paragraphAnchorForText(text, globalIndex);
        const paragraphCss = anchor
          ? cssTextForParagraph(paragraphStyleOf(anchor))
          : '';
        if (paragraphCss) {
          block.setAttribute('style', paragraphCss);
        }
        let runCss = null;
        let runText = '';
        function flushRun() {
          if (!runText) {
            return;
          }
          if (runCss) {
            const span = document.createElement('span');
            span.setAttribute('data-style-run', '1');
            span.setAttribute('style', runCss);
            span.textContent = runText;
            block.appendChild(span);
          } else {
            block.appendChild(document.createTextNode(runText));
          }
          runText = '';
        }
        for (let i = 0; i < segment.length; i += 1) {
          const css = cssTextFor(inlineStyleOf(visibleIds[globalIndex + i]));
          if (css !== runCss) {
            flushRun();
            runCss = css;
          }
          runText += segment.charAt(i);
        }
        flushRun();
      } else if (segment) {
        block.textContent = segment;
      }
      fragment.appendChild(block);
      globalIndex += segment.length + 1;
    }
    editor.appendChild(fragment);
  }

  function renderFromCrdt() {
    const offsets = captureSelectionOffsets();
    const text = crdt.content();
    syncVisibleIds();
    renderStyledContent(text);
    renderedText = text;
    refreshCharCount();
    // A remote text frame must not yank the local caret to the end.  Restore
    // the flat offsets when the selection lived inside the editor; fall back
    // to the old behaviour only when it was elsewhere.
    if (offsets) {
      restoreSelection(offsets.start, offsets.end);
    } else {
      moveCaretToEnd();
    }
  }

  /**
   * Re-renders without losing the caret or the selection.  Remote style
   * frames and local style edits use this: the flat offsets survive the DOM
   * rewrite, including when the runs around them change.
   */
  function renderFromCrdtPreservingSelection() {
    const offsets = captureSelectionOffsets();
    const text = crdt.content();
    syncVisibleIds();
    renderStyledContent(text);
    renderedText = text;
    refreshCharCount();
    if (offsets) {
      restoreSelection(offsets.start, offsets.end);
    }
  }

  // ---- Style operations ---------------------------------------------------

  /** LWW merge of one wire StyleOp; true when the local table changed. */
  function mergeStyleOp(op) {
    if (!op || typeof op !== 'object') {
      return false;
    }
    const attr = op.attr;
    if (typeof attr !== 'string' || !STYLE_ATTRS.has(attr)) {
      return false;
    }
    const value = op.value;
    if (typeof value !== 'string' || value.length === 0 || value.length > 64) {
      return false;
    }
    const targetLamport = Number(op.targetLamport);
    const lamport = Number(op.lamport);
    if (!Number.isInteger(targetLamport) || targetLamport < 0 ||
        !Number.isInteger(lamport) || lamport < 0 ||
        typeof op.targetSiteId !== 'string' || !op.targetSiteId ||
        typeof op.siteId !== 'string' || !op.siteId) {
      return false;
    }

    const key = targetLamport + '|' + op.targetSiteId;
    let entry = charStyles.get(key);
    if (!entry) {
      entry = Object.create(null);
      charStyles.set(key, entry);
    }
    const existing = entry[attr];
    if (existing) {
      const newer = lamport > existing.lamport ||
        (lamport === existing.lamport && op.siteId > existing.siteId);
      if (!newer) {
        return false;
      }
    }
    entry[attr] = { value: value, lamport: lamport, siteId: op.siteId };
    if (lamport > styleLamportClock) {
      styleLamportClock = lamport;
    }
    return true;
  }

  /** Applies one or more remote style operations without moving the caret. */
  function applyRemoteStyleOps(ops) {
    if (!Array.isArray(ops)) {
      return;
    }
    let changed = false;
    for (const op of ops) {
      if (mergeStyleOp(op)) {
        changed = true;
      }
    }
    if (changed) {
      renderFromCrdtPreservingSelection();
      updateStyleToolbarState();
      updateParagraphToolbarState();
    }
  }

  /** Builds one local write; lamport is this replica's style clock. */
  function makeStyleOp(id, attr, value) {
    styleLamportClock += 1;
    return {
      docId: currentDocId,
      targetLamport: id.lamport,
      targetSiteId: id.siteId,
      attr: attr,
      value: String(value),
      lamport: styleLamportClock,
      siteId: siteId
    };
  }

  function sendStyleBatch(batch) {
    const payload = JSON.stringify({ type: 'STYLE_BATCH', ops: batch });
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(payload);
    } else {
      outbox.push(payload);
    }
  }

  /** Chunks at 500 operations per frame, the server's batch limit. */
  function sendStyleOps(ops) {
    for (let i = 0; i < ops.length; i += STYLE_BATCH_MAX) {
      sendStyleBatch(ops.slice(i, i + STYLE_BATCH_MAX));
    }
  }

  /** All style writes the selection still needs for one attribute/value. */
  function styleOpsForIds(ids, attr, value) {
    const ops = [];
    for (const id of ids) {
      if (styleValueOf(id, attr) === value) {
        continue;
      }
      ops.push(makeStyleOp(id, attr, value));
    }
    return ops;
  }

  /** Applies locally first, then sends; returns the number of writes. */
  function commitStyleOps(ops) {
    if (!ops.length) {
      return 0;
    }
    for (const op of ops) {
      mergeStyleOp(op);
    }
    sendStyleOps(ops);
    return ops.length;
  }

  /**
   * Fetches the authoritative style table after (re)connecting.  STYLE ops do
   * not join op_log/SYNC, so this whole-table pull is the recovery path after
   * a reconnect and the initial load after a page refresh.
   */
  async function loadStyles(epoch) {
    if (!authToken || !currentDocId) {
      return;
    }
    const doc = currentDocId;
    const token = authToken;
    let response;
    try {
      response = await fetch('/api/docs/' + encodeURIComponent(doc) + '/styles', {
        headers: authHeaders(),
        cache: 'no-store'
      });
    } catch (error) {
      return;
    }
    if (epoch !== accessEpoch || doc !== currentDocId || token !== authToken) {
      return;
    }
    if (!response.ok) {
      return;
    }
    const body = await readJson(response);
    if (epoch !== accessEpoch || doc !== currentDocId || token !== authToken) {
      return;
    }
    if (!Array.isArray(body)) {
      return;
    }
    let changed = false;
    for (const op of body) {
      if (mergeStyleOp(op)) {
        changed = true;
      }
    }
    if (changed) {
      renderFromCrdtPreservingSelection();
      updateStyleToolbarState();
      updateParagraphToolbarState();
    }
  }

  // ---- Style toolbar ------------------------------------------------------

  /** Flat selection offsets the toolbar should act on, or null. */
  function selectionForStyle() {
    const live = captureSelectionOffsets();
    if (live) {
      // An explicit collapsed caret inside the editor wins over a stale saved
      // range: the toolbar then reports "select text first" instead of acting
      // on a selection the user has already left.
      return live.start === live.end ? null : live;
    }
    if (toolbarSavedSelection &&
        toolbarSavedSelection.start !== toolbarSavedSelection.end) {
      return toolbarSavedSelection;
    }
    return null;
  }

  /** CharIds covered by the current (or saved) non-empty selection. */
  function selectedCharIds() {
    const offsets = selectionForStyle();
    if (!offsets) {
      return [];
    }
    const ids = [];
    const end = Math.min(offsets.end, visibleIds.length);
    for (let i = offsets.start; i < end; i += 1) {
      if (visibleIds[i]) {
        ids.push(visibleIds[i]);
      }
    }
    return ids;
  }

  /**
   * ui-select.js owns the visible trigger; a programmatic .value change does
   * not fire its own label sync, so mirror the selected option here.
   */
  function syncUiSelectLabel(select) {
    if (!select) {
      return;
    }
    const wrapper = select.parentElement;
    if (!wrapper || !wrapper.classList.contains('ui-select')) {
      return;
    }
    const label = wrapper.querySelector('.ui-select-label');
    const option = select.options[select.selectedIndex];
    if (label) {
      label.textContent = option ? option.textContent.trim() : '';
    }
  }

  function syncStyleSizeLabel() {
    syncUiSelectLabel(styleSizeSelect);
  }

  /**
   * Mirrors the selection's effective state onto the controls: pressed
   * buttons, one shared font size, one shared colour.  A mixed selection
   * shows an empty font size.
   */
  function updateStyleToolbarState() {
    if (!styleToolbar) {
      return;
    }
    const ids = selectedCharIds();
    const toggles = [
      ['bold', styleBoldButton],
      ['italic', styleItalicButton],
      ['underline', styleUnderlineButton]
    ];
    for (const pair of toggles) {
      const attr = pair[0];
      const button = pair[1];
      if (!button) {
        continue;
      }
      let pressed = false;
      if (ids.length) {
        pressed = ids.every(function (id) {
          return styleValueOf(id, attr) === 'true';
        });
      }
      button.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    }

    if (styleSizeSelect) {
      let size = '';
      if (ids.length) {
        const first = styleValueOf(ids[0], 'fontSize');
        const shared = ids.every(function (id) {
          return styleValueOf(id, 'fontSize') === first;
        });
        size = shared ? first : '';
      }
      if (styleSizeSelect.value !== size) {
        styleSizeSelect.value = size;
      }
      syncStyleSizeLabel();
    }

    if (styleColorInput && ids.length) {
      const first = styleValueOf(ids[0], 'color');
      const shared = ids.every(function (id) {
        return styleValueOf(id, 'color') === first;
      });
      if (shared && /^#[0-9a-fA-F]{6}$/.test(first)) {
        styleColorInput.value = first.toLowerCase();
      }
    }
  }

  function applyStyleAttribute(attr, value) {
    if (!canWrite()) {
      return;
    }
    const ids = selectedCharIds();
    if (!ids.length) {
      showToast('先选中文字', 'info');
      return;
    }
    const ops = styleOpsForIds(ids, attr, value);
    if (!commitStyleOps(ops)) {
      return;
    }
    renderFromCrdtPreservingSelection();
    updateStyleToolbarState();
  }

  function toggleStyleAttribute(attr) {
    const ids = selectedCharIds();
    if (!ids.length) {
      showToast('先选中文字', 'info');
      return;
    }
    const allSet = ids.every(function (id) {
      return styleValueOf(id, attr) === 'true';
    });
    applyStyleAttribute(attr, allSet ? 'false' : 'true');
  }

  // ---- Paragraph toolbar (WO-STYLE-PHASE3) --------------------------------

  /**
   * Paragraph commands act on the paragraph under the caret, so unlike
   * selectionForStyle() a collapsed caret is valid.  The saved toolbar
   * selection is the fallback for controls that move focus.
   */
  function selectionForParagraph() {
    const live = captureSelectionOffsets();
    if (live) {
      return live;
    }
    if (toolbarSavedSelection) {
      return toolbarSavedSelection;
    }
    return null;
  }

  /** Paragraph anchors covered by a flat [start, end) offset range. */
  function paragraphAnchorsForOffsets(start, end) {
    const text = editorPlainText();
    if (visibleIds.length !== text.length) {
      return [];
    }
    const anchors = [];
    const seen = Object.create(null);
    let bounds = { start: 0, end: 0 };
    for (let i = 0; i <= text.length; i += 1) {
      if (i !== text.length && text.charAt(i) !== '\n') {
        continue;
      }
      bounds = { start: bounds.start, end: i };
      const intersects = start === end
        ? (start >= bounds.start && start <= bounds.end)
        : (bounds.end > start && bounds.start < end) ||
          (bounds.start === bounds.end && bounds.start >= start && bounds.start < end);
      if (intersects) {
        const anchor = paragraphAnchorForText(text, bounds.start);
        if (anchor) {
          const key = idKey(anchor);
          if (!seen[key]) {
            seen[key] = true;
            anchors.push(anchor);
          }
        }
      }
      bounds = { start: i + 1, end: i + 1 };
    }
    return anchors;
  }

  /**
   * The "默认" option has no wire representation (values are non-empty), so it
   * writes the attribute's neutral value.  Unknown values are ignored.
   */
  function paragraphValueFor(attr, value) {
    let allowed = null;
    for (const control of PARAGRAPH_CONTROLS) {
      if (control[1] === attr) {
        allowed = control[2];
        break;
      }
    }
    if (allowed && allowed.has(value)) {
      return value;
    }
    if (!value) {
      return PARAGRAPH_DEFAULT_VALUES[attr] || null;
    }
    return null;
  }

  /** Mirrors the paragraph at the caret/selection onto the five selects. */
  function updateParagraphToolbarState() {
    const offsets = selectionForParagraph();
    const anchors = offsets
      ? paragraphAnchorsForOffsets(offsets.start, offsets.end)
      : [];
    for (const control of PARAGRAPH_CONTROLS) {
      const select = control[0];
      const attr = control[1];
      const allowed = control[2];
      if (!select) {
        continue;
      }
      let value = '';
      if (anchors.length) {
        const first = styleValueOf(anchors[0], attr);
        const shared = anchors.every(function (anchor) {
          return styleValueOf(anchor, attr) === first;
        });
        value = shared ? first : '';
      }
      if (!allowed.has(value)) {
        value = '';
      }
      if (select.value !== value) {
        select.value = value;
      }
      syncUiSelectLabel(select);
    }
  }

  function applyParagraphAttribute(attr, value) {
    if (!canWrite()) {
      return;
    }
    const offsets = selectionForParagraph();
    if (!offsets) {
      showToast('先把光标放到段落中', 'info');
      return;
    }
    const ids = paragraphAnchorsForOffsets(offsets.start, offsets.end);
    if (!ids.length) {
      showToast('先把光标放到段落中', 'info');
      return;
    }
    const normalized = paragraphValueFor(attr, value);
    if (!normalized) {
      return;
    }
    const ops = styleOpsForIds(ids, attr, normalized);
    if (!commitStyleOps(ops)) {
      return;
    }
    renderFromCrdtPreservingSelection();
    updateStyleToolbarState();
    updateParagraphToolbarState();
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
        // Styles are not part of the Operation/SYNC stream; pull the whole
        // table now (and after every reconnect) so reloads keep their styles.
        void loadStyles(accessEpoch);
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
      case 'STYLE_SET':
        // Legacy single-op frame: the message itself is the StyleOp.
        applyRemoteStyleOps([message]);
        break;
      case 'STYLE_BATCH':
        applyRemoteStyleOps(message.ops);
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

  // WO-STYLE-PHASE3: there is no undo stack.  Native undo would rewind the
  // DOM while the CRDT keeps its history, so both entry points are blocked
  // and the user is pointed at the version-history feature instead.
  const UNDO_NOTICE = '暂不支持撤销，请用版本历史恢复';
  function blockNativeUndo(event) {
    event.preventDefault();
    showToast(UNDO_NOTICE, 'info');
  }
  editor.addEventListener('keydown', function (event) {
    if ((event.ctrlKey || event.metaKey) && !event.altKey &&
        typeof event.key === 'string' && event.key.toLowerCase() === 'z') {
      blockNativeUndo(event);
    }
  });
  editor.addEventListener('beforeinput', function (event) {
    if (event.inputType === 'historyUndo') {
      blockNativeUndo(event);
    }
  });

  // Style toolbar: capture-phase mousedown runs before the control takes
  // focus, so the selection is remembered for controls that move focus (the
  // native colour picker, the custom select popup).  Buttons additionally
  // preventDefault so the browser never collapses the selection on click.
  function rememberToolbarSelection() {
    const offsets = captureSelectionOffsets();
    if (offsets) {
      toolbarSavedSelection = offsets;
    }
  }

  if (styleToolbar) {
    styleToolbar.addEventListener('mousedown', rememberToolbarSelection, true);
  }

  [
    [styleBoldButton, 'bold'],
    [styleItalicButton, 'italic'],
    [styleUnderlineButton, 'underline']
  ].forEach(function (pair) {
    const button = pair[0];
    const attr = pair[1];
    if (!button) {
      return;
    }
    button.addEventListener('mousedown', function (event) {
      event.preventDefault();
    });
    button.addEventListener('click', function () {
      toggleStyleAttribute(attr);
    });
  });

  if (styleSizeSelect) {
    styleSizeSelect.addEventListener('change', function () {
      const value = styleSizeSelect.value;
      if (value) {
        applyStyleAttribute('fontSize', value);
      }
    });
  }

  if (styleColorInput) {
    styleColorInput.addEventListener('change', function () {
      applyStyleAttribute('color', styleColorInput.value);
    });
  }

  // WO-STYLE-PHASE3: paragraph selects are wrapped by ui-select.js on boot.
  // The change event still fires on the hidden native <select>.
  PARAGRAPH_CONTROLS.forEach(function (control) {
    const select = control[0];
    const attr = control[1];
    if (!select) {
      return;
    }
    select.addEventListener('change', function () {
      applyParagraphAttribute(attr, select.value);
    });
  });

  document.addEventListener('selectionchange', function () {
    const offsets = captureSelectionOffsets();
    if (offsets && offsets.start !== offsets.end) {
      toolbarSavedSelection = offsets;
    }
    updateStyleToolbarState();
    updateParagraphToolbarState();
  });

  syncStyleToolbarPermission();
  updateStyleToolbarState();
  updateParagraphToolbarState();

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
    // Style runs split the text into several nodes; a flat offset has to be
    // mapped to whichever node (and run) holds the character.
    if (offset >= editorPlainText().length) return null;
    const startPos = textPositionAt(offset);
    const endPos = textPositionAt(offset + 1);
    if (!startPos || !endPos ||
        startPos.node.nodeType !== Node.TEXT_NODE ||
        endPos.node.nodeType !== Node.TEXT_NODE) {
      return null;
    }
    const range = document.createRange();
    try {
      range.setStart(startPos.node, startPos.offset);
      range.setEnd(endPos.node, endPos.offset);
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

      const node = selection.getRangeAt(0).startContainer;
      if (!node || (node !== editor && !editor.contains(node))) {
        return null;
      }

      // caretTextOffset() measures a flat character offset, so it stays
      // correct when style runs split the document into several text nodes.
      const offset = caretTextOffset();
      if (offset === null) {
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
    },

    // WO-STYLE-PHASE3: presence.js and comments.js measure the editor through
    // these methods, so the implicit '\n' between paragraph blocks counts as
    // one character exactly like it does for the diff.
    getPlainText: function () {
      return editorPlainText();
    },

    getCrdtContent: function () {
      return crdt.content();
    },

    getTextPosition: function (offset) {
      return textPositionAt(offset);
    }
  };
})();
