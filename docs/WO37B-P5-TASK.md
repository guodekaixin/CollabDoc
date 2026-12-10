# WO-37b / P5 step 2: inline anchor marks in the editor

Goal: draw each unresolved comment anchor inside the writing canvas - a 3px
left colour block on the anchored character plus a numbered pin in the right
margin - and make the pin jump to (and flash) its comment card. Plan P5 part B.

Scope - exactly these 4 files:
- src/main/resources/static/index.html   (one container div, nothing else)
- src/main/resources/static/style.css
- src/main/resources/static/editor.js    (expose a coordinate helper on the bridge)
- src/main/resources/static/comments.js  (render + position + click)
DO NOT touch presence.js - it is out of scope for this phase even though the
plan mentions reusing its caretCoordinates idea; instead the shared math lives
in editor.js once and comments.js consumes it through the bridge (no copy in
comments.js). Also do not touch history.js, layout.js, crdt.js, Java, docs,
README. No commit, no push, no browser checks.

## Hard constraints

1. `window.CollabDocBridge` keeps every existing method and contract
   (getSession, getAnchor, flashAnchor, sendAwareness, getVisibleIds). You may
   ADD `getAnchorRect`. flashAnchor must keep returning a synchronous boolean.
2. The `<app>:focus-anchor` custom event stays exactly as is.
3. Existing comment class names stay; you may add classes. Card structure stays
   as WO-31 defined it (title row + body with author prefix).
4. Anchor coordinates must stay in the same space as the remote-caret overlay:
   relative to the `.editor-area` padding box plus its scroll offset. Do not
   change `.editor-area` or `.editor` layout/typography.
5. Overlay must never intercept typing: the layer is `pointer-events: none`,
   only the pins opt back in with `pointer-events: auto`.
6. No setInterval polling. Use requestAnimationFrame coalescing.

## A. index.html

Inside `<main class="editor-area">`, next to the existing #remote-cursors and
#anchor-flash children, add:

    <div id="anchor-layer" class="anchor-layer" aria-hidden="true"></div>

Place it BEFORE #anchor-flash so the flash marker still paints above the marks.

## B. editor.js - one shared rect helper on the bridge

`flashAnchorAt(anchor, orphaned)` already computes the rect inline (it finds
the index with visibleIndexFor, builds a Range on the single text node and
converts to content space). Extract that geometry into one function:

    /**
     * Geometry of the character at `anchor` in .editor-area content space.
     * Returns {left, top, height} or null when the character is not present.
     */
    function anchorRectOf(anchor) {
      if (!anchor || typeof anchor.lamport !== 'number' ||
          typeof anchor.siteId !== 'string') {
        return null;
      }
      const offset = visibleIndexFor(anchor);
      if (offset < 0 || !editorArea) return null;
      const textNode = editor.firstChild;
      if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return null;
      const length = textNode.textContent.length;
      if (offset >= length) return null;
      const range = document.createRange();
      try {
        range.setStart(textNode, offset);
        range.setEnd(textNode, offset + 1);
      } catch (error) {
        return null;
      }
      const rect = range.getBoundingClientRect();
      if (!rect) return null;
      const areaRect = editorArea.getBoundingClientRect();
      let height = rect.height;
      if (!height) {
        const lineHeight = parseFloat(window.getComputedStyle(editor).lineHeight);
        height = lineHeight || 20;
      }
      return {
        left: rect.left - areaRect.left + editorArea.scrollLeft,
        top: rect.top - areaRect.top + editorArea.scrollTop,
        height: Math.max(height, 12),
        // Right edge of the writing column, in the same space, for the pins.
        edge: editor.offsetLeft + editor.offsetWidth - editorArea.scrollLeft
      };
    }

Then rewrite flashAnchorAt to call anchorRectOf() for its geometry (it must
keep its current behaviour, including scrolling the marker into view and the
active-class restart). Export on the bridge:

    getAnchorRect: function (anchor) {
      return anchorRectOf(anchor);
    },

## C. style.css

    /* P5: inline anchors for unresolved comments. The layer never takes pointer
       events; only the numbered pins do. */
    .anchor-layer {
      position: absolute;
      inset: 0;
      pointer-events: none;
      z-index: 1;
    }

    .anchor-mark {
      position: absolute;
      width: 3px;
      border-radius: 2px;
      background: rgba(79, 70, 229, 0.45);
    }

    .anchor-pin {
      position: absolute;
      width: 18px;
      height: 18px;
      padding: 0;
      border: 0;
      border-radius: 4px;
      background: var(--accent);
      color: #fff;
      font-family: var(--font-sans);
      font-size: 10px;
      font-weight: 700;
      line-height: 18px;
      text-align: center;
      cursor: pointer;
      pointer-events: auto;
      box-shadow: var(--shadow-xs);
      transition: transform var(--ease), background-color var(--ease);
    }

    .anchor-pin:hover {
      background: var(--accent-strong, var(--accent));
      transform: scale(1.08);
    }

    .anchor-pin:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }

    /* Card highlight when a pin or a card is activated. */
    .comment.is-highlighted {
      background: var(--accent-soft);
      transition: background-color 220ms ease-out;
    }

## D. comments.js - build, position, click

