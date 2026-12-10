# WO-36a / P4 step 1: status bar, sync status, toast channel, busy buttons

Goal: calm down the status bar, surface a sync indicator, and route success
messages into a global toast instead of panel notices. Plan P4 (A, B, C-busy).

Scope - exactly these 4 files:
- src/main/resources/static/index.html
- src/main/resources/static/style.css
- src/main/resources/static/editor.js
- src/main/resources/static/comments.js   (only its notify() + comment submit button)
- src/main/resources/static/history.js    (only its notify() + version create button)
DO NOT touch presence.js, crdt.js, layout.js, Java, docs, README. No commit/push.
No browser checks.

## Hard constraints

1. Class names .locked/.readonly/.blocked/.checking and the lockEditor()
   signature stay exactly as they are.
2. Every `*:empty::before` content string stays byte-identical. In particular
   the five `.editor:empty::before` strings.
3. #statusbar keeps its data-state values (online/connecting/offline/error/locked)
   and every existing CSS selector that keys off them. Do not delete the dot.
4. Every element whose id ends in `-message` stays in the document
   (auth-message, doc-message, grant-message, comment-message, version-message).
   Their textContent may be rewritten, the elements may not be removed.
5. showError()/clearError() must keep working against #status-error with no
   change to their bodies.
6. Do not add any toast library. Plain DOM only.
7. No `alert()` anywhere.

## A. Status bar

In index.html, the footer #statusbar keeps five .status-item spans, but:

- Move `aria-live="polite"` OFF the <footer> and onto the
  `<span id="status-connection">` element. The footer must have no aria-live.
- Add class `status-debug` and the `hidden` attribute to the two items that
  wrap the site code (`<code id="status-site">`) and the role
  (`<code id="status-role">`). Keep their inner ids and markup otherwise.

In editor.js startup (near the other boot code, before the socket opens) add:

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

## B. Sync indicator

In index.html add a sync chip inside .doc-summary, right after #doc-current:

    <span id="sync-status" class="sync-status" data-state="idle" hidden>已保存</span>

In editor.js:
- Add `const syncStatusEl = document.getElementById('sync-status');` with the
  other element refs.
- Extend setConnectionState(state, label) so it also drives the chip, without
  changing its signature or its existing two lines:

    online      -> text "已保存",   data-state "idle",   hidden = false
    connecting  -> text "同步中…",  data-state "syncing", hidden = false
    offline     -> text "离线，改动将在重连后同步", data-state "offline", hidden = false
    error       -> text "同步异常", data-state "error",  hidden = false
    locked      -> hidden = true
    anything else -> hidden = true

  Guard with `if (syncStatusEl)`.

## C. Toast channel

index.html: replace the standalone
`<p id="status-error" class="error-banner" role="alert" hidden></p>`
with a fixed region that CONTAINS it (keep the id, class, role and hidden
attribute exactly):

    <div id="toast-region" class="toast-region" aria-live="polite" aria-atomic="false">
      <p id="status-error" class="error-banner" role="alert" hidden></p>
    </div>

Place the region as the last element before the <script> tags.

editor.js: add a small toast API near setNotice:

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

and change setNotice so success tones go to the toast instead of the panel:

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

comments.js and history.js: same treatment inside their own notify(message, tone)
- when `tone === 'ok'` and `window.CollabDocToast` exists, call
  `window.CollabDocToast.show(message, 'ok')`, clear the panel message
  (textContent '' and delete dataset.tone) and return; otherwise behave exactly
  as now. Do not change any other logic in these files.

## D. Busy buttons (aria-busy + ellipsis + disabled, restored in finally)

- editor.js grant submit: while the request is in flight set
  grantSubmitButton.disabled = true, aria-busy="true", and textContent
  "授权中…"; in the existing finally block restore the original label ("授权")
  and aria-busy="false" (keep the existing disabled = false).
- history.js version create: while `creating` is true set the create button
  disabled + aria-busy + label "保存中…"; restore "保存当前版本" and
  aria-busy="false" when the promise settles (both success and failure paths).
  updatePermissions() also touches disabled - make sure it does not fight the
  restoring label (restore the label in the same place you clear `creating`).
- comments.js add-comment submit: while the POST is in flight set the submit
  button disabled + aria-busy + label "添加中…"; restore "添加评论" and
  aria-busy="false" in the settle path.

## E. CSS

Append (and adjust) in style.css:

    .sync-status {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 2px 8px; border-radius: var(--radius-pill);
      border: 1px solid var(--border); background: var(--surface);
      color: var(--text-tertiary); font-size: 11px; font-weight: 600;
      white-space: nowrap;
    }
    .sync-status[data-state="syncing"] { color: var(--accent-text, var(--accent)); border-color: var(--accent-border); }
    .sync-status[data-state="offline"] { color: var(--warn); border-color: var(--warn); }
    .sync-status[data-state="error"]   { color: var(--danger); border-color: var(--danger); }

    .toast-region {
      position: fixed; right: 16px; bottom: 16px; z-index: 1200;
      display: flex; flex-direction: column; align-items: flex-end; gap: 8px;
      max-width: min(360px, calc(100vw - 32px)); pointer-events: none;
    }
    .toast-region > * { pointer-events: auto; }
    .toast {
      padding: 9px 12px; border-radius: var(--radius-sm);
      border: 1px solid var(--border); border-left: 3px solid var(--ok);
      background: var(--surface); box-shadow: var(--shadow-md);
      color: var(--text); font-size: 13px; line-height: 1.45;
      animation: toast-in 160ms ease-out;
    }
    .toast[data-tone="error"] { border-left-color: var(--danger); }
    .toast.is-leaving { animation: toast-out 160ms ease-in forwards; }
    @keyframes toast-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
    @keyframes toast-out { to { opacity: 0; transform: translateY(6px); } }

- Rework the existing `.error-banner` rule so that inside the region it reads as
  a card (same width/padding rhythm as .toast, border-left danger) instead of a
  full-width page banner. Keep the class and its purpose; it is the region's
  first channel and still toggled by hidden.
- Add a reduced-motion override: `@media (prefers-reduced-motion: reduce) { .toast, .toast.is-leaving { animation: none; } }`
- The old statusbar rule that reserved room for the banner (if any) can go.

## Acceptance (run and paste REAL output)

1. `node scripts/check-frontend-ids.mjs < /dev/null` -> OK: all 31 required ids present
2. `grep -n 'aria-live' src/main/resources/static/index.html` -> shows it on #status-connection only (paste all lines)
3. `grep -c 'status-debug' src/main/resources/static/index.html` -> 2
4. `grep -n 'id="toast-region"' src/main/resources/static/index.html` -> 1 line
5. `grep -n 'CollabDocToast' src/main/resources/static/*.js` -> editor.js defines it, comments.js and history.js consume it
6. `grep -n 'aria-busy' src/main/resources/static/*.js` -> auth, grant, version, comment paths present
7. `node -e "['editor','comments','history'].forEach(f=>new Function(require('fs').readFileSync('src/main/resources/static/'+f+'.js','utf8')));console.log('parses')"`
8. `bash mvn17.sh test` -> Tests run: 148, Failures: 0, Errors: 0, Skipped: 0 / BUILD SUCCESS
9. `git diff --stat` -> only the 5 files above among tracked files

Report: changed files, the exact sync-status/statusbar/toast markup you produced,
each acceptance output, and the rollback command:
  git checkout -- src/main/resources/static/index.html src/main/resources/static/style.css src/main/resources/static/editor.js src/main/resources/static/comments.js src/main/resources/static/history.js
Keep the final report ASCII/CJK only (no arrows, no U+2212 minus, no check marks).
