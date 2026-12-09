// WO-21 real-chain smoke: optional restore checkpoint + delete version.
const BASE = process.env.COLLABDOC_BASE || 'http://127.0.0.1:18090';
function assert(c, m) { if (!c) { console.error('FAIL:', m); process.exit(1); } console.log('ok -', m); }
async function req(method, path, body, token) {
  const h = {};
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, data: text ? JSON.parse(text) : null };
}
(async () => {
  const s = Date.now().toString();
  const owner = 'w21o_' + s, editor = 'w21e_' + s, doc = 'w21d_' + s;
  for (const u of [owner, editor]) {
    assert((await req('POST', '/api/auth/register', { username: u, password: '123456' })).status === 201, 'registered ' + u);
  }
  const ot = (await req('POST', '/api/auth/login', { username: owner, password: '123456' })).data.token;
  const et = (await req('POST', '/api/auth/login', { username: editor, password: '123456' })).data.token;
  // Claim the doc by joining the REST role check path via version list (owner must exist in ACL)
  let r = await req('GET', `/api/docs/${doc}/versions`, undefined, ot);
  assert(r.status === 403, 'owner has not claimed the doc yet (403)');
  const ws = new WebSocket(BASE.replace(/^http/, 'ws') + `/ws/doc/${doc}?token=${encodeURIComponent(ot)}`);
  await new Promise((res, rej) => { ws.onmessage = e => { if (JSON.parse(e.data).type === 'WELCOME') res(); }; ws.onerror = rej; setTimeout(() => rej(new Error('ws timeout')), 5000); });
  assert((await req('POST', `/api/docs/${doc}/grant`, { username: editor, role: 'EDITOR' }, ot)).status === 200, 'granted EDITOR');

  await req('POST', `/api/docs/${doc}/versions`, { label: 'one' }, ot);
  await req('POST', `/api/docs/${doc}/versions`, { label: 'two' }, ot);
  r = await req('GET', `/api/docs/${doc}/versions`, undefined, ot);
  assert(r.data.length === 2, 'two versions created');

  r = await req('POST', `/api/docs/${doc}/versions/1/restore`, { checkpoint: false }, ot);
  assert(r.status === 200 && r.data.newVersionNo === 0, 'restore checkpoint=false -> newVersionNo=0');
  r = await req('GET', `/api/docs/${doc}/versions`, undefined, ot);
  assert(r.data.length === 2, 'checkpoint=false did NOT create a version');

  r = await req('POST', `/api/docs/${doc}/versions/1/restore`, {}, ot);
  assert(r.status === 200 && r.data.newVersionNo === 3, 'restore with default JSON -> checkpoint v3');
  r = await req('GET', `/api/docs/${doc}/versions`, undefined, ot);
  assert(r.data.length === 3, 'default checkpoint created one version');

  r = await req('DELETE', `/api/docs/${doc}/versions/3`, undefined, ot);
  assert(r.status === 204, 'owner deletes version 3 -> 204');
  r = await req('GET', `/api/docs/${doc}/versions`, undefined, ot);
  assert(r.data.length === 2 && !r.data.some(v => v.versionNo === 3), 'deleted version disappeared from list');

  r = await req('DELETE', `/api/docs/${doc}/versions/2`, undefined, et);
  assert(r.status === 403, 'EDITOR delete -> 403');
  r = await req('DELETE', `/api/docs/${doc}/versions/999`, undefined, ot);
  assert(r.status === 404, 'delete unknown version -> 404');
  ws.close();
  console.log('WO21 RESTORE/DELETE SMOKE PASSED');
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
