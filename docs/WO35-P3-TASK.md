# WO-35 / P3: Sidebar rebuild - icon rail + single panel

Goal: replace the five stacked sidebar cards with "56px icon rail + one content
panel", killing nested scrolling. Per the plan P3.

Scope - exactly these 4 files:
- src/main/resources/static/index.html
- src/main/resources/static/style.css
- src/main/resources/static/layout.js
- src/main/resources/static/editor.js   (only the members-rail-button line)
DO NOT touch comments.js, history.js, presence.js, crdt.js, any Java, docs,
README. Do not commit, do not push. Do not run browser checks.

## Hard constraints (violating any = failure)

1. Panel elements and ids must survive unchanged:
   presence-panel, doc-panel, members-panel, history-panel, comments-panel.
2. Every inner id stays identical: doc-form, doc-input, doc-open, doc-new,
   doc-message, members-list, grant-form, grant-username, grant-role,
   grant-submit, grant-message, version-form, version-label, version-create,
   version-list, version-message, history-diff, history-diff-title, history-to,
   history-diff-close, history-diff-body, version-restore, comments-filter,
   comment-anchor-hint, comments-list, comment-form, comment-input,
   comment-submit, comment-message, presence-list, restore-* modal ids.
   `node scripts/check-frontend-ids.mjs` must stay 31/31.
3. layout.js must keep the existing localStorage keys: the STORAGE_PREFIX
   constant plus the suffixes `.collapsed-panels` and `.sidebar-width`, and the
   '--sidebar-width' CSS variable override. Keep #sidebar-resizer
   pointerdown/mousedown/dblclick bindings and dragging behaviour.
4. CRITICAL - two different kinds of `hidden`:
   `panel.hidden` is owned by modules and means AVAILABILITY:
     - history.js sets history-panel.hidden = !loggedIn
     - editor.js sets members-panel.hidden = !(loggedIn && OWNER)
     - presence.js sets presence-panel.hidden = !loggedIn
   Tab selection must therefore NOT write panel.hidden. Use a separate
   `is-active` class for selection. CSS must be written so an unavailable
   (hidden) panel never shows even if it holds is-active.
5. Do not change WebSocket protocol, REST calls, or any module's render logic.

## A. index.html

Restructure `.app-shell` into: nav.rail + aside.sidebar + #sidebar-resizer + main.
Move all five `<section class="panel">` elements inside the new aside.sidebar.
presence-panel is the exception: it moves out of the sidebar into a popover
(see D).

Rail markup, placed as the FIRST child of .app-shell:

    <nav class="rail" aria-label="功能导航">
      <div class="rail-tabs" role="tablist" aria-label="侧栏面板">
        <button id="rail-tab-docs" class="rail-btn" type="button" role="tab"
                aria-selected="true" aria-controls="doc-panel"
                data-tab="docs" title="文档" aria-label="文档">
          <span class="rail-icon" aria-hidden="true">D</span>
          <span class="rail-label">文档</span>
        </button>
        <button id="rail-tab-comments" class="rail-btn" type="button" role="tab"
                aria-selected="false" aria-controls="comments-panel"
                data-tab="comments" title="评论" aria-label="评论">
          <span class="rail-icon" aria-hidden="true">C</span>
          <span class="rail-label">评论</span>
          <span id="rail-badge-comments" class="rail-badge" hidden>0</span>
        </button>
        <button id="rail-tab-history" class="rail-btn" type="button" role="tab"
                aria-selected="false" aria-controls="history-panel"
                data-tab="history" title="版本历史" aria-label="版本历史">
          <span class="rail-icon" aria-hidden="true">H</span>
          <span class="rail-label">历史</span>
        </button>
        <button id="rail-tab-members" class="rail-btn" type="button" role="tab"
                aria-selected="false" aria-controls="members-panel"
                data-tab="members" title="成员与授权" aria-label="成员与授权" hidden>
          <span class="rail-icon" aria-hidden="true">M</span>
          <span class="rail-label">成员</span>
        </button>
      </div>
      <button id="presence-toggle" class="rail-btn rail-btn-utility" type="button"
              aria-expanded="false" aria-controls="presence-popover"
              title="在线成员" aria-label="在线成员">
        <span class="rail-icon rail-icon-dot" aria-hidden="true"></span>
        <span id="rail-badge-presence" class="rail-badge">0</span>
      </button>
    </nav>

(The rail-icon spans hold single letters as placeholders; no icon font, no SVG,
no external asset. Keep the .rail-label text - it is used as the tooltip/aria
text and stays visually hidden.)

Inside aside.sidebar: the five sections, each keeping its id/class, but:
- add `role="tabpanel"` and `aria-labelledby="rail-tab-<name>"` to the four
  tab panels (doc/comments/history/members). presence-panel gets no tabpanel
  role (it lives in the popover).
