# WO-39 / P6: dark theme

Plan 4.7 (dark mode) plus the one leftover copy item from plan 2.6. One
deliberate deviation from the plan wording, explained in section 4.

Scope - exactly these 5 files:
- src/main/resources/static/style.css
- src/main/resources/static/index.html
- src/main/resources/static/layout.js
- src/main/resources/static/presence.js  (only the colour palette)
- src/main/resources/static/editor.js    (only the theme-change listener that
  repositions nothing - see 5c; if you find you do not need it, leave it alone
  and say so in the report)

Do NOT touch comments.js, history.js, crdt.js, any Java file, docs, README.
No commit, no push.

## Hard constraints

1. The `:root` light block stays byte-identical (it is the product's default
   look and every earlier phase was accepted against it).
2. Every colour in the dark theme goes through the same token names; no new
   hardcoded `#fff` / `#111827` instances in component rules. The tokens that
   must be overridden are exactly the ones listed in section 1 - if you find a
   component that still needs a literal, add a token for it instead.
3. Storage key: `STORAGE_PREFIX + '.theme'` in layout.js (i.e.
   `collabdoc.theme`), values `'light' | 'dark' | 'system'`, default `'system'`.
   Do not reuse the token/username/collapsed keys.
4. `<meta name="color-scheme" content="light">` in the head stays untouched.
   Native widget colouring is handled in CSS with the `color-scheme` property.
5. No `filter: invert`, no third-party theme library, no JS business logic
   change, no change to `<meta name="theme-color">`'s presence in the head
   (there is none today; add one and let JS keep it in sync - see 4).
6. `prefers-reduced-motion` behaviour and all existing transitions keep working.

## 1. Dark token values (style.css)

Append ONE dark block at the end of the token section (before the reset), using
the existing token names. Values:

    --bg: #0b1220;
    --bg-canvas: #0b1220;
    --surface: #111827;
    --surface-subtle: #0f172a;
    --surface-hover: #1a2434;

    --border: #1f2937;
    --border-strong: #334155;
    --text: #e5e7eb;
    --text-soft: #cbd5e1;
    --muted: #94a3b8;
    --faint: #7c899b;
    --text-tertiary: #94a3b8;
    --text-disabled: #64748b;

    --accent: #818cf8;
    --accent-strong: #a5b4fc;
    --accent-soft: rgba(129, 140, 248, 0.16);
    --accent-border: rgba(129, 140, 248, 0.45);
    --accent-ring: rgba(129, 140, 248, 0.28);

    --ok: #34d399;
    --ok-soft: rgba(52, 211, 153, 0.14);
    --warn: #fbbf24;
    --warn-soft: rgba(251, 191, 36, 0.14);
    --danger: #f87171;
    --danger-soft: rgba(248, 113, 113, 0.14);

    --role-owner: #a5b4fc;
    --role-owner-bg: rgba(129, 140, 248, 0.16);
    --role-editor: #6ee7b7;
    --role-editor-bg: rgba(52, 211, 153, 0.14);
    --role-viewer: #cbd5e1;
    --role-viewer-bg: rgba(148, 163, 184, 0.16);

    --shadow-xs: 0 1px 2px rgba(0, 0, 0, 0.4);
    --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.45);
    --shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
    --shadow-md: 0 8px 24px -8px rgba(0, 0, 0, 0.55);
    --ring: 0 0 0 3px var(--accent-ring);

    color-scheme: dark;

Selector: `:root[data-theme="dark"]`. Keep it in ONE place.

## 2. Components that do not adapt on their own

Add these to a clearly commented dark section right after that block. Every
rule must be scoped under `:root[data-theme="dark"]` (or use a token that is
already overridden above) so the light theme is untouched.

a. **Surfaces that were white literals** - audit the whole file for literal
   `#fff` / `#ffffff` / `rgba(255, 255, 255, ...)` and route each through
   `--surface` / `--surface-subtle` / `--surface-hover`. The writing canvas
   (`.editor`), the sidebar, the header, dialogs, toasts, the restore modal,
   the presence popover, the version diff pane and the empty-state icon chips
   all sit on surfaces. Where a literal white is a *highlight* (e.g. text on an
   accent button) leave it, but confirm each one and list them in the report.