Read the existing code first: `renderComments()` (~line 647) owns the list
rebuild, `loggedIn` / `currentDocId` are the module's own state flags,
`readSession()` is the bridge accessor, `isComment` and `timeValue` already
exist. Reuse them; do not invent a second state source.

1. Module-level state next to the other `var`s:

    var sequenceById = {};      // comment id -> the #N shown on its card
    var anchorLayer = document.getElementById('anchor-layer');
    var anchorFrame = 0;

2. Numbering must reuse the card's own counter. Inside `renderComments()`,
   right after `counter.value += 1;` and before `renderComment(...)`, record

    sequenceById[String(root.id)] = counter.value;

   and reset `sequenceById = {}` at the top of `renderComments()` (next to
   `listEl.textContent = ''`).

3. Add the layout pass:

    function scheduleAnchorLayout() {
      if (anchorFrame) return;
      anchorFrame = window.requestAnimationFrame(function () {
        anchorFrame = 0;
        layoutAnchorMarks();
      });
    }

    function layoutAnchorMarks() {
      if (!anchorLayer) return;
      anchorLayer.textContent = '';
      var bridge = window.CollabDocBridge;
      if (!bridge || typeof bridge.getAnchorRect !== 'function') return;
      if (!loggedIn || !currentDocId || loadedDocId !== currentDocId) return;

      // Only unresolved ROOT comments get a mark; replies belong to the thread.
      var roots = comments.filter(function (c) {
        return isComment(c) && !c.parentId && c.resolved !== true &&
          c.orphaned !== true;
      });

      roots.forEach(function (comment) {
        var seq = sequenceById[String(comment.id)];
        if (!seq) return;
        var rect = null;
        try {
          rect = bridge.getAnchorRect({
            lamport: comment.anchorLamport,
            siteId: comment.anchorSiteId
          });
        } catch (error) {
          rect = null;
        }
        if (!rect) return;

        var mark = document.createElement('span');
        mark.className = 'anchor-mark';
        mark.style.left = rect.left + 'px';
        mark.style.top = rect.top + 'px';
        mark.style.height = rect.height + 'px';

        var pin = document.createElement('button');
        pin.type = 'button';
        pin.className = 'anchor-pin';
        pin.textContent = String(seq);
        pin.setAttribute('aria-label', '定位第 ' + seq + ' 条评论');
        pin.style.left = (rect.edge + 8) + 'px';
        pin.style.top = rect.top + 'px';
        pin.addEventListener('click', function (event) {
          event.stopPropagation();
          revealComment(comment);
        });

        anchorLayer.appendChild(mark);
        anchorLayer.appendChild(pin);
      });
    }

4. Click handler (same panel, scroll card, highlight, then flash the anchor):

    function revealComment(comment) {
      var tab = document.getElementById('rail-tab-comments');
      if (tab && tab.getAttribute('aria-selected') !== 'true') tab.click();
      var card = listEl.querySelector(
        '[data-comment-id="' + String(comment.id) + '"]');
      if (card) {
        card.scrollIntoView({ block: 'center', behavior: 'smooth' });
        card.classList.add('is-highlighted');
        window.setTimeout(function () {
          card.classList.remove('is-highlighted');
        }, 1200);
      }
      focusCommentAnchor(comment);
    }

5. Hooks - wire once, at the module's init section:
   - `scheduleAnchorLayout()` at the end of `renderComments()` (after the
     existing `schedulePreviewRetry(retryState)` line) AND on the early-return
     paths that clear the list (the empty-state branches), so stale marks never
     survive a filter change.
   - `document.getElementById('editor')` (guard for null): `input` listener ->
     `scheduleAnchorLayout()`; also a MutationObserver on childList +
     characterData (remote inserts, DOM normalisation) -> same call.
   - `window` `resize` -> `scheduleAnchorLayout()`.
   - No setInterval anywhere.

6. When the session/doc goes away the layer must be emptied: `layoutAnchorMarks`
   already clears it and returns early on `!loggedIn || !currentDocId`, so make
   sure it is also called from that path.

## Acceptance (run and paste REAL output)

1. `node scripts/check-frontend-ids.mjs < /dev/null` -> OK: all 31 required ids present
2. `grep -n 'id="anchor-layer"' src/main/resources/static/index.html` -> 1 line
3. `grep -n "getAnchorRect" src/main/resources/static/editor.js src/main/resources/static/comments.js` -> defined in editor.js bridge, consumed in comments.js
4. `grep -c "anchor-pin\|anchor-mark" src/main/resources/static/style.css` -> 2 or more
5. `node -e "['editor','comments'].forEach(f=>new Function(require('fs').readFileSync('src/main/resources/static/'+f+'.js','utf8')));console.log('parses')"`
6. `bash mvn17.sh test` -> Tests run: 148, Failures: 0, Errors: 0, Skipped: 0 / BUILD SUCCESS
7. `git diff --stat` -> only index.html, style.css, editor.js, comments.js
8. `grep -n "setInterval" src/main/resources/static/comments.js` -> no output

Report: the helper you added to the bridge, the layout function, each
acceptance output, and the rollback command:
  git checkout -- src/main/resources/static/index.html src/main/resources/static/style.css src/main/resources/static/editor.js src/main/resources/static/comments.js
Keep the final report ASCII/CJK only (no arrows, no U+2212 minus, no check marks).
