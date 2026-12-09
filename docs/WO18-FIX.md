# WO-18 Fix: version panel stuck at "no access" on first load

Working directory: C:/My Project/tentative/CollabDoc

## Symptom (found in a real browser, not by unit tests)
A logged-in OWNER opens `/?doc=<his doc>` for the first time. The 版本历史 card shows `无权进行此操作`, count `0`, and the list never loads. A direct `fetch('/api/docs/<doc>/versions', {Authorization: Bearer ...})` from the same page returns `200` with the versions. Pressing F5 makes the panel load correctly. So the API and permissions are fine; the frontend permanently caches an early failure.

## Root cause
`history.js` calls `applySession(null)` at script load and seeds the session from `CollabDocBridge.getSession()`. At that moment editor.js may not have finished its role preflight yet, so the first `loadVersionList()` can run with a token/role that the server rejects with 403. `loadVersionList()` stores `listError = describeFailure(result)` and `renderList()` shows the error, but `applySession()` has already set:

```js
var signature = currentDocId + '|' + (loggedIn ? '1' : '0');
lastSignature = signature;
```

Every later `collabdoc:state` event that carries the now-correct OWNER role computes the SAME signature and `docChanged === false`, so `applySession()` returns early and never retries. Refreshing the page resets the module state, which is why F5 fixes it.

## Fix (only src/main/resources/static/history.js)
1. Include the effective permission context in the de-duplication signature, e.g. `currentDocId + '|' + (loggedIn ? '1' : '0') + '|' + (currentRole || '') + '|' + (token() ? '1' : '0')`. A transition from no role to OWNER/EDITOR must produce a different signature and trigger a reload.
2. In `loadVersionList()`, when `!result.ok`, clear `lastSignature = ''` before returning, so a subsequent state event can retry the failed load. Keep the existing error message rendering.
3. Do not change the API calls, permission rules, HTML ids, or any other file. Do not touch editor.js, crdt.js, comments.js, presence.js, Java.

## Acceptance (paste REAL output)
1. `node --check src/main/resources/static/history.js` -> syntax OK.
2. `bash mvn17.sh test` -> 140/140 green.
3. `git status --short` -> only history.js changed (plus the already-untracked WO18-TASK.md / WO18-FIX.md).
4. Explain in one paragraph why a 403 on first load no longer sticks.

Do NOT git commit. PM will re-run the real-browser first-load scenario.
