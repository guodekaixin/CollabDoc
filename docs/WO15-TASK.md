# WO-15 Work Order: Frontend Shell Refactor (layout + visual only)

Working directory: C:/My Project/tentative/CollabDoc

## Goal
Redesign the CollabDoc single page into a modern, polished collaborative-editor shell. This is PURELY HTML structure + CSS. No behaviour changes. No JavaScript changes. The current page is a plain centered column of cards; make it look like a real product (think Linear / Notion / a clean document app), while every existing feature keeps working untouched.

## Hard constraints (violation = failure)
1. You may modify ONLY two files: `src/main/resources/static/index.html` and `src/main/resources/static/style.css`.
   Do NOT modify: crdt.js, editor.js, any .java file, schema.sql, pom.xml, anything else.
2. Keep ALL 31 DOM ids present and functional (list below). editor.js looks them up by id and will break if any is missing.
3. editor.js toggles these and they MUST keep working with your CSS:
   - the `hidden` attribute on #auth-fields, #auth-login, #auth-register, #auth-logout, #members-panel, #status-error.
     -> Your CSS MUST include a global rule `[hidden] { display: none !important; }` because containers like the auth actions row use `display:flex`, and a bare `display:flex` would otherwise override `[hidden]`.
   - the `disabled` attribute on #doc-input, #doc-open, #doc-new, #grant-username, #grant-role, #grant-submit.
   - #editor classes `locked` / `readonly` / `blocked` / `checking`, AND the `#editor:empty::before` placeholder text for each of those states plus the default empty state. Keep the Chinese placeholder strings exactly.
   - #statusbar `data-state` values: `online` / `connecting` / `offline` / `error` / `locked` (connection text colour + the .dot colour/pulse must reflect each).
   - `.notice` / `.auth-message` `data-tone` values: `ok` / `error` / `info`.
   - `.role-badge` `data-role` values: `OWNER` / `EDITOR` / `VIEWER` / `none`.
   - dynamic classes created by editor.js inside #members-list: `member-item`, `member-name`, `members-empty`, `role-badge`. Style them.
4. #editor must remain the single element with class `editor`, `contenteditable` set by JS, and it must fill its canvas region nicely. Keep `white-space: pre-wrap` behaviour for the plain-text editor.
5. Preserve all existing Chinese UI text and labels/placeholders/hints. Keep `<html lang="zh-CN">`. Keep the two script tags at the end in order: crdt.js then editor.js.
6. No external resources: no web fonts, no CDN, no frameworks, no build step. System font stack only. Must work offline and behind the existing server.
7. No horizontal scrolling at any width down to 360px.

## Design direction (build THIS, not a generic restyle)
A full-viewport application shell, not a centered stack of cards:
- Layout: `header` (top app bar) / a middle region split into a left sidebar + main canvas / `footer` (status bar). Use CSS grid or flex so the canvas fills the remaining height and the editor has a comfortable minimum height (e.g. 60vh). The page should feel like an app, not a document with cards.
- Top bar: brand mark (a small accent glyph + "CollabDoc") and the current document title (#doc-current) with its role badge (#doc-role) on the left; on the right, the account area — when logged out the #auth-form (username/password + login/register), when logged in the #auth-user name + #auth-logout button. #auth-message sits under/near the account area.
- Left sidebar (~280-320px on desktop):
  - Account card at top (the same #auth-form / user area as above can live here; keep IDs).
  - Document switcher: #doc-form with #doc-input, #doc-open, #doc-new, plus #doc-message.
  - Members & grants panel (#members-panel, hidden unless OWNER): #members-list, #grant-form (#grant-username, #grant-role, #grant-submit), #grant-message.
- Main canvas: a light neutral app background; the editor presents as a centered "writing surface" card (max-width ~760-820px) with generous padding, comfortable line-height and font; a soft focus ring when editable and a clearly different calm look when locked/readonly/blocked/checking.
- Status bar (footer): compact single row — connection dot + #status-connection, #status-doc, #status-role, #status-site, #status-chars. #status-error is a banner that appears above it when present.
- Visual language: define a coherent palette in `:root` with CSS custom properties; neutral greys + ONE accent colour; 8px spacing rhythm; 10-14px radii; soft layered shadows; 120-160ms transitions on interactive elements; `:focus-visible` outlines for accessibility; role badges colour-coded (OWNER/EDITOR/VIEWER distinct, muted 'none').
- Responsive: below ~900px, stack the sidebar above the canvas (full width); below 640px tighten paddings and let the top bar wrap gracefully. Nothing may overflow horizontally.

## The 31 required ids (all must remain in index.html)
auth-form, auth-fields, auth-username, auth-password, auth-login, auth-register, auth-logout, auth-user, auth-message,
doc-form, doc-input, doc-open, doc-new, doc-current, doc-role, doc-message,
statusbar, status-connection, status-doc, status-role, status-site, status-chars, status-error,
editor, members-panel, members-list, grant-form, grant-username, grant-role, grant-submit, grant-message

## Acceptance (paste REAL output)
1. Run `node scripts/check-frontend-ids.mjs` -> must print `OK: all 31 required ids present`.
2. Run `bash mvn17.sh test` -> must still be 140/140 green (proves no Java touched).
3. Run `grep -n "display: none !important" src/main/resources/static/style.css` and paste it (proves the [hidden] rule exists).
4. List the files you changed with `git status --short` and paste it (must show only index.html and style.css).
Do NOT git commit. Do NOT touch editor.js, crdt.js, or Java.
