# WO-37a / P5 step 1: comment card visual rework (structure frozen)

Goal: restyle the comment card and the anchor flash. **The card STRUCTURE is
frozen by an explicit product decision (WO-31):** first row is the title
`#序号 + 锚点前片段` with the time on its right; body is `作者名：内容`; action
buttons at the bottom. Do NOT reintroduce a separate author row, do NOT move the
sequence number into a corner badge, do NOT show the author inside the head.

Scope - exactly these 3 files:
- src/main/resources/static/style.css
- src/main/resources/static/comments.js   (render + relative time only)
- src/main/resources/static/editor.js     (only the ANCHOR_FLASH_MS constant)
DO NOT touch index.html, history.js, presence.js, layout.js, crdt.js, Java,
docs, README. No commit, no push, no browser checks.

## Hard constraints

1. Class names used by CSS and event delegation stay exactly as they are:
   .comment, .comment-head, .comment-title, .comment-title-seq,
   .comment-title-preview, .comment-body, .comment-meta, .comment-actions,
   .comment-action, .comment-replies, .comment-badge*, .comment-time,
   .comment-empty/.comments-empty. You may ADD classes, never rename.
2. Delegation still matches `closest('.comment-actions, .comment-reply-form')`
   and the card click handler keeps calling focusCommentAnchor.
3. Data model, API, filtering, ordering, permissions: untouched.
4. Keep `data-comment-id`, `data-resolved`, `data-orphaned` attributes.
5. `#anchor-flash` keeps its id; `window.CollabDocBridge.flashAnchor` keeps its
   contract (sync boolean).
6. Text content of 原文已删除 / 已解决 badges and the （原文已删除） preview stays
   byte-identical.

## A. Card chrome (style.css)

Look for the `.comment`, `.comment:hover`, `.comment[data-resolved="true"]`,
`.comment[data-orphaned="true"]` block (around lines 1169-1200) and the
`.comment-replies*` rules (around 1333-1350). Replace the card look with a
semantic rule + hover background:

    .comment {
      position: relative;
      padding: var(--space-2) var(--space-3);
      border: 0;
      border-left: 2px solid rgba(79, 70, 229, 0.4);
      border-radius: var(--radius-sm);
      background: transparent;
      box-shadow: none;
      transition: background-color var(--ease), border-color var(--ease);
    }

    .comment:hover {
      background: var(--surface-hover);
    }

    .comment[data-resolved="true"] {
      border-left-color: var(--text-disabled);
    }

    .comment[data-resolved="true"] .comment-body {
      color: var(--text-tertiary);
    }

    .comment[data-orphaned="true"] {
      border-left: 2px dashed rgba(220, 38, 38, 0.4);
    }

    /* Replies: 12px indent with a hairline, and no further indent past depth 2. */
    .comment-replies {
      margin: 2px 0 0 12px;
      padding-left: 10px;
      border-left: 1px solid var(--border);
    }

    .comment-replies .comment {
      padding-left: var(--space-2);
    }

    .comment-replies .comment-replies {
      margin-left: 0;
      padding-left: 8px;
    }

    .comment-replies .comment-replies .comment-replies {
      margin-left: 0;
      padding-left: 0;
      border-left: 0;
    }

Remove any leftover border/background/shadow declarations on those selectors so
no double frame appears.

## B. Head, title, body, actions

    .comment-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: var(--space-2);
      margin-bottom: 2px;
    }

    .comment-title {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--text);
      font-size: 13px;
      font-weight: 600;
      line-height: 1.45;
    }

    .comment-title-seq {
      color: var(--accent);
      font-variant-numeric: tabular-nums;
      margin-right: 4px;
    }

    .comment-title-preview {
      color: var(--text-soft);
      font-weight: 500;
    }

    .comment-time {
      flex: none;
      color: var(--text-tertiary);
      font-size: 12px;
      font-weight: 500;
    }

    .comment-body {
      margin: 0;
      color: var(--text);
      font-size: 13px;
      line-height: 1.6;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .comment-meta { margin-top: 4px; }

    /* Actions: three small text buttons, revealed on hover or keyboard focus. */
    .comment-actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-1);
      margin-top: 4px;
      opacity: 0;
      transition: opacity var(--ease);
    }

    .comment:hover .comment-actions,
    .comment:focus-within .comment-actions {
      opacity: 1;
    }

    @media (hover: none) {
      .comment-actions { opacity: 1; }
    }

    .comment-action {
      padding: 2px 6px;
      border: 0;
      border-radius: var(--radius-xs);
      background: transparent;
      color: var(--text-tertiary);
      font-size: 12px;
      line-height: 1.5;
      cursor: pointer;
    }

    .comment-action:hover:not(:disabled) {
      background: var(--surface-hover);
      color: var(--text);
    }

    .comment-action-primary { color: var(--accent); }
    .comment-action-danger:hover:not(:disabled) { color: var(--danger); }

