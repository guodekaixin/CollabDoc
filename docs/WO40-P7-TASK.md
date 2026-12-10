# WO-40 / P7: mobile shell (document first + bottom action bar)

Plan 4.8. Today below 768px the desktop shell is merely stacked (rail becomes a
horizontal tab strip, sidebar is capped at 38vh above the canvas), so on a phone
the canvas is small and the page still scrolls as one long column. P7 replaces
that with a fixed shell: 52px header, one independently scrolling canvas, 48px
bottom action bar, and the sidebar as a bottom sheet.

Scope - exactly these 3 files:
- src/main/resources/static/index.html
- src/main/resources/static/style.css
- src/main/resources/static/layout.js
Do NOT touch editor.js, comments.js, history.js, presence.js, crdt.js, any Java
file, docs, README. No commit, no push, no browser checks.

## Hard constraints

1. Desktop (>=768px) must not change at all: same geometry, same look, mobile
   bar and sheet handle/close invisible, sidebar still a column next to the
   canvas, rail still a 56px icon column.
2. No JS data logic. The sheet, the bar and the more-menu only drive existing
   surfaces (tabs via the existing `activateTab`, dialogs by clicking the
   existing `#auth-open` / `#auth-logout` / `#presence-toggle`).
3. `.editor-area` MUST stay the scrolling container below 768px (the remote
   caret overlay and #anchor-flash compute coordinates from it plus its
   scrollTop). Never switch it to `overflow: visible`.
4. Keep every existing id. New ids are additive. `panel.hidden` keeps meaning
   "module unavailable" - never use it to open or close the sheet.
5. iOS safe area: the bar and the sheet account for `env(safe-area-inset-bottom)`.
6. No gesture library, no DOM rewrite, no CSS framework.

## A. index.html

1. Header, inside `<section class="account">` after `#account-menu`, add a
   mobile-only trigger and its menu:

       <button id="more-toggle" class="more-toggle" type="button"
               aria-expanded="false" aria-controls="more-menu"
               title="更多" aria-label="更多">⋯</button>
       <div id="more-menu" class="more-menu" role="menu"
            aria-labelledby="more-toggle" hidden>
         <button id="more-login" class="more-item" type="button" role="menuitem">登录</button>
         <button id="more-logout" class="more-item" type="button" role="menuitem" hidden>退出登录</button>
         <div class="more-sep" role="separator"></div>
         <div class="more-heading">主题</div>
         <button class="more-item more-theme" type="button" role="menuitemradio"
                 aria-checked="true" data-theme-value="system">跟随系统</button>
         <button class="more-item more-theme" type="button" role="menuitemradio"
                 aria-checked="false" data-theme-value="light">浅色</button>
         <button class="more-item more-theme" type="button" role="menuitemradio"
                 aria-checked="false" data-theme-value="dark">深色</button>
         <div class="more-sep" role="separator"></div>
         <button id="more-presence" class="more-item" type="button" role="menuitem">在线成员</button>
       </div>

2. Inside `<aside class="sidebar">`, BEFORE the first `<section class="panel">`,
   add the sheet chrome (hidden on desktop by CSS):

       <div class="sheet-handle" aria-hidden="true"></div>
       <button id="sheet-close" class="sheet-close" type="button" aria-label="关闭面板">×</button>

3. After `<footer id="statusbar">`, add the backdrop and the bar:

       <div id="sheet-backdrop" class="sheet-backdrop" hidden></div>

       <nav class="mobile-bar" aria-label="移动端操作" data-state="connecting">
         <span class="mobile-conn">
           <span class="dot" aria-hidden="true"></span>
           <span id="mobile-conn-text" class="mobile-conn-text">未连接</span>
         </span>
         <button class="mobile-btn" type="button" data-tab="docs" aria-expanded="false">
           文档
         </button>
         <button class="mobile-btn" type="button" data-tab="comments" aria-expanded="false">
           评论
           <span id="mobile-badge-comments" class="mobile-badge" hidden>0</span>
         </button>
         <button class="mobile-btn" type="button" data-tab="history" aria-expanded="false">
           历史
         </button>
         <button class="mobile-btn" type="button" data-tab="members" aria-expanded="false" hidden>
           成员
         </button>
       </nav>

## B. style.css

### B1. Desktop defaults for the new elements (outside any media query)

Everything below is invisible/neutral on desktop:

    .more-toggle, .more-menu, .mobile-bar, .sheet-handle, .sheet-close,
    .sheet-backdrop { display: none; }

Also add the mobile-bar's own token usage in the dark section? No - it is
built from existing tokens, so the dark theme needs no extra rules unless you
add a literal. Do not add literals.

### B2. Replace the `@media (max-width: 767px)` block

