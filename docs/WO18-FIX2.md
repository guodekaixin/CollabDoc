# WO-18 Fix 2: stale error message after a successful retry

Working directory: C:/My Project/tentative/CollabDoc

## Symptom
After WO18-FIX, a first load may still show `无权进行此操作` in `#version-message` even though the list has successfully loaded and shows the correct empty state (`暂无版本，点击上方按钮保存当前版本。`). The early 403's message is never cleared.

## Fix (only src/main/resources/static/history.js)
In `loadVersionList()`, in the SUCCESS branch (`if (result.ok)`), clear the status message with `notify('', '')` right after the list is rendered. Keep all other behaviour unchanged; do not touch any other file.

## Acceptance
1. `node --check src/main/resources/static/history.js` -> syntax OK.
2. `bash mvn17.sh test` -> 140/140 green.
3. Explain in one sentence why this clears the stale message.
Do NOT git commit.
