# WO-20 Work Order: Plain-text paste and caret addressing fix

Working directory: C:/My Project/tentative/CollabDoc

## Problem (reported by the user)
Pasting content copied from a random web page keeps its original look (like a screenshot inserted into the editor). The pasted image-like content cannot be selected with the caret. Trying to delete it makes the whole paragraph after the caret disappear.

## Root cause found by PM
`editor.js` uses `editor.innerText` as the "current" side of `diffToOperations()`, which assumes the editor contains exactly ONE text node. A rich-text paste inserts `<div>/<span>/<img>` nodes, so:
- `innerText` includes line breaks / image placeholders that do not exist in `crdt.content()`;
- the index into `visibleIds` no longer matches the DOM caret offset;
- the common-prefix/suffix diff computes a wrong delete range, wiping the rest of the paragraph.
`anchorAtCaret()` also assumes a single text node. There is no `paste` handler.

## Scope: ONLY `src/main/resources/static/editor.js`
Do not touch crdt.js, comments.js, presence.js, history.js, index.html, style.css or Java.

## Required changes
1. Add an `editor.addEventListener('paste', ...)` handler:
   - `event.preventDefault()`;
   - read ONLY `text/plain` from `clipboardData`;
   - if the text is empty (e.g. the clipboard holds only an image/HTML), insert nothing;
   - otherwise insert it as plain text with `document.execCommand('insertText', false, text)` so the normal `input` -> `diffToOperations()` path runs and the caret stays natural.
   - Do NOT insert `text/html`, and never set `editor.innerHTML` from clipboard data.
2. Add a `drop` handler with the same plain-text-only policy (`dataTransfer.getData('text/plain')`); ignore file/image drops.
3. In `handleInput()`, use `editor.textContent` instead of `editor.innerText` for the "current" text. CRDT content is plain text with no newline normalisation, so `textContent` is the correct source of truth. Keep all existing guards.
4. Defensive DOM normalisation at the start of `handleInput()` (before reading text): if `#editor` has any element/child-node other than a single text node, capture the caret's text offset, replace the editor contents with the plain `textContent`, restore the caret at that offset, then return (let the next input event run the diff). This repairs already-polluted DOM from earlier pastes and drag/drop. Never let a non-text node remain in the editor.
5. Keep `anchorAtCaret()` working (it already assumes a single text node; normalisation guarantees that). Do not change the CRDT, WebSocket protocol, or any other bridge method.

## Acceptance (paste REAL output)
1. `node --check src/main/resources/static/editor.js` -> syntax OK.
2. `bash mvn17.sh test` -> 140/140 green.
3. `git status --short` -> only editor.js changed (plus untracked work-order docs).
4. Explain in 2 sentences why the old diff wiped the paragraph after the caret.
Do NOT git commit. PM will verify in a real browser with a rich-text paste and delete.
