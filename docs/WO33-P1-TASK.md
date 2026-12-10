# WO-33 / P1: Editor Canvas & Body Typography

Goal: Refactor ONLY the typography metrics of `.editor` and `.editor-area` in
style.css, per the frontend optimisation plan P1. No HTML, no JS changes.

Scope:
- ONLY edit: src/main/resources/static/style.css, sections "Writing canvas"
  (.editor-area, .editor, its state variants and @keyframes editor-checking).
- DO NOT edit: index.html, any .js file, docs, README, any Java file.

Hard constraints (violating any = failure):
1. `.editor` stays the single editing node, keeps contenteditable and ALL state
   classes (.locked / .readonly / .blocked / .checking). JS toggles them via
   classList; do not rename or remove any of them.
2. #remote-cursors and #anchor-flash are positioned relative to `.editor-area`
   scroll-content space (presence.js caretCoordinates, editor.js flash logic):
   - `.editor-area` MUST remain `position: relative` and the scroll container
     (`overflow: auto`);
   - do NOT add transform / filter / contain:paint to `.editor`;
   - do NOT change `.editor-area` to a non-flex/non-centered layout that would
     move the card's border-box origin.
3. The five `.editor:empty::before` content strings MUST stay byte-for-byte
   identical (a source comment requires this):
   .editor:empty::before, .editor.locked:empty::before,
   .editor.readonly:empty::before, .editor.checking:empty::before,
   .editor.blocked:empty::before. Change their STYLE (color etc.) only.
4. No Web Font, no CDN, no external asset. Use existing --font-sans / --font-mono.
5. Do NOT touch P0's global focus rule
   `:where(button, input, select, textarea, [tabindex]):focus-visible` — it is
   shared by all controls. The editor focus change below is a SEPARATE rule.
6. Keep --sidebar-width and [hidden]{display:none!important} unchanged.

What to do:
1. `.editor` body text: font-family var(--font-sans); font-size var(--text-md)
   (17px); line-height 1.75; letter-spacing 0.01em; max-width 720px.
2. Readability: add tab-size:4. Keep white-space:pre-wrap and
   overflow-wrap:anywhere (do NOT switch to break-word).
3. Canvas padding: `.editor-area` padding becomes
   `clamp(24px, 4vh, 48px) clamp(16px, 4vw, 48px)`; `.editor` padding becomes
   `clamp(32px, 5vw, 72px) clamp(24px, 5vw, 64px)`. Keep the existing radial
   background on .editor-area untouched.
4. Editor focus: replace the whole-surface `var(--ring)` outer glow on
   `.editor[contenteditable="true"]:focus` with a restrained look — keep the
   border-color change, add a 3px LEFT emphasis bar via
   `box-shadow: inset 3px 0 0 var(--accent)` (plus the existing --shadow for the
   card). Do NOT use a 4px outer ring wrapping the whole sheet.
5. State visuals (change STYLE only, never the content strings):
   - `.locked` / `.checking`: remove the dashed border, use
     `background: var(--surface-subtle)` + a 2px TOP bar in --text-disabled
     (e.g. inset 0 2px 0 var(--text-disabled) via box-shadow, or border-top).
   - `.readonly`: remove the blur/faint treatment, normal white surface +
     2px TOP bar in `var(--role-viewer)` (exists from P0).
   - `.blocked`: white surface + 2px TOP bar in danger at ~30% opacity
     (use rgba of --danger's value, e.g. rgba(220,38,38,0.3); --danger is
     #dc2626). No hard-coded new hex beyond that rgba.
   - All four states must be distinguishable by TOP BAR COLOUR alone with the
     ::before pseudo-element text hidden.
6. `@keyframes editor-checking`: stop pulsing the whole box-shadow; pulse only
   the top bar opacity (0.4 <-> 1, 1.6s). Must be disabled under
   `@media (prefers-reduced-motion: reduce)` (add an override that sets
   animation: none on .editor.checking if not already covered globally).
7. Add `@media (min-width: 1600px) { .editor { max-width: 780px; } }`.
   Narrow screens keep 100%.

Acceptance (run these yourself and paste the REAL output):
1. grep -n "font-family: var(--font-mono)" src/main/resources/static/style.css
   expect: only lines in diff/site/line-number contexts, NOT in .editor body.
2. grep -n "max-width: 720px" src/main/resources/static/style.css
   expect: the .editor rule.
3. grep -n "@keyframes editor-checking" and show its body
   expect: pulses a top bar (opacity), NOT box-shadow.
4. Bash: node scripts/check-frontend-ids.mjs < /dev/null
   expect: OK: all 31 required ids present.
5. Bash: bash mvn17.sh test
   expect: Tests run: 148, Failures: 0, Errors: 0, Skipped: 0 / BUILD SUCCESS.
6. Bash: git diff --stat
   expect: only src/main/resources/static/style.css among tracked files.

Browser-level acceptance (the PM will run this, you do NOT need to):
- 1440x900: single-line Chinese char count roughly 38-45.
- anchor-flash still lands on the correct char after typography change.
- 4 editor states distinguishable by top bar colour with text hidden.

Notes:
- Report which files changed, what and why, each acceptance output, and one
  rollback command (git checkout -- src/main/resources/static/style.css).
- Do NOT run git commit or git push; the PM handles commits.
- Avoid non-ASCII punctuation like arrows, U+2212 minus, or check marks in your
  final report — they can break the bridge's GBK encoding.