- remove the `hidden` attribute from history-panel and members-panel ONLY in
  the sense that the initial markup keeps them as today (history-panel hidden
  until login, members-panel hidden); do not change those module contracts.
- move the standalone `<p class="hint">` INSIDE doc-panel, as its last child.
- doc-panel becomes the initially active panel: add class `is-active`.
- keep every `.panel-head` and `.panel-toggle` button exactly as they are.

## B. Presence popover

Place this immediately AFTER the `.app-shell` element (a sibling, so it can
float over the shell):

    <div id="presence-popover" class="presence-popover" hidden role="dialog"
         aria-label="在线成员">
      <section id="presence-panel" class="presence-panel panel" aria-label="在线成员">
        <div class="panel-head">
          <h2>在线</h2>
          <span class="presence-count panel-sub">0</span>
          <button class="panel-toggle" type="button" aria-expanded="true" title="收起/展开">-</button>
        </div>
        <ul id="presence-list" class="presence-list">
          <li class="presence-empty">暂无其他人在线</li>
        </ul>
      </section>
    </div>

Move the existing presence section verbatim (same inner ids, same classes, same
initial empty-state text) - only its parent wrapper is new.

## C. CSS

Replace the current `.app-shell` / `.sidebar` layout rules and the panel card
look; keep every selector that other modules depend on.

- `.app-shell { position: relative; display: flex; flex-direction: row; }`
- `.rail { flex: 0 0 56px; width: 56px; display: flex; flex-direction: column;
   gap: var(--space-2); padding: var(--space-3) 8px; border-right: 1px solid
   var(--border); background: var(--surface); }`
- `.rail-tabs { display: flex; flex-direction: column; gap: var(--space-2); }`
- `.rail-btn { position: relative; display: flex; flex-direction: column;
   align-items: center; justify-content: center; gap: 2px; width: 40px;
   height: 40px; padding: 0; border: 0; border-radius: var(--radius-sm);
   background: transparent; color: var(--text-tertiary); font: inherit;
   cursor: pointer; }`
- `.rail-btn:hover { background: var(--surface-hover); color: var(--text); }`
- `.rail-btn[aria-selected="true"] { background: var(--accent-soft);
   color: var(--accent-strong, var(--accent)); box-shadow: inset 3px 0 0 var(--accent); }`
- `.rail-icon { font-size: 12px; font-weight: 700; line-height: 1; }`
- `.rail-label { position: absolute; width: 1px; height: 1px; overflow: hidden;
   clip-path: inset(50%); white-space: nowrap; }`  (visually hidden, not display:none)
- `.rail-badge { position: absolute; top: 2px; right: 2px; min-width: 15px;
   height: 15px; padding: 0 4px; border-radius: var(--radius-pill);
   background: var(--accent); color: #fff; font-size: 10px; font-weight: 700;
   line-height: 15px; text-align: center; }`
- `.rail-btn-utility { margin-top: auto; }` and
   `.rail-icon-dot { width: 8px; height: 8px; border-radius: 50%;
   background: var(--role-viewer, #475569); }`
- `.sidebar { width: var(--sidebar-width, 380px); flex: 0 0 auto; min-width: 0;
   min-height: 0; overflow-y: auto; overscroll-behavior: contain;
   display: block; padding: 0; background: var(--surface-subtle); }`
- Panel is now a block, not a card:
   `.sidebar .panel { display: none; padding: var(--space-4);
     border: 0; border-radius: 0; box-shadow: none; background: transparent; }`
   `.sidebar .panel.is-active:not([hidden]) { display: block; }`
   (Keep a generic `.panel` rule elsewhere if other pages rely on it; only the
   `.sidebar .panel` combination changes. `[hidden] { display: none !important }`
   at the top of the file stays and must keep winning over is-active.)
- Kill nested scrolling inside the single panel:
   `.sidebar .comments-list, .sidebar .version-list, .sidebar .members-list,
    .sidebar .presence-list { max-height: none; overflow: visible; }`
- Drop the per-panel card chrome that no longer applies inside the sidebar:
   the `.panel-head h2::before` icon chip may stay (it still reads fine on a
   plain block) - keep it, do not delete it.
- Popover:
   `.presence-popover { position: absolute; left: calc(56px + var(--space-2));
     bottom: var(--space-4); z-index: 60; width: 240px; max-height: 60vh;
     overflow-y: auto; border: 1px solid var(--border);
     border-radius: var(--radius); background: var(--surface);
     box-shadow: var(--shadow-md); }`
   `.presence-popover .panel { padding: var(--space-3); }`
