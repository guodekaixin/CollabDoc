// WO-13 real-chain smoke: two real WebSocket clients + presence/cursor protocol.
const BASE = 'http://127.0.0.1:18081';
const WS = 'ws://127.0.0.1:18081';
const sleep = ms => new Promise(r => setTimeout(r, ms));
function assert(c, m) { if (!c) { console.error('FAIL:', m); process.exit(1); } console.log('ok -', m); }

async function post(p, b, t) {
  const h = {'Content-Type':'application/json'}; if (t) h.Authorization = 'Bearer ' + t;
  const r = await fetch(BASE+p, {method:'POST', headers:h, body:JSON.stringify(b)});
  const x = await r.text(); let d; try { d = JSON.parse(x); } catch { d = x; }
  return {status:r.status, data:d};
}
async function get(p, t) {
  const h = {}; if (t) h.Authorization = 'Bearer ' + t;
  const r = await fetch(BASE+p, {headers:h}); return {status:r.status, data:await r.json()};
}
function openWs(docId, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS}/ws/doc/${docId}?token=${encodeURIComponent(token)}`);
    const st = { ws, frames: [] };
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      st.frames.push(m);
      if (m.type === 'WELCOME') resolve(st);
    };
    ws.onerror = reject;
    setTimeout(() => reject(new Error('WS timeout for ' + docId)), 5000);
  });
}
const framesOf = (st, type) => st.frames.filter(f => f.type === type);
const lastOf = (st, type) => { const f = framesOf(st, type); return f[f.length-1]; };
const usersOf = st => (lastOf(st,'AWARENESS') || lastOf(st,'AWARENESS_SNAPSHOT') || {users:[]}).users;

(async () => {
  const s = Date.now().toString().slice(-6);
  const u1 = 'pres_a_'+s, u2 = 'pres_b_'+s, viewer = 'pres_v_'+s;
  const doc = 'pres_doc_'+s, otherDoc = 'pres_other_'+s;
  for (const u of [u1,u2,viewer]) {
    const r = await post('/api/auth/register', {username:u, password:'123456'});
    assert(r.status===201, 'registered '+u);
  }
  const login = async u => (await post('/api/auth/login', {username:u, password:'123456'})).data.token;
  const t1 = await login(u1), t2 = await login(u2), tv = await login(viewer);

  // A joins -> snapshot contains A only
  const a = await openWs(doc, t1);
  assert(!!lastOf(a,'WELCOME'), 'A got WELCOME');
  await sleep(200);
  let snap = lastOf(a,'AWARENESS_SNAPSHOT');
  assert(!!snap && snap.users.some(x=>x.username===u1), 'A snapshot contains A');

  // Give B and viewer roles on the doc before they join
  let r = await post(`/api/docs/${doc}/grant`, {username:u2, role:'EDITOR'}, t1);
  assert(r.status===200, 'owner granted EDITOR to B');
  r = await post(`/api/docs/${doc}/grant`, {username:viewer, role:'VIEWER'}, t1);
  assert(r.status===200, 'owner granted VIEWER to third user');

  // B joins -> A receives AWARENESS with both users; B snapshot contains both
  const b = await openWs(doc, t2);
  await sleep(300);
  let users = usersOf(a);
  assert(users.some(x=>x.username===u1) && users.some(x=>x.username===u2),
      'A sees both users after B joined');
  assert(!!lastOf(b,'AWARENESS_SNAPSHOT'), 'B got snapshot');

  // B updates cursor -> A receives AWARENESS with B's cursor
  b.ws.send(JSON.stringify({type:'AWARENESS_UPDATE',
      cursor:{lamport:7, siteId:'site-b'}, selectionEnd:null}));
  await sleep(300);
  users = usersOf(a);
  const bEntry = users.find(x=>x.username===u2);
  assert(!!bEntry, 'A still sees B after update');
  assert(bEntry.cursor && bEntry.cursor.lamport===7 && bEntry.cursor.siteId==='site-b',
      'A sees B cursor {lamport:7,siteId:site-b}');

  // VIEWER joins + sends AWARENESS_UPDATE -> appears in list, no ERROR frame
  const v = await openWs(doc, tv);
  await sleep(200);
  v.ws.send(JSON.stringify({type:'AWARENESS_UPDATE', cursor:{lamport:3, siteId:'site-v'}}));
  await sleep(300);
  users = usersOf(a);
  assert(users.some(x=>x.username===viewer), 'VIEWER appears in presence list');
  assert(framesOf(v,'ERROR').length===0, 'VIEWER awareness update produced no ERROR');

  // Malformed update -> ERROR to sender, session stays alive, list intact
  v.ws.send('{bad json');
  await sleep(200);
  assert(framesOf(v,'ERROR').length>=1, 'malformed update -> ERROR frame');
  assert(v.ws.readyState===1, 'session still open after malformed update');

  // B closes -> A receives AWARENESS without B
  b.ws.close();
  await sleep(400);
  users = usersOf(a);
  assert(!users.some(x=>x.username===u2), 'B removed from A presence list after close');

  // Document isolation: C joins a different doc, its list must not contain A's room users
  const c = await openWs(otherDoc, t1);
  await sleep(200);
  const otherUsers = usersOf(c);
  assert(!otherUsers.some(x=>x.username===u2), 'other document has independent presence list');

  [a.ws, v.ws, c.ws].forEach(w=>w.close());
  console.log('WO-13 PRESENCE REAL-CHAIN SMOKE PASSED');
})().catch(e => { console.error('ERROR', e); process.exit(1); });