Keep `:disabled` styling readable (color: var(--text-disabled); cursor: default).

## C. comments.js - relative time + button labels

- Add a relative-time helper and use it for `time.textContent`, while keeping
  `time.dateTime` and adding `time.title` with the absolute local timestamp
  (`YYYY-MM-DD HH:mm`):

    function relativeTime(iso) {
      var parsed = Date.parse(iso);
      if (isNaN(parsed)) return '';
      var now = Date.now();
      var diff = now - parsed;
      if (diff < 0) diff = 0;
      var minute = 60000, hour = 3600000, day = 86400000;
      if (diff < minute) return '刚刚';
      if (diff < hour) return Math.floor(diff / minute) + ' 分钟前';
      if (diff < day) return Math.floor(diff / hour) + ' 小时前';
      if (diff < 7 * day) return Math.floor(diff / day) + ' 天前';
      return absoluteTime(iso);
    }

    function absoluteTime(iso) {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
        ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }

  If a pad2 helper is not already in scope, reuse the existing one; do not
  duplicate it. Remove the now-unused old formatter only if nothing else calls
  it (check with grep and say so in the report).
- Action button labels: keep 回复 and 删除; the resolve toggle reads 解决 when the
  comment is unresolved and 取消解决 when resolved (it currently reads 标记已解决 /
  取消解决 - change only the unresolved label text).
- Do not change anything else in comments.js. In particular leave the head
  assembly (insertBefore(title, time)), the body author prefix and the meta
  badges exactly as they are.

## D. Anchor flash (editor.js + style.css)

- editor.js: `const ANCHOR_FLASH_MS = 4000;` becomes `1600`.
- style.css: replace the amber/red pulse with a single accent fade.
  `.anchor-flash` becomes a 3px accent bar: background `var(--accent)`,
  border-radius 2px, opacity 0, pointer-events none, z-index 2, no box-shadow.
  `.anchor-flash::after` label: 12px pill, background `var(--accent)`,
  color #fff, padding 1px 6px, border-radius 999px, no glow, same 评论锚点 text.
  `.anchor-flash.active { animation: anchor-flash-once 1.6s ease-out forwards; }`
  with

    @keyframes anchor-flash-once {
      0%   { opacity: 0; }
      12%  { opacity: 1; }
      55%  { opacity: 1; }
      100% { opacity: 0; }
    }

  and delete the old `anchor-flash-pulse` keyframes. Add the reduced-motion
  override: `.anchor-flash.active { animation: none; opacity: 1; }` inside the
  existing prefers-reduced-motion block (or a new one).

## Acceptance (run and paste REAL output)

1. `node scripts/check-frontend-ids.mjs < /dev/null` -> OK: all 31 required ids present
2. `grep -n "ANCHOR_FLASH_MS = " src/main/resources/static/editor.js` -> 1600
3. `grep -c "anchor-flash-pulse" src/main/resources/static/style.css` -> 0
4. `grep -n "comment-author" src/main/resources/static/comments.js` -> must print NOTHING (no author row reintroduced)
5. `grep -n "function relativeTime\|function absoluteTime" src/main/resources/static/comments.js` -> both present
6. `node -e "['editor','comments'].forEach(f=>new Function(require('fs').readFileSync('src/main/resources/static/'+f+'.js','utf8')));console.log('parses')"`
7. `bash mvn17.sh test` -> Tests run: 148, Failures: 0, Errors: 0, Skipped: 0 / BUILD SUCCESS
8. `git diff --stat` -> only style.css, comments.js, editor.js

Report: changed selectors, the relative-time helper, each acceptance output and
the rollback command:
  git checkout -- src/main/resources/static/style.css src/main/resources/static/comments.js src/main/resources/static/editor.js
Keep the final report ASCII/CJK only (no arrows, no U+2212 minus, no check marks).
