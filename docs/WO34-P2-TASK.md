# WO-34 / P2: Header refactor + login dialog (ATOMIC, 3 files)

Goal: Replace "login form crammed into the app header" with "app bar + login
dialog", per the frontend optimisation plan P2. This is the riskiest phase:
three files must change together or the header shows a permanently visible
login form.

Scope — exactly these 3 files, all in one atomic change:
- src/main/resources/static/index.html
- src/main/resources/static/style.css
- src/main/resources/static/editor.js
DO NOT touch any other file (no crdt.js, comments.js, presence.js, history.js,
layout.js, Java, docs, README). Do NOT commit or push.

Hard constraints (violating any = failure):
1. These ids MUST remain in the document and keep their exact id spelling
   (editor.js queries them by getElementById):
   auth-form, auth-fields, auth-username, auth-password, auth-login,
   auth-register, auth-logout, auth-user, auth-message.
   #auth-username keeps name="username", autocomplete="username",
   maxlength="64", required. #auth-password keeps its name/autocomplete/
   maxlength/required too. Keep ALL other attributes and values byte-identical
   when moving the form (each input has one extra vendor-style attribute):
   copy it verbatim, do not retype or invent it).
2. authForm submit listener, registerButton.click and logoutButton.click must
   keep working (editor.js Boot section ~1448-1458). Do not change submitAuth /
   clearAuth / setAuthBusy / enterDoc business logic — only "who is displayed
   where" and the dialog open/close/focus plumbing below.
3. applyAuthState() must be rewritten so hiding the form fields/buttons no
   longer drives the header. Its calls to updateDocUi / lockEditor /
   setConnectionState when logged out MUST be preserved.
4. Do not change URL protocol (?doc=) or localStorage keys. Keep aria-live
   polite status announcements.
5. Keep P0's design tokens and P1's editor rules intact. Keep the five
   .editor:empty::before content strings byte-identical.

What to do:

A. index.html
   - Replace header.app-header (currently ~line 11-53) with three segments in
     this order, using the EXACT existing ids:
     1) .brand: logo + h1 CollabDoc (keep as-is)
     2) .doc-summary: keep #doc-current and #doc-role exactly as-is
     3) .account:
        - logged out entry only: <button id="auth-open" class="auth-btn
          auth-btn-primary" type="button" aria-haspopup="dialog">Login</button>
          (use the Chinese label from the plan: "登录")
        - logged-in chip: <div id="account-menu" class="account-menu"
          role="group" aria-label="当前账户" hidden> containing
          <span id="account-avatar" class="account-avatar" aria-hidden="true">?</span>,
          <strong id="auth-user" class="account-name">未登录</strong>, and
          <button id="auth-logout" class="auth-btn auth-btn-ghost"
          type="button" hidden>退出</button>.
        - #auth-message goes inside the dialog form (see below), role=status
          aria-live=polite.
   - Move the entire #auth-form block (fields #auth-fields with #auth-username
     and #auth-password, #auth-message, and the #auth-login / #auth-register
     buttons) into a new dialog container placed AFTER the header (before
     .app-shell is fine; anywhere as a body child is fine). #auth-logout is
     NOT moved — it stays in the header chip.
     Dialog markup:
       <div id="auth-dialog" class="dialog" hidden>
         <div class="dialog-backdrop"></div>
         <div class="dialog-card" role="dialog" aria-modal="true"
              aria-labelledby="auth-dialog-title">
           <div class="dialog-head">
             <h2 id="auth-dialog-title">登录 CollabDoc</h2>
             <button id="auth-dialog-close" class="icon-btn" type="button"
                     aria-label="关闭登录窗口">×</button>
           </div>
           <p class="dialog-desc">登录后默认打开与用户名同名的私有文档；也可以输入文档 ID，打开所有者共享给你的文档。</p>
           [move #auth-form here verbatim: #auth-fields (username + password
            inputs with ALL original attributes), #auth-message, and an
            .auth-actions row with #auth-login (type=submit) and #auth-register
            (type=button). Keep the original Chinese button labels.]
         </div>
       </div>
   - Keep script order unchanged (crdt, editor, comments, presence, history,
     layout). Do not add new scripts.