b. **`.editor-area` background** - it keeps a light radial gradient from P1.
   Give the dark theme its own gradient with the same geometry but dark stops
   (e.g. `radial-gradient(1200px 600px at 50% 0%, #131c2e 0%, #0b1220 60%)`).
   `.editor` keeps its shadow + inset focus bar.

c. **Inputs and buttons** - `.doc-input`, `.auth-field input`, `.comment-input`,
   textarea, select: dark `background: var(--surface-subtle)`, `border:
   1px solid var(--border-strong)`, `color: var(--text)`, and a
   `::placeholder { color: var(--muted) }` that also applies in dark. Hover
   states must not fall back to a light `#f3f4f6`.

d. **`.diff-add` / `.diff-remove`** - in dark use an 8% tint over the surface
   with light text: add `background: rgba(52, 211, 153, 0.08)` +
   `color: #6ee7b7`, remove `background: rgba(248, 113, 113, 0.08)` +
   `color: #fca5a5`; keep the row markers readable (`--faint` equivalent).

e. **`.anchor-flash`** - dark variant: `background: rgba(129, 140, 248, 0.9)`,
   label keeps `#fff`, no glow.

f. **`.role-badge` variants** - they must use the `--role-*-bg` / `--role-*`
   tokens only, so the dark block above already recolours them; if any variant
   hardcodes a soft background, move it onto the token now.

g. **Elevation** - in dark, borders carry the layering: where a component relied
   on `--shadow` alone (cards, popovers), add `border: 1px solid var(--border)`
   in the dark section rather than a stronger shadow.

h. **Scrollbars** (optional, only if already styled): keep them token-based.

## 3. Rail theme switcher (index.html + layout.js + style.css)

Add a third utility button at the bottom of the rail, above/below
`#presence-toggle` so the two read as one group:

    <button id="theme-toggle" class="rail-btn rail-btn-utility" type="button"
            aria-expanded="false" aria-controls="theme-popover"
            title="主题" aria-label="主题">
      <span class="rail-icon rail-icon-theme" aria-hidden="true">◐</span>
    </button>

and a popover sibling of `#presence-popover`:

    <div id="theme-popover" class="presence-popover theme-popover"
         role="menu" aria-labelledby="theme-toggle" hidden>
      <div class="popover-head">主题</div>
      <div class="theme-options">
        <button type="button" class="theme-option" role="menuitemradio"
                aria-checked="true" data-theme-value="system">跟随系统</button>
        <button type="button" class="theme-option" role="menuitemradio"
                aria-checked="false" data-theme-value="light">浅色</button>
        <button type="button" class="theme-option" role="menuitemradio"
                aria-checked="false" data-theme-value="dark">深色</button>
      </div>
    </div>

Behaviour in layout.js, mirroring `initPresencePopover` (reuse its class
names / positioning approach instead of inventing a second popover system):

- Click toggles the popover, `aria-expanded` follows, Escape closes, click
  outside closes, focus returns to `#theme-toggle`.
- Choosing an option writes the key, applies the theme, updates `aria-checked`
  on all three, closes the popover.
- Selected option is visually marked (`.theme-option[aria-checked="true"]`:
  accent text + `--accent-soft` background).
- `≤767px` the rail is a horizontal tab strip: make sure the two utility
  buttons still fit and the popover is not clipped (it may open upward).
- The mark must not collide with `#rail-badge-presence`.

## 4. Applying the theme (layout.js + index.html)

**Deviation from the plan, on purpose:** the plan asks for both
`@media (prefers-color-scheme: dark)` and `:root[data-theme="dark"]` blocks.
We resolve the theme in JS instead and keep ONE CSS block, because a duplicated
dark token table drifts the moment someone edits one copy. The inline head
script the plan already requires makes this free.

