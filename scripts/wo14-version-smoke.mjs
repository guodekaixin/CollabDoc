// WO-14 real-chain smoke: version history, restore (append-only), diff, permissions.
const BASE = 'http://127.0.0.1:18082';
const WS = 'ws://127.0.0.1:18082';
const sleep = ms => new Promise(r => setTimeout(r, ms));
function assert(c, m) { if (!c) { console.error('FAIL:', m); process.exit(1); } console.log('ok -', m); }

async function req(method, p, body, token) {
  const h = {}; if (body !== undefined) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let d; try { d = JSON.parse(t); } catch { d = t; }
  return { status: r.status, data: d };
}
const post = (p, b, t) => req('POST', p, b, t);
const get = (p, t) => req('GET', p, undefined, t);

function openWs(docId, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS}/ws/doc/${docId}?token=${encodeURIComponent(token)}`);
    const st = { ws, frames: [], ready: false };
    ws.onmessage = e => { const m = JSON.parse(e.data); st.frames.push(m);
      if (m.type === 'WELCOME') { st.ready = true; resolve(st); } };
    ws.onerror = reject;
    setTimeout(() => { if (!st.ready) reject(new Error('WS timeout')); }, 5000);
  });
}

// Insert a whole string char by char as RGA INSERT operations, chaining refIds.
async function typeText(st, site, text, startLamport) {
  let lamport = startLamport;
  let refId = null;
  for (const ch of text) {
    const targetId = { lamport: ++lamport, siteId: site };
    st.ws.send(JSON.stringify({ type: 'INSERT', targetId, refId, value: ch }));
    refId = targetId;
    await sleep(15);
  }
  await sleep(200);
  return lamport;
}

(async () => {
  const s = Date.now().toString().slice(-6);
  const owner = 'ver_o_' + s, viewer = 'ver_v_' + s, outsider = 'ver_x_' + s;
  const doc = 'ver_doc_' + s, site = 'site-' + s;
  for (const u of [owner, viewer, outsider]) await post('/api/auth/register', { username: u, password: '123456' });
  const login = async u => (await post('/api/auth/login', { username: u, password: '123456' })).data.token;
  const to = await login(owner), tv = await login(viewer), tx = await login(outsider);

  // owner joins -> becomes OWNER
  const ws = await openWs(doc, to);
  await sleep(150);
  let r = await get(`/api/docs/${doc}/role`, to);
  assert(r.data.role === 'OWNER', 'owner has OWNER');

  // type "Hello" -> version 1
  await typeText(ws, site, 'Hello', 0);
  r = await post(`/api/docs/${doc}/versions`, { label: 'first' }, to);
  assert(r.status === 201 && r.data.versionNo === 1, 'created version 1');

  // type " Brave" -> version 2
  let lamport = await typeText(ws, site + '-2', ' Brave', 100);
  r = await post(`/api/docs/${doc}/versions`, { label: 'second' }, to);
  assert(r.status === 201 && r.data.versionNo === 2, 'created version 2');

  // list newest-first
  r = await get(`/api/docs/${doc}/versions`, to);
  assert(r.status === 200 && r.data.length === 2, 'list has 2 versions');
  assert(r.data[0].versionNo === 2 && r.data[1].versionNo === 1, 'list newest-first');

  // diff 1 -> 2 should show additions (Brave)
  r = await get(`/api/docs/${doc}/versions/diff?from=1&to=2`, to);
  assert(r.status === 200 && r.data.additions > 0, 'diff 1->2 reports additions');
  // diff 1 -> current equals diff to version 2 here
  r = await get(`/api/docs/${doc}/versions/diff?from=1&to=current`, to);
  assert(r.status === 200 && r.data.additions > 0, 'diff to=current works');

  // restore version 1 (append-only). Record WS frame count first for broadcast check.
  const framesBefore = ws.frames.length;
  r = await post(`/api/docs/${doc}/versions/1/restore`, undefined, to);
  assert(r.status === 200, 'restore v1 -> 200');
  const restore = r.data;
  assert(restore.restoredVersionNo === 1 && restore.appendedOperations > 0, 'restore appended operations');
  assert(restore.newVersionNo === 3, 'restore created pre-restore checkpoint v3');
  await sleep(300);
  assert(ws.frames.length > framesBefore, 'live WS client received restore operation broadcasts');

  // Content now equals v1: snapshot current into v4 and diff v4 vs v1 must be empty.
  r = await post(`/api/docs/${doc}/versions`, { label: 'after-restore' }, to);
  assert(r.status === 201 && r.data.versionNo === 4, 'created version 4 from restored content');
  r = await get(`/api/docs/${doc}/versions/diff?from=4&to=1`, to);
  assert(r.status === 200 && r.data.additions === 0 && r.data.deletions === 0,
      'restored content equals v1 (empty diff)');

  // Reversibility: restore the pre-restore checkpoint (v3) -> content back to v2 state.
  r = await post(`/api/docs/${doc}/versions/3/restore`, undefined, to);
  assert(r.status === 200, 'restore pre-restore checkpoint v3 -> 200');
  await sleep(200);
  r = await post(`/api/docs/${doc}/versions`, { label: 'after-undo' }, to);
  const v5 = r.data.versionNo;
  r = await get(`/api/docs/${doc}/versions/diff?from=${v5}&to=2`, to);
  assert(r.status === 200 && r.data.additions === 0 && r.data.deletions === 0,
      'undo restore returns content to v2 (empty diff)');

  // Restore unknown version -> 404
  r = await post(`/api/docs/${doc}/versions/999/restore`, undefined, to);
  assert(r.status === 404, 'restore unknown version -> 404');

  // Permissions
  r = await post(`/api/docs/${doc}/grant`, { username: viewer, role: 'VIEWER' }, to);
  assert(r.status === 200, 'granted VIEWER');
  r = await get(`/api/docs/${doc}/versions`, tv);
  assert(r.status === 200, 'VIEWER can list versions');
  r = await get(`/api/docs/${doc}/versions/diff?from=1&to=2`, tv);
  assert(r.status === 200, 'VIEWER can diff');
  r = await post(`/api/docs/${doc}/versions`, {}, tv);
  assert(r.status === 403, 'VIEWER create version -> 403');
  r = await post(`/api/docs/${doc}/versions/1/restore`, undefined, tv);
  assert(r.status === 403, 'VIEWER restore -> 403');
  r = await get(`/api/docs/${doc}/versions`, 'bad-token');
  assert(r.status === 401, 'invalid token -> 401');
  r = await get(`/api/docs/${doc}/versions`, tx);
  assert(r.status === 403, 'user with no role -> 403');

  ws.ws.close();
  console.log('WO-14 VERSION REAL-CHAIN SMOKE PASSED');
})().catch(e => { console.error('ERROR', e); process.exit(1); });
