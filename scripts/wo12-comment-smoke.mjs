// WO-12 real-chain smoke test: comment backend over actual HTTP + WebSocket.
// Uses Node 24 built-in WebSocket. Run against a live server on 18080 (test profile).
const BASE = 'http://127.0.0.1:18080';
const WS = 'ws://127.0.0.1:18080';

async function post(path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const r = await fetch(BASE + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data };
}
async function get(path, token) {
  const headers = {}; if (token) headers['Authorization'] = 'Bearer ' + token;
  const r = await fetch(BASE + path, { headers });
  const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data };
}
async function del(path, token) {
  const headers = {}; if (token) headers['Authorization'] = 'Bearer ' + token;
  const r = await fetch(BASE + path, { method: 'DELETE', headers });
  return { status: r.status };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function openWs(docId, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS}/ws/doc/${docId}?token=${encodeURIComponent(token)}`);
    const state = { ws, welcome: null, ops: [] };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === 'WELCOME') { state.welcome = msg; resolve(state); }
      else state.ops.push(msg);
    };
    ws.onerror = reject;
  });
}
function sendInsert(ws, value, refId) {
  // Operation JSON shape from Operation.java: type, targetId{lamport,siteId}, refId, value
  const op = { type: 'INSERT', targetId: { lamport: 1, siteId: ws._sid || 'smoke' },
               refId: refId || null, value };
  ws.send(JSON.stringify(op));
  return op;
}

function assert(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); process.exit(1); }
  console.log('ok -', msg);
}

(async () => {
  const suffix = Date.now().toString().slice(-6);
  const owner = 'cmt_owner_' + suffix;
  const viewer = 'cmt_viewer_' + suffix;
  const docId = 'cmt_doc_' + suffix;

  // 1. register + login two users
  let r = await post('/api/auth/register', { username: owner, password: '123456' });
  assert(r.status === 201, 'register owner 201');
  r = await post('/api/auth/register', { username: viewer, password: '123456' });
  assert(r.status === 201, 'register viewer 201');
  r = await post('/api/auth/login', { username: owner, password: '123456' });
  assert(r.status === 200 && r.data.token, 'login owner returns token');
  const ownerToken = r.data.token;
  r = await post('/api/auth/login', { username: viewer, password: '123456' });
  const viewerToken = r.data.token;

  // 2. owner opens doc via WS handshake -> becomes OWNER
  const a = await openWs(docId, ownerToken);
  assert(!!a.welcome, 'owner WS handshake WELCOME');
  await sleep(200);
  r = await get(`/api/docs/${docId}/role`, ownerToken);
  assert(r.status === 200 && r.data.role === 'OWNER', 'owner has OWNER role on doc');

  // 3. grant viewer a VIEWER role
  r = await post(`/api/docs/${docId}/grant`, { username: viewer, role: 'VIEWER' }, ownerToken);
  assert(r.status === 200, 'owner grants VIEWER to second user');

  // 4. create a comment anchored to an existing char id.
  //    Use a char id that does not exist -> orphaned should be true (covers detection path).
  const anchor = { anchorLamport: 999999, anchorSiteId: 'ghost-site' };
  r = await post(`/api/docs/${docId}/comments`,
      { content: 'hello comment', ...anchor }, ownerToken);
  assert(r.status === 201 && r.data.id, 'create comment 201 with id');
  const commentId = r.data.id;
  assert(r.data.orphaned === true, 'unknown anchor -> orphaned=true');

  // 5. list: owner sees it (default resolved=false)
  r = await get(`/api/docs/${docId}/comments`, ownerToken);
  assert(r.status === 200 && Array.isArray(r.data) && r.data.some(c => c.id === commentId),
      'owner lists open comment');

  // 6. viewer can list but cannot create (VIEWER 403)
  r = await get(`/api/docs/${docId}/comments`, viewerToken);
  assert(r.status === 200, 'viewer can list comments');
  r = await post(`/api/docs/${docId}/comments`,
      { content: 'viewer tries', ...anchor }, viewerToken);
  assert(r.status === 403, 'viewer create comment -> 403');

  // 7. viewer cannot resolve (403)
  r = await post(`/api/docs/${docId}/comments/${commentId}/resolve`, {}, viewerToken);
  assert(r.status === 403, 'viewer resolve -> 403');

  // 8. owner resolve -> returns resolved=true, then default list hides it
  r = await post(`/api/docs/${docId}/comments/${commentId}/resolve`, {}, ownerToken);
  assert(r.status === 200 && r.data.resolved === true, 'owner resolve -> resolved=true');
  r = await get(`/api/docs/${docId}/comments`, ownerToken);
  assert(!r.data.some(c => c.id === commentId), 'resolved comment hidden from default list');
  r = await get(`/api/docs/${docId}/comments?resolved=true`, ownerToken);
  assert(r.data.some(c => c.id === commentId), 'resolved comment visible with resolved=true');

  // 9. reply then cascade delete
  r = await post(`/api/docs/${docId}/comments`,
      { content: 'a reply', ...anchor, parentId: commentId }, ownerToken);
  assert(r.status === 201 && r.data.parentId === commentId, 'create reply with parentId');
  const replyId = r.data.id;
  r = await del(`/api/docs/${docId}/comments/${commentId}`, ownerToken);
  assert(r.status === 204, 'owner delete parent -> 204');
  r = await get(`/api/docs/${docId}/comments?resolved=all`, ownerToken);
  assert(!r.data.some(c => c.id === commentId || c.id === replyId), 'cascade delete removed reply');

  // 10. invalid token -> 401; no role -> 403
  r = await get(`/api/docs/${docId}/comments`, 'bad-token');
  assert(r.status === 401, 'invalid token -> 401');
  const outsider = 'cmt_out_' + suffix;
  await post('/api/auth/register', { username: outsider, password: '123456' });
  r = await post('/api/auth/login', { username: outsider, password: '123456' });
  r = await get(`/api/docs/${docId}/comments`, r.data.token);
  assert(r.status === 403, 'user with no role -> 403');

  a.ws.close();
  console.log('WO-12 REAL-CHAIN SMOKE TEST PASSED');
})().catch(e => { console.error('ERROR', e); process.exit(1); });
