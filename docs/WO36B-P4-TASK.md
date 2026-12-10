# WO-36b / P4 step 2: unified empty states

Goal: replace the four ad-hoc empty-state styles with one `.empty-state`
component (32px icon chip + 14/600 title + 13/1.5 description + optional
primary button), per plan P4 C.

Scope - exactly these 4 files:
- src/main/resources/static/style.css
- src/main/resources/static/comments.js    (only its emptyState() and its call sites)
- src/main/resources/static/history.js     (only its emptyList() and its call sites)
- src/main/resources/static/editor.js      (only the two members-list empty builders)
DO NOT touch presence.js (it is not in this phase's scope - its empty state is
styled through CSS only), crdt.js, layout.js, index.html, Java, docs, README.
No commit, no push, no browser checks.

## Hard constraints

1. Every existing message STRING must stay byte-identical (smoke scripts and
   tests match them): 暂无评论, 暂无未解决的评论, 暂无已解决的评论, 暂无版本, 暂无成员,
   and all loading / error / not-logged-in strings. You may SPLIT a string into
   a title and a description only as described below, and only for the three
   true empty strings listed there.
2. Changing / error / loading states stay plain text (no icon, no card look):
   请先登录并打开文档后查看评论。, 请先打开文档后查看评论。, 请重新登录后查看评论。,
   无权查看该文档的评论。, 评论加载失败，请稍后重试。, 正在加载评论…,
   请先打开文档后查看版本历史。, 正在加载版本…, 加载中…
3. Class names that other code or CSS depends on (.comments-empty,
   .version-empty, .members-empty, .presence-empty) must stay ON the element,
   in addition to the new classes. Do not rename them.
4. Do not change any data logic, filtering, ordering, permissions, or API call.
5. Do not remove the `list-style: none` behaviour of list-item empty states.

## A. CSS - the component

In style.css, add near the other shared components, and then simplify the four
legacy rules so they only carry layout leftovers:

    /* WO-36b: one empty-state shape for every panel. The icon is a soft accent
       chip with a small outlined square inside; a later phase can swap in real
       icons without touching layout. */
    .empty-state {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
      margin: 0;
      padding: 22px 12px;
      text-align: center;
      list-style: none;
    }

    .empty-state-icon {
      flex: none;
      width: 32px;
      height: 32px;
      border-radius: var(--radius-sm);
      background: var(--accent-soft);
    }

    .empty-state-icon::before {
      content: "";
      display: block;
      width: 12px;
      height: 12px;
      margin: 10px auto;
      border: 2px solid var(--accent);
      border-radius: 3px;
      opacity: 0.45;
    }

    .empty-state-title {
      margin: 0;
      color: var(--text);
      font-size: 14px;
      font-weight: 600;
      line-height: 1.4;
    }

    .empty-state-desc {
      margin: 0;
      color: var(--text-tertiary);
      font-size: 13px;
      line-height: 1.5;
    }

    .empty-state .doc-btn {
      margin-top: var(--space-1);
    }

Then:
- `.comments-empty`, `.version-empty`, `.members-empty` keep their padding /
  colour / font-size rules as the PLAIN TEXT variant (they must still look
  right for loading and error messages). Make sure they do not fight the
  .empty-state box: when both classes are present, .empty-state's padding and
  centring must win (put the .empty-state block AFTER the legacy rules, or give
  it the more specific selector `.empty-state.comments-empty` etc. - your call,
  but verify by eye in the CSS cascade).
- `.presence-empty` (CSS only, presence.js sets textContent on this <li>):
  turn it into the same visual language without changing its markup:

    .presence-empty {
      padding: 18px 8px;
      color: var(--text-tertiary);
      font-size: var(--text-sm);
      list-style: none;
      text-align: center;
    }

    .presence-empty::before {
      content: "";
      display: block;
      width: 32px;
      height: 32px;
      margin: 0 auto 8px;
      border-radius: var(--radius-sm);
      background: var(--accent-soft);
    }

  (No text change: presence.js still writes 暂无其他人在线.)

## B. comments.js