- Inline `<script>` at the very top of `<head>` (before the stylesheet so there
  is no flash), pure ES5, no dependencies:

      (function () {
        var KEY = 'collabdoc.theme';
        var mode = 'system';
        try {
          var stored = window.localStorage.getItem(KEY);
          if (stored === 'light' || stored === 'dark') mode = stored;
        } catch (err) { /* storage disabled: stay on system */ }
        var dark = mode === 'dark' ||
          (mode === 'system' && window.matchMedia &&
           window.matchMedia('(prefers-color-scheme: dark)').matches);
        document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
      })();

  The key literal is duplicated here by necessity (head script runs before
  layout.js); keep the two in sync and mention it in the report.

- Add `<meta name="theme-color" content="#ffffff">` to the head; the resolved
  theme sets it to `#0b1220` (dark) or `#ffffff` (light) via
  `themeColorMeta.setAttribute('content', ...)`.
- layout.js resolves `system` with `matchMedia('(prefers-color-scheme: dark)')`,
  writes `data-theme`, and listens:
  * `media.addEventListener('change', ...)` (with `addListener` fallback) so a
    live OS switch is followed **only while the stored mode is `system`**;
  * after every change, dispatch `document.dispatchEvent(new CustomEvent(
    'collabdoc:theme', { detail: { theme: 'light'|'dark' } }))`.
- Explicit `light` must NOT follow the OS (this is an acceptance item).

## 5. presence.js - two palettes

- Keep the eight light colours as `PALETTE_LIGHT`; add `PALETTE_DARK` with one
  brighter step each, e.g. `#818cf8, #22d3ee, #34d399, #fbbf24, #f87171,
  #a78bfa, #f472b6, #60a5fa`.
- `colorFor(username)` returns from the palette matching
  `document.documentElement.getAttribute('data-theme') === 'dark'`.
- Re-render the existing views when the theme changes: listen for
  `collabdoc:theme` on `document` and call the module's own render functions
  (`renderPresence`, `renderCursors`) - do not add a second renderer.
- Nothing else in presence.js changes: no geometry, no coordinates, no
  observer changes (the P5 anchor work depends on those).

## 6. Plan 2.6 leftover copy

`index.html` password field carries a placeholder that promises "any non-empty
password". Replace it with `请输入密码` (login and register share the field).
Do not add a password policy - the backend does not enforce one yet.

## 7. Print

Add a small `@media print` block: force the light token values (print dark
backgrounds are unreadable) and hide the rail/popovers/status bar. Keep it
short; the goal is "printing a document stays light".

## Acceptance (run and paste REAL output, as root `bash`)

1. `node scripts/check-frontend-ids.mjs < /dev/null` -> `OK: all 31 required ids present`
2. `grep -c "data-theme=\"dark\"" src/main/resources/static/style.css` -> at least 1, and `grep -c "prefers-color-scheme" src/main/resources/static/style.css` -> 0 (we resolve in JS; the head script is index.html)
3. `grep -n "collabdoc.theme" src/main/resources/static/index.html src/main/resources/static/layout.js` -> head script + layout.js
4. `node -e "['layout','presence','editor'].forEach(f=>new Function(require('fs').readFileSync('src/main/resources/static/'+f+'.js','utf8')));console.log('parses')"`
5. `grep -n "#fff\|#ffffff" src/main/resources/static/style.css | wc -l` -> report the number and the list of remaining lines with a one-line justification each
6. `bash mvn17.sh test` -> Tests run: 152, Failures: 0, Errors: 0, Skipped: 0 / BUILD SUCCESS
7. `git diff --stat` -> only the 5 files in scope

Report: the dark token block, the components you had to fix by hand (with the
literal that was there), how the head script and layout.js stay in sync, and
the rollback command:
  git checkout -- src/main/resources/static/{style.css,index.html,layout.js,presence.js,editor.js}

Keep the final report ASCII/CJK only - no arrows, no U+2212 minus, no check marks.