- Update the existing `@media (max-width: 640px)` block: the shell must stack
   instead of squeezing the canvas:
   `.app-shell { flex-direction: column; }`
   `.rail { flex: 0 0 auto; width: 100%; flex-direction: row; align-items: center;
     padding: 4px 8px; border-right: 0; border-bottom: 1px solid var(--border); }`
   `.rail-tabs { flex-direction: row; flex: 1 1 auto; }`
   `.rail-btn-utility { margin-top: 0; margin-left: auto; }`
   `.rail-label { position: static; width: auto; height: auto; clip-path: none;
     font-size: 11px; }`
   `.sidebar { width: 100%; max-height: 38vh; border-bottom: 1px solid var(--border); }`
   `#sidebar-resizer { display: none; }`
   `.editor-area { flex: 1 1 auto; min-height: 0; }`
   `.presence-popover { position: fixed; left: 8px; right: 8px; bottom: 8px;
     width: auto; max-height: 70vh; }`
   Verify no horizontal scrollbar appears at 375px.

## D. layout.js

Keep the existing panel-collapse code and the resizer code. Add a tab layer:

    var TAB_PANELS = { docs: 'doc-panel', comments: 'comments-panel',
                       history: 'history-panel', members: 'members-panel' };
    var TAB_BUTTONS = { docs: 'rail-tab-docs', comments: 'rail-tab-comments',
                        history: 'rail-tab-history', members: 'rail-tab-members' };
    var DEFAULT_TAB = 'docs';

- `tabFromHash()`: read location.hash (#docs/#comments/#history/#members),
  fall back to DEFAULT_TAB.
- `activateTab(name, opts)`: if the target panel is missing or `hidden`, fall
  back to DEFAULT_TAB; toggle `is-active` on the panels, set aria-selected on
  the four rail buttons, and (unless opts.skipHash) write history.replaceState
  with '#' + name so a reload keeps the tab. Do not use location.hash = '...'
  (that would scroll/push history entries).
- Click handlers on the four rail buttons; keyboard: ArrowUp/ArrowDown (and
  ArrowLeft/ArrowRight on mobile) move between visible tabs, Home/End jump to
  first/last, following the tablist pattern; Enter/Space fire click natively.
- Availability sync (this is the important part): add a MutationObserver over
  `attributes` (attributeFilter ['hidden']) on history-panel and members-panel
  that mirrors each panel's hidden state onto its rail button
  (`button.hidden = panel.hidden`), and re-runs activateTab(current) if the
  active tab just became unavailable. Run the sync once at init too.
  This satisfies "non-OWNER sees no members entry" without touching
  editor.js's logic and also hides the history tab while logged out.
- Comments badge: MutationObserver on `#comments-list` (childList + subtree +
  attributes for data-resolved) that sets
  `#rail-badge-comments` to the count of `article.comment` elements without
  `data-resolved="true"`, and hides the badge when the count is 0. Read-only:
  never write into comments.js's DOM.
- Presence: click on `#presence-toggle` toggles `#presence-popover.hidden`,
  syncs aria-expanded, and moves focus into the popover's first focusable;
  Escape closes it; a document click outside the popover closes it.
  Mirror the presence count into `#rail-badge-presence` with a MutationObserver
  on `.presence-count` textContent (read-only).

## E. editor.js (single line)

In updateDocUi(), right after `membersPanel.hidden = ...` (~line 293), add:

    var membersRailButton = document.getElementById('rail-tab-members');
    if (membersRailButton) membersRailButton.hidden = membersPanel.hidden;

No other editor.js change. Do not touch the other three membersPanel.hidden
assignments (lines ~640, 690, 897, 902) - they are state transitions and the
layout.js observer picks them up.

## Acceptance (run and paste REAL output)

1. `node scripts/check-frontend-ids.mjs < /dev/null` -> OK: all 31 required ids present
2. `grep -c 'id="rail-tab-' src/main/resources/static/index.html` -> 4
3. `grep -c "<section" src/main/resources/static/index.html` -> unchanged from HEAD (report both numbers)
4. `git diff --stat` -> only the 4 files above among tracked files
5. `bash mvn17.sh test` -> Tests run: 148, Failures: 0, Errors: 0, Skipped: 0 / BUILD SUCCESS
6. `node -e "new Function(require('fs').readFileSync('src/main/resources/static/layout.js','utf8'))" && echo layout.js-parses`
7. `node -e "new Function(require('fs').readFileSync('src/main/resources/static/editor.js','utf8'))" && echo editor.js-parses`

Report: changed files, the exact rail/popover markup you produced, each
acceptance output, and the rollback command:
  git checkout -- src/main/resources/static/index.html src/main/resources/static/style.css src/main/resources/static/layout.js src/main/resources/static/editor.js
Keep the final report ASCII/CJK only (no arrows, no U+2212 minus, no check marks).
