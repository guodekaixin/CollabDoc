# WO-23 Work Order: Collapsible sidebar panels + resizable sidebar

Working directory: C:/My Project/tentative/CollabDoc

## Problem (reported by the user)
The left sidebar modules cannot be resized and are all expanded by default with no way to collapse them.

## Scope
`src/main/resources/static/index.html`, `style.css`, NEW `src/main/resources/static/layout.js`. Do NOT change editor.js, comments.js, presence.js, history.js, crdt.js or Java.

## Required changes
1. `index.html`:
   - Add one `<button class="panel-toggle" type="button" aria-expanded="true" title="收起/展开">-</button>` inside EVERY `.panel-head` of the sidebar panels (在线 / 文档 / 成员与授权 / 评论 / 版本历史). Keep every existing id.
   - Add `<div id="sidebar-resizer" role="separator" aria-orientation="vertical" title="拖拽调整宽度，双击恢复默认"></div>` as a sibling between `<aside class="sidebar">` and `<main class="editor-area">` inside `.app-shell`.
   - Load `<script src="layout.js"></script>` last.
2. NEW `layout.js` (plain JS, no dependencies):
   - Panel collapse: clicking a `.panel-toggle` toggles a `collapsed` class on its parent `.panel`, updates `aria-expanded` and the button text (`-` / `+`). Persist the set of collapsed panel ids in `localStorage` under `collabdoc.collapsed-panels`; restore on load. Use each panel's `id` as the key.
   - Sidebar resize: `pointerdown`/`mousedown` on `#sidebar-resizer` starts a drag; `mousemove` sets `document.documentElement.style.setProperty('--sidebar-width', px)` clamped to 240..560px and never wider than 45% of the window; `mouseup` ends the drag and saves the width to `collabdoc.sidebar-width`. Double-click resets to the default (320px). Restore saved width on load. Disable dragging below 768px viewport width (mobile uses full width).
   - Never throw when localStorage is unavailable.
3. `style.css`:
   - `.sidebar { width: var(--sidebar-width, 320px); flex: 0 0 auto; }` and ensure `.app-shell` is a flex row so the editor area takes the rest.
   - `.panel.collapsed > :not(.panel-head) { display: none !important; }` (keep the head visible with the toggle button).
   - `.panel-toggle` styled as a small square button at the right end of `.panel-head`; `.panel-head` should lay out h2 / sub / toggle cleanly.
   - `#sidebar-resizer`: 5px wide, cursor `col-resize`, subtle border/hover color; hidden on screens < 768px.
   - Ensure long content in panels scrolls within the sidebar rather than widening the page; no horizontal page scroll at 390px.

## Acceptance (paste REAL output)
1. `node --check src/main/resources/static/layout.js` -> syntax OK.
2. `node scripts/check-frontend-ids.mjs < /dev/null` -> 31 ids still present.
3. `bash mvn17.sh test` -> 140/140 green.
4. `git status --short` -> only index.html, style.css and new layout.js changed.
Do NOT git commit. PM will verify collapse and drag in a real browser.
