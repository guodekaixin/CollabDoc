// WO-19 integration smoke: three real users in the SAME room exercise comments,
// presence/cursor awareness and version history over real HTTP + WebSocket.
//
// Usage:
//   node scripts/wo19-integration-smoke.mjs
//   COLLABDOC_BASE=http://127.0.0.1:18089 node scripts/wo19-integration-smoke.mjs
//
// Only Node built-ins (global fetch + WebSocket, Node 22+) are used.
const BASE = process.env.COLLABDOC_BASE || 'http://127.0.0.1:18089';
const WS = BASE.replace(/^http/, 'ws');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function assert(condition, message) {
  if (!condition) {
    console.error('FAIL:', message);
    process.exit(1);
  }
  console.log('ok -', message);
}

async function request(method, path, body, token) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, data };
}

const post = (path, body, token) => request('POST', path, body, token);
const get = (path, token) => request('GET', path, undefined, token);

// Opens a WS client and resolves once WELCOME arrives. All later frames are
// retained so presence assertions read the real broadcast list.
function openWs(docId, token, label) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS}/ws/doc/${docId}?token=${encodeURIComponent(token)}`);
    const state = { label, ws, frames: [] };
    let timer;
    ws.onmessage = event => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      state.frames.push(message);
      if (message.type === 'WELCOME') {
        clearTimeout(timer);
        resolve(state);
      }
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error(`WebSocket error for ${label}`));
    };
    timer = setTimeout(() => {
      if (!state.frames.some(frame => frame.type === 'WELCOME')) {
        reject(new Error(`WebSocket WELCOME timeout for ${label}`));
      }
    }, 8000);
  });
}

function latestAwareness(st) {
  for (let i = st.frames.length - 1; i >= 0; i--) {
    const frame = st.frames[i];
    if (frame.type === 'AWARENESS' || frame.type === 'AWARENESS_SNAPSHOT') {
      return Array.isArray(frame.users) ? frame.users : [];
    }
  }
  return [];
}

async function sendCursor(st, cursor) {
  st.ws.send(JSON.stringify({ type: 'AWARENESS_UPDATE', cursor, selectionEnd: null }));
  // Stay above the server's 100ms per-document broadcast throttle.
  await sleep(180);
}

(async () => {
  const suffix = Date.now().toString();
  const owner = 'wo19_owner_' + suffix;
  const editor = 'wo19_editor_' + suffix;
  const viewer = 'wo19_viewer_' + suffix;
  const doc = 'wo19_doc_' + suffix;
  const otherDoc = 'wo19_doc2_' + suffix;
  const password = '123456';

  // The HTTP API accepts the anchor as anchorLamport / anchorSiteId; this is
  // the same {lamport, siteId} CharId used elsewhere on the wire.
  const anchor = { lamport: 1, siteId: 'seed' };
  const anchorBody = { anchorLamport: anchor.lamport, anchorSiteId: anchor.siteId };

  // --- Setup: register + login three real users -------------------------
  for (const username of [owner, editor, viewer]) {
    const result = await post('/api/auth/register', { username, password });
    assert(result.status === 201, `registered ${username} (201)`);
  }
  const login = async username => {
    const result = await post('/api/auth/login', { username, password });
    assert(result.status === 200 && !!result.data.token, `login ${username} returns token (200)`);
    return result.data.token;
  };
  const ownerToken = await login(owner);
  const editorToken = await login(editor);
  const viewerToken = await login(viewer);

  // Owner opens the doc first, which claims it and creates the OWNER ACL row.
  const ownerWs = await openWs(doc, ownerToken, 'owner');
  assert(ownerWs.frames.some(frame => frame.type === 'WELCOME'), 'owner joined room (WELCOME)');

  let result = await get(`/api/docs/${doc}/role`, ownerToken);
  assert(result.status === 200 && result.data.role === 'OWNER',
      'owner role endpoint reports OWNER');

  result = await post(`/api/docs/${doc}/grant`, { username: editor, role: 'EDITOR' }, ownerToken);
  assert(result.status === 200 && result.data.role === 'EDITOR', 'owner grants EDITOR to editor (200)');
  result = await post(`/api/docs/${doc}/grant`, { username: viewer, role: 'VIEWER' }, ownerToken);
  assert(result.status === 200 && result.data.role === 'VIEWER', 'owner grants VIEWER to viewer (200)');

  // The remaining two users join the SAME room.
  const editorWs = await openWs(doc, editorToken, 'editor');
  const viewerWs = await openWs(doc, viewerToken, 'viewer');
  assert(editorWs.frames.some(frame => frame.type === 'WELCOME'), 'editor joined room (WELCOME)');
  assert(viewerWs.frames.some(frame => frame.type === 'WELCOME'), 'viewer joined room (WELCOME)');

  // --- 1. Comments: owner creates, editor replies, viewer reads only -----
  result = await post(`/api/docs/${doc}/comments`,
      { content: 'integration owner comment', ...anchorBody, parentId: null }, ownerToken);
  assert(result.status === 201 && !!result.data.id, 'owner creates anchored comment (201)');
  const commentId = result.data.id;

  result = await post(`/api/docs/${doc}/comments`,
      { content: 'integration editor reply', ...anchorBody, parentId: commentId }, editorToken);
  assert(result.status === 201 && result.data.parentId === commentId,
      'editor replies to the owner comment (201)');
  const replyId = result.data.id;

  result = await get(`/api/docs/${doc}/comments?resolved=all`, viewerToken);
  assert(result.status === 200 && Array.isArray(result.data)
      && result.data.some(comment => comment.id === commentId)
      && result.data.some(comment => comment.id === replyId),
      'viewer lists the comment thread (200)');

  result = await post(`/api/docs/${doc}/comments`,
      { content: 'viewer must not comment', ...anchorBody }, viewerToken);
  assert(result.status === 403, 'viewer create comment -> 403');

  // --- 2. Presence: three distinct cursors in the same room --------------
  // Keyed by the REAL usernames: presenceClients holds username strings, so a
  // `cursors[username]` lookup must not assume the short owner/editor/viewer
  // names (that mistake silently sent `cursor: undefined`, which the server
  // correctly treated as a heartbeat and the assertion caught).
  const cursors = {};
  cursors[owner] = { lamport: 11, siteId: 'wo19-owner-' + suffix };
  cursors[editor] = { lamport: 12, siteId: 'wo19-editor-' + suffix };
  cursors[viewer] = { lamport: 13, siteId: 'wo19-viewer-' + suffix };
  const presenceClients = [
    [owner, ownerWs],
    [editor, editorWs],
    [viewer, viewerWs],
  ];

  // Two rounds keep every client's latest full snapshot up to date even when
  // the server throttles one of the UPDATE broadcasts.
  for (let round = 0; round < 2; round++) {
    for (const [username, client] of presenceClients) {
      await sendCursor(client, cursors[username]);
    }
  }
  await sleep(500);

  for (const [username, client] of presenceClients) {
    const names = latestAwareness(client).map(user => user.username);
    assert([owner, editor, viewer].every(name => names.includes(name)),
        `${username} client's awareness list contains all three users`);
  }

  for (const [username, cursor] of Object.entries(cursors)) {
    const cursorVisible = presenceClients.some(([, client]) =>
        latestAwareness(client).some(user => user.username === username
            && user.cursor
            && user.cursor.lamport === cursor.lamport
            && user.cursor.siteId === cursor.siteId));
    assert(cursorVisible, `${username} cursor is present on at least one client's list`);
  }

  // --- 3. Versions: owner/editor write, viewer reads, restore is append-only
  result = await post(`/api/docs/${doc}/versions`, { label: 'integration-1' }, ownerToken);
  assert(result.status === 201 && result.data.versionNo === 1
      && result.data.label === 'integration-1',
      'owner creates version integration-1 (201)');

  result = await post(`/api/docs/${doc}/versions`, { label: 'integration-2' }, editorToken);
  assert(result.status === 201 && result.data.versionNo === 2
      && result.data.label === 'integration-2',
      'editor creates version integration-2 (201)');

  result = await get(`/api/docs/${doc}/versions`, viewerToken);
  assert(result.status === 200 && Array.isArray(result.data) && result.data.length === 2,
      'viewer lists 2 versions (200)');

  result = await get(`/api/docs/${doc}/versions/diff?from=1&to=2`, viewerToken);
  assert(result.status === 200, 'viewer diffs version 1 -> 2 (200)');

  result = await post(`/api/docs/${doc}/versions`, { label: 'viewer-must-not' }, viewerToken);
  assert(result.status === 403, 'viewer create version -> 403');

  result = await post(`/api/docs/${doc}/versions/1/restore`, undefined, ownerToken);
  assert(result.status === 200 && result.data.restoredVersionNo === 1
      && result.data.newVersionNo > 1,
      'owner restores version 1 (200, newVersionNo > 1)');

  // --- 4. Isolation: a second document leaks nothing ---------------------
  const otherWs = await openWs(otherDoc, ownerToken, 'owner-other-doc');
  assert(otherWs.frames.some(frame => frame.type === 'WELCOME'),
      'owner joined the second document (WELCOME)');

  result = await get(`/api/docs/${otherDoc}/comments?resolved=all`, ownerToken);
  assert(result.status === 200 && Array.isArray(result.data) && result.data.length === 0,
      'second document has no comments (isolation)');

  result = await get(`/api/docs/${otherDoc}/versions`, ownerToken);
  assert(result.status === 200 && Array.isArray(result.data) && result.data.length === 0,
      'second document has no versions (isolation)');

  [ownerWs, editorWs, viewerWs, otherWs].forEach(client => client.ws.close());
  console.log('WO19 INTEGRATION SMOKE PASSED');
})().catch(error => {
  console.error('FAIL:', error && error.message ? error.message : error);
  process.exit(1);
});