The existing block (around line 1721) stacks the shell and caps the sidebar at
38vh. Rewrite it as the mobile shell. Keep its `#sidebar-resizer { display:none }`.

Required outcome:

- `body` keeps `height: 100dvh; overflow: hidden` (delete the `height:auto;
  overflow:auto` override - the page itself must not scroll).
- `.app-header` 52px, `padding: 0 12px`, `gap: var(--space-2)`; `.brand h1`
  hidden, logo kept; `.doc-summary` becomes `flex: 1 1 auto` with centred,
  ellipsised title (`.doc-current { max-width: 46vw; text-align: center }`);
  `.account { margin-left: auto; flex: none }`; `#auth-open` and
  `#account-menu` hidden, `#more-toggle` displayed as a 44x44 icon button.
- `#more-menu`: `position: fixed; top: 56px; right: 8px; width: 210px; z-index: 80;
  padding: var(--space-2); border: 1px solid var(--border); border-radius: var(--radius);
  background: var(--surface); box-shadow: var(--shadow-md); display: block` when
  not `[hidden]`. Items are 44px tall rows, `.more-sep` a 1px line,
  `.more-heading` a 12px muted label, `.more-item[aria-checked="true"]` gets
  `--accent-soft` + `--accent-strong` + a trailing check.
- `.rail { display: none }`.
- `.app-shell { flex-direction: column; min-height: 0 }`.
- `.editor-area { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 16px 12px }`
  and `.editor { min-height: 0; padding: 20px 18px; border-radius: var(--radius) }`
  so the first screenful of text is visible without scrolling.
- `.sidebar` becomes the sheet:

      .sidebar {
        position: fixed;
        inset: auto 0 0 0;
        width: auto;
        max-width: 100%;
        height: min(72dvh, 520px);
        max-height: none;
        padding-bottom: env(safe-area-inset-bottom);
        border: 0;
        border-top: 1px solid var(--border);
        border-radius: 14px 14px 0 0;
        background: var(--surface);
        box-shadow: var(--shadow-md);
        overflow-y: auto;
        overscroll-behavior: contain;
        z-index: 70;
        transform: translateY(100%);
        visibility: hidden;
        transition: transform 240ms cubic-bezier(0.4, 0, 0.2, 1),
          visibility 240ms;
      }

      .app-shell[data-sheet="open"] .sidebar {
        transform: translateY(0);
        visibility: visible;
      }

      /* While the sheet is up the canvas must not scroll behind it. */
      .app-shell[data-sheet="open"] .editor-area { overflow: hidden; }

   `visibility: hidden` matters: it also takes the closed sheet out of the tab
   order, so offscreen links are not focusable.
- Sheet chrome: `.sheet-handle` 36x4 rounded bar, centred, `margin: 8px auto 4px`,
  `background: var(--border-strong)`; `#sheet-close` a 44x44 button pinned to the
  sheet's top-right (`position: absolute; top: 4px; right: 4px`), transparent,
  `font-size: 20px`, `color: var(--muted)`.
- Inside the sheet, a single scroll: no `.panel` may keep its own
  `max-height` or `overflow` (the sidebar scrolls). Check `.comments-list`,
  `#version-list`, `.presence-panel` and neutralise any `max-height` there.
- `.sheet-backdrop`: `position: fixed; inset: 0; z-index: 65;
  background: rgba(11, 18, 32, 0.45)`.
- `.mobile-bar`: `flex: none; display: flex; align-items: stretch; gap: 2px;
  height: calc(48px + env(safe-area-inset-bottom));
  padding: 0 4px env(safe-area-inset-bottom);
  border-top: 1px solid var(--border); background: var(--surface); z-index: 60`.
- `.mobile-conn`: 6px dot + 11px text, `padding: 0 8px`, `color: var(--muted)`,
  `align-self: center`, `white-space: nowrap`; the dot takes its colour from
  `.mobile-bar[data-state]` (`online` -> `var(--ok)`, `connecting` -> `var(--warn)`,
  `offline`/`error` -> `var(--danger)`, default `var(--faint)`).
- `.mobile-btn`: `flex: 1 1 0; min-height: 44px; position: relative;
  display: flex; align-items: center; justify-content: center;
  border: 0; background: transparent; color: var(--text-tertiary);
  font-family: var(--font-sans); font-size: 12px; cursor: pointer;
  border-radius: var(--radius-xs)`; `[aria-selected="true"]` -> `color:
  var(--accent-strong); background: var(--accent-soft); font-weight: 600`.
- `.mobile-badge`: same pill look as `.rail-badge`, pinned top-right of the
  button (12px font is not needed; keep it at 10px like the rail badge).