Replace the body of emptyState(message) with a version that takes an optional
second argument `kind`:

    function emptyState(message, kind) {
      listEl.textContent = '';
      if (kind !== 'empty') {
        var line = document.createElement('p');
        line.className = 'comments-empty';
        line.textContent = message;
        listEl.appendChild(line);
        return;
      }
      var box = document.createElement('div');
      box.className = 'comments-empty empty-state';
      var icon = document.createElement('span');
      icon.className = 'empty-state-icon';
      icon.setAttribute('aria-hidden', 'true');
      var title = document.createElement('p');
      title.className = 'empty-state-title';
      title.textContent = message;
      var desc = document.createElement('p');
      desc.className = 'empty-state-desc';
      desc.textContent = emptyDescription(message);
      box.appendChild(icon);
      box.appendChild(title);
      box.appendChild(desc);
      listEl.appendChild(box);
    }

with a tiny helper:

    function emptyDescription(message) {
      if (message === '暂无未解决的评论') return '所有评论都已解决。';
      if (message === '暂无已解决的评论') return '解决一条评论后会出现在这里。';
      return '把光标放在正文里，就能为那段文字添加第一条评论。';
    }

Then pass 'empty' as the second argument ONLY at the three true-empty sites
(lines ~644, ~646, ~648 - 暂无评论 / 暂无未解决的评论 / 暂无已解决的评论).
Every other call site keeps a single argument and stays plain text.

## C. history.js

Replace emptyList(message) with:

    function emptyList(message, kind) {
      listEl.textContent = '';
      if (kind !== 'empty') {
        var item = document.createElement('li');
        item.className = 'version-empty';
        item.textContent = message;
        listEl.appendChild(item);
        return;
      }
      var box = document.createElement('li');
      box.className = 'version-empty empty-state';
      var icon = document.createElement('span');
      icon.className = 'empty-state-icon';
      icon.setAttribute('aria-hidden', 'true');
      var title = document.createElement('p');
      title.className = 'empty-state-title';
      title.textContent = '暂无版本';
      var desc = document.createElement('p');
      desc.className = 'empty-state-desc';
      desc.textContent = '点击上方按钮保存当前内容为一个版本。';
      box.appendChild(icon);
      box.appendChild(title);
      box.appendChild(desc);
      listEl.appendChild(box);
    }

and change the ~287 call site to `emptyList('暂无版本', 'empty')`. The message
text itself must stay 暂无版本 (the old combined string 暂无版本，点击上方按钮保存当前版本。
was one sentence; splitting it into title 暂无版本 + the description above is the
one allowed copy change, and the substring 暂无版本 must still be present).

## D. editor.js

Both members-list empty builders (~916 and ~955):
- keep the 加载中… case exactly as it is today (plain li.members-empty).
- turn the 暂无成员 case into the component:

    var empty = document.createElement('li');
    empty.className = 'members-empty empty-state';
    var emptyIcon = document.createElement('span');
    emptyIcon.className = 'empty-state-icon';
    emptyIcon.setAttribute('aria-hidden', 'true');
    var emptyTitle = document.createElement('p');
    emptyTitle.className = 'empty-state-title';
    emptyTitle.textContent = '暂无成员';
    var emptyDesc = document.createElement('p');
    emptyDesc.className = 'empty-state-desc';
    emptyDesc.textContent = '在下方输入用户名并选择角色即可授权。';
    empty.appendChild(emptyIcon);
    empty.appendChild(emptyTitle);
    empty.appendChild(emptyDesc);
    membersList.appendChild(empty);

Keep variable naming style of the surrounding code and do not touch anything
else in that function.

## Acceptance (run and paste REAL output)

1. `node scripts/check-frontend-ids.mjs < /dev/null` -> OK: all 31 required ids present
2. `grep -c 'empty-state' src/main/resources/static/style.css src/main/resources/static/comments.js src/main/resources/static/history.js src/main/resources/static/editor.js` (all four > 0)
3. `grep -n "emptyState('暂无\|emptyList('暂无\|'暂无成员'" src/main/resources/static/*.js` (paste lines)
4. `git diff --stat` -> only style.css, comments.js, history.js, editor.js
5. `git status --short` -> presence.js / layout.js / index.html NOT modified
6. `node -e "['editor','comments','history'].forEach(f=>new Function(require('fs').readFileSync('src/main/resources/static/'+f+'.js','utf8')));console.log('parses')"`
7. `bash mvn17.sh test` -> Tests run: 148, Failures: 0, Errors: 0, Skipped: 0 / BUILD SUCCESS

Report: changed files, the exact empty-state markup produced for each module,
each acceptance output, and the rollback command:
  git checkout -- src/main/resources/static/style.css src/main/resources/static/comments.js src/main/resources/static/history.js src/main/resources/static/editor.js
Keep the final report ASCII/CJK only (no arrows, no U+2212 minus, no check marks).
