# WO-32 / P0: Design Token Foundation (CSS only)

Goal: Refactor ONLY the style foundation layer (design tokens) of style.css per
the frontend optimisation plan P0. Do not touch HTML structure or any JS logic.

Scope:
- ONLY edit: src/main/resources/static/style.css
- DO NOT edit: index.html, any .js file, docs, README, or any Java file.

Hard constraints (violating any = failure):
1. Pure CSS. No build step, preprocessor, CDN, or external font.
2. Do NOT delete or rename any class name, id, or data-* attribute (JS queries them).
3. Do NOT change the content string of these five selectors (a source comment
   requires byte-identical text):
   .editor:empty::before
   .editor.locked:empty::before
   .editor.readonly:empty::before
   .editor.checking:empty::before
   .editor.blocked:empty::before
4. Do NOT change the semantics of --sidebar-width (layout.js overrides it via
   element.style).
5. Keep the [hidden]{display:none!important} rule.
6. Keep ALL existing CSS variable names (--muted, --faint, --text-soft, --radius,
   --radius-lg, --shadow, --ease, etc.). Add new tokens with new names only.
   Removing an old variable would break every rule that references it.

What to do:
A. In :root add/converge tokens:
   - Add font-size tokens: --text-xs:12px; --text-sm:13px; --text-base:14px;
     --text-md:17px; --text-lg:20px; --text-xl:28px;
   - Add --text-tertiary:#64748b; --text-disabled:#9ca3af;
   - Add --radius-pill:999px;
   - Add role colours: --role-owner:#4f46e5; --role-owner-bg:#eef2ff;
     --role-editor:#047857; --role-editor-bg:#ecfdf5;
     --role-viewer:#475569; --role-viewer-bg:#f1f5f9;
     Then make .role-badge[data-role="VIEWER"] use the neutral viewer colours
     (was amber). Keep OWNER/EDITOR/none badges visually unchanged.
   - Add --shadow-md:0 8px 24px -8px rgba(15,23,42,.12),0 2px 6px rgba(15,23,42,.05);

B. Eliminate fractional font sizes across the whole file. Replace every
   10.5px / 11.5px / 12.5px / 15px font-size with the nearest whole size
   (10.5 and 11.5 -> 12px, 12.5 -> 13px, 15 -> 14px or 17px by context).
   No 0.5px font-size may remain.

C. Replace the single-value hardcoded padding (padding:14px) with a token or
   a two-value form. Do not churn other valid padding values.

D. Unify focus styles. Add ONE rule:
   :where(button, input, select, textarea, [tabindex]):focus-visible {
     outline: 2px solid var(--accent); outline-offset: 2px; box-shadow: none; }
   Remove the scattered outline:none overrides and duplicate per-control focus
   blocks so every control shows the same visible focus ring. The editor itself
   must still show a clearly visible focus state (do not make focus invisible).

E. Delete the five panel gradient rules (#presence-panel, #doc-panel,
   #members-panel, #history-panel, #comments-panel background-image:
   linear-gradient(170deg,...)). Replace with a uniform --surface card look and
   add a 24x24 icon-chip slot rule on .panel-head h2::before:
   a small rounded square (background var(--accent-soft), 24x24, radius
   var(--radius-xs), inline-block, margin-right var(--space-2)). No icon font,
   no SVG injection, no external asset in this phase.

Acceptance (run these yourself and paste the REAL output):
1. grep -cE "10\.5px|11\.5px|12\.5px|15px" src/main/resources/static/style.css
   expect: 0
2. grep -c "170deg" src/main/resources/static/style.css
   expect: 0
3. grep -n "panel-head h2::before" src/main/resources/static/style.css
   expect: at least one line
4. grep -n "role-viewer" src/main/resources/static/style.css
   expect: neutral colours present
5. node scripts/check-frontend-ids.mjs < /dev/null
   expect: OK: all 31 required ids present
6. bash mvn17.sh test
   expect: Tests run: 148, Failures: 0, Errors: 0, Skipped: 0 / BUILD SUCCESS
7. git diff --stat
   expect: only style.css among tracked source files (plus docs/WO32-P0-TASK.md
   is untracked and must NOT be staged by you)

Notes:
- Report which files you changed, what and why, each acceptance output, and one
  rollback command (git checkout -- src/main/resources/static/style.css).
- Do NOT run git commit or git push; the PM handles commits.