B. style.css
   - Replace the .app-header / .auth-state* / horizontal .auth-form rules
     (roughly lines 120-283) with a single-line fixed-height (56px) app bar:
     .app-header { flex-wrap: nowrap; height: 56px; padding: 0 var(--space-5); }
     .brand flex:none; .doc-summary flex:1 1 auto min-width:0 with left border;
     .doc-current ellipsis max-width:38vw; .account margin-left:auto flex:none;
     .account-menu flex row; .account-avatar 28px round accent-soft;
     .account-name ellipsis max-width:160px. Remove .auth-state / .auth-state-label.
   - Append dialog styles at end of file:
     .dialog fixed inset 0 z-index 1100 flex center, padding 12vh 16px 16px;
     .dialog-backdrop absolute inset 0 background rgba(17,24,39,.45);
     .dialog-card relative width min(420px,100%) max-height 76vh overflow auto
       flex column gap var(--space-3) padding var(--space-5) background
       var(--surface) border 1px var(--border) border-radius var(--radius)
       box-shadow var(--shadow-md) animation dialog-in 160ms;
     @keyframes dialog-in { from { opacity:0; transform: translateY(-8px) }
       to { opacity:1; transform: translateY(0) } }
     .dialog-head flex row; .dialog-head h2 16px/700; .icon-btn 32px square
       transparent hover surface-hover; .dialog-desc 12px muted;
     .dialog .auth-form / .auth-fields / .auth-field flex column stretch full
       width; .dialog .auth-field input width 100% padding 9px 12px font 14px;
     .dialog .auth-actions flex gap var(--space-2); .dialog .auth-actions
       .auth-btn flex 1 1 auto padding 9px 14px;
     body.dialog-open { overflow: hidden; }
     @media (prefers-reduced-motion: reduce) { .dialog-card { animation: none } }
   - Update the <=640px header rules: .app-header height 52px padding 0 14px;
     .brand h1 display:none; .doc-summary no left border, .field-label hidden;
     .doc-current max-width 46vw; .account width auto margin-left auto;
     .account-name max-width 88px; .dialog padding 0 align-items flex-end;
     .dialog-card width 100% max-height 82vh radius var(--radius) var(--radius) 0 0;
     .dialog .auth-field input font-size 16px (iOS zoom avoidance).
     IMPORTANT: do not let the header wrap into multiple lines at any width.

C. editor.js
   - After the existing auth element refs (~line 56), add null-guarded refs:
     const authOpenButton = document.getElementById('auth-open');
     const accountMenu = document.getElementById('account-menu');
     const accountAvatarEl = document.getElementById('account-avatar');
     const authDialog = document.getElementById('auth-dialog');
     const authDialogClose = document.getElementById('auth-dialog-close');
   - Rewrite applyAuthState() (~304-319):
       function applyAuthState() {
         const loggedIn = Boolean(authToken);
         if (authOpenButton) authOpenButton.hidden = loggedIn;
         if (accountMenu) accountMenu.hidden = !loggedIn;
         logoutButton.hidden = !loggedIn;
         authUserEl.textContent = loggedIn ? (authUsername || '已登录') : '未登录';
         if (accountAvatarEl) {
           const initial = (authUsername || '').trim().charAt(0).toUpperCase();
           accountAvatarEl.textContent = initial || '?';
         }
         if (!loggedIn) {
           currentRole = null;
           currentDocId = currentDocId || '';
           lockEditor('locked');
           setConnectionState('locked', '请先登录');
         }
         updateDocUi();
       }
     (Delete the old authFields.hidden / loginButton.hidden /
      registerButton.hidden lines — otherwise the dialog form gets hidden
      forever after logout.)
   - Insert dialog helpers before the "URL <-> document" section (~line 320):
     FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
     DIALOG_INERT_TARGETS = ['.app-header', '.app-shell', '#statusbar', '#status-error'];
     let authDialogReturnFocus = null;
     dialogFocusable(): focusable nodes inside .dialog-card with offsetParent != null.
     setBackgroundInert(on): for each target, set/remove aria-hidden and inert.
     openAuthDialog(): if dialog hidden, store document.activeElement, show it,
       add body.dialog-open, setBackgroundInert(true), focus first focusable.
     closeAuthDialog(options): hide, remove body.dialog-open, setBackgroundInert(false),
       restore focus to stored element unless options.restoreFocus === false.
     Wire: authOpenButton click -> openAuthDialog; authDialogClose click and
       .dialog-backdrop click -> closeAuthDialog (but skip if authBusy).
     document keydown: if dialog open, Escape closes (unless authBusy);
       Tab / Shift+Tab wrap between first and last focusable.
     This must not conflict with history.js restore-modal Escape handling.
   - In submitAuth success branch (right after the setNotice "登录成功/注册成功"),
     call closeAuthDialog({ restoreFocus: false }) before enterDoc.
   - In clearAuth, in the `if (message)` block: after setNotice, if
     (tone || 'error') === 'error' call openAuthDialog(). (info messages stay silent.)
   - Delete the line `setNotice(authMessageEl, '已恢复登录状态。', 'info');`
     (~1501) entirely.

Acceptance (run and paste REAL output):
1. node scripts/check-frontend-ids.mjs < /dev/null  -> OK: all 31 required ids present
2. grep -c 'id="auth-form"' src/main/resources/static/index.html  -> 1
3. grep -c 'id="auth-dialog"' src/main/resources/static/index.html  -> 1
4. grep -n 'authFields.hidden\|loginButton.hidden\|registerButton.hidden' src/main/resources/static/editor.js  -> no matches
5. grep -n 'function openAuthDialog\|function closeAuthDialog' src/main/resources/static/editor.js  -> both present
6. bash mvn17.sh test  -> Tests run: 148, Failures: 0, Errors: 0, Skipped: 0 / BUILD SUCCESS
7. git diff --stat  -> only the 3 files above among tracked files

The PM will run browser checks (login/logout/dialog focus/4 widths). Do not.
Report changed files, why, each acceptance output, and a rollback command:
  git checkout -- src/main/resources/static/index.html src/main/resources/static/style.css src/main/resources/static/editor.js
Do not commit or push. Keep your final report ASCII/CJK only (no arrows, no
U+2212 minus, no check marks) — the bridge is GBK and glyphs break it.