- Touch targets: every tappable element in the sheet and the bar at least
  44x44. Where the visual size is smaller (panel-toggle, comment action
  buttons, filter chip) extend the hit area with a `::after` box rather than
  growing the visual.
- Inputs: `font-size: 16px` for `.doc-input`, `.auth-field input`,
  `.comment-input`, `.grant-field input`, `.grant-field select`,
  `.version-field input`, `.history-diff-select` below 768px (iOS zooms on
  values under 16px). The existing <=640px block already does this for some -
  make the 767 block authoritative and remove the duplicates rather than
  leaving two sources of truth.
- Landscape (844x390): the sheet height must not exceed the viewport; keep
  `height: min(72dvh, 520px)` (it already resolves to ~281px) and make sure
  the header + bar + canvas add up without overflow.

### B3. Interactions

- `@media (hover: none)` already shows comment actions permanently - keep it.
- Respect `prefers-reduced-motion`: the sheet transform transition must be
  disabled there (add to the existing reduced-motion block).

## C. layout.js

Add one mobile module; wire everything through existing helpers.

1. Sheet state:

       function isMobile() {
         return window.matchMedia
           ? window.matchMedia('(max-width: 767px)').matches
           : false;
       }

   `setSheet(open, tabName)`:
   - `document.querySelector('.app-shell').setAttribute('data-sheet', open ? 'open' : 'closed')`
   - `#sheet-backdrop.hidden = !open`
   - every `.mobile-btn` gets `aria-expanded="true/false"`
   - when opening with a tab name, call the existing `activateTab(name)` first
   - when closing, return focus to the `.mobile-btn` of the current tab
   - leaving mobile (resize above 767) must force-close without focus games.

2. Mobile bar buttons: click -> `activateTab(name)` then `setSheet(true, name)`.
   Mirror state into the bar: `activateTab` should also set
   `aria-selected` on the matching `.mobile-btn` (add the loop next to the
   existing per-tab loop, guarded for null).

3. Close paths: `#sheet-close`, `#sheet-backdrop` click, `Escape`, and a
   `resize` listener that closes when leaving mobile. Opening the sheet must
   not scroll the page (`body` is already overflow hidden).

4. Availability + badge mirroring:
   - in `syncAvailability()`, also mirror `rail-tab-members.hidden` onto the
     mobile `members` button (`button.hidden = panel.hidden`).
   - in `updateCommentsBadge()`, mirror the count onto `#mobile-badge-comments`
     (same text, same hidden rule).

5. Connection mirroring (no new data source): MutationObserver on
   `#status-connection` (`characterData: true, subtree: true, childList: true`)
   copies `textContent` into `#mobile-conn-text`; a second observer on
   `#statusbar` attributes `data-state` copies the value onto `.mobile-bar`'s
   `data-state`, so the dot colour follows with zero JS colour logic.

6. More-menu: toggle via `#more-toggle` (`aria-expanded`, `hidden`), Escape and
   outside-click close with focus return. Item wiring:
   - `#more-login` -> `document.getElementById('auth-open').click()` then close
   - `#more-logout` -> `document.getElementById('auth-logout').click()` then close
   - `#more-presence` -> `document.getElementById('presence-toggle').click()` then close
   - `.more-theme` -> reuse the theme setter from the P6 module (extract it as
     `setThemeMode(mode)` if it is still inlined in the option click handler, and
     keep `#theme-popover`'s items working through the same function);
     sync `aria-checked` on both the popover items and `.more-theme`.
   - `#more-logout` visibility must follow `#auth-logout` (observe its `hidden`
     attribute, or mirror in the same place the account UI is toggled - but
     layout.js must not depend on editor.js internals; an observer is fine).

## Acceptance (run and paste REAL output)

1. `node scripts/check-frontend-ids.mjs < /dev/null` -> OK: all 31 required ids present
2. `node -e "new Function(require('fs').readFileSync('src/main/resources/static/layout.js','utf8'));console.log('parses')"`
3. `grep -n "mobile-bar\|data-sheet\|sheet-close\|more-toggle" src/main/resources/static/index.html | wc -l` -> report the count
4. `grep -c "max-width: 767px" src/main/resources/static/style.css` -> report (the old stacking block must be gone, only the new shell block plus at most one other)
5. `bash mvn17.sh test` -> Tests run: 152, Failures: 0, Errors: 0, Skipped: 0 / BUILD SUCCESS
6. `git diff --stat` -> only index.html, style.css, layout.js

Report: the new markup, how the sheet state is expressed, where the mirrors
hook in (function names), and the rollback command:
  git checkout -- src/main/resources/static/index.html src/main/resources/static/style.css src/main/resources/static/layout.js

Keep the final report ASCII/CJK only - no arrows, no U+2212 minus, no check marks.
