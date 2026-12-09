// WO-12 anchor visibility smoke: create a real char via WS, anchor a comment to it,
// verify orphaned=false, then delete the char and verify orphaned flips to true.
const BASE = 'http://127.0.0.1:18080';
const WS = 'ws://127.0.0.1:18080';
const sleep = ms => new Promise(r => setTimeout(r, ms));
function assert(c, m) { if (!c) { console.error('FAIL:', m); process.exit(1); } console.log('ok -', m); }
async function post(p, b, t) { const h={'Content-Type':'application/json'}; if(t)h.Authorization='Bearer '+t; const r=await fetch(BASE+p,{method:'POST',headers:h,body:JSON.stringify(b)}); const x=await r.text(); let d; try{d=JSON.parse(x)}catch{d=x} return {status:r.status,data:d}; }
async function get(p, t) { const h={}; if(t)h.Authorization='Bearer '+t; const r=await fetch(BASE+p,{headers:h}); return {status:r.status,data:await r.json()}; }

function openWs(docId, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS}/ws/doc/${docId}?token=${encodeURIComponent(token)}`);
    const st = { ws, welcome: null, synced: [] };
    ws.onmessage = e => { const m = JSON.parse(e.data);
      if (m.type === 'WELCOME') { st.welcome = m; resolve(st); }
      else st.synced.push(m);
    };
    ws.onerror = reject;
  });
}

(async () => {
  const s = Date.now().toString().slice(-6);
  const user = 'anchor_' + s, doc = 'anchor_doc_' + s, site = 'site-' + s;
  await post('/api/auth/register', { username: user, password: '123456' });
  let r = await post('/api/auth/login', { username: user, password: '123456' });
  const token = r.data.token;

  const a = await openWs(doc, token);
  assert(!!a.welcome, 'WS WELCOME');
  await sleep(150);
  r = await get(`/api/docs/${doc}/role`, token);
  assert(r.data.role === 'OWNER', 'user is OWNER');

  // INSERT a char with a known targetId; refId null = insert at head.
  const charId = { lamport: 1, siteId: site };
  a.ws.send(JSON.stringify({ type: 'INSERT', targetId: charId, refId: null, value: 'X' }));
  await sleep(400);

  // Anchor comment to the real char
  r = await post(`/api/docs/${doc}/comments`,
      { content: 'anchored to X', anchorLamport: charId.lamport, anchorSiteId: charId.siteId }, token);
  assert(r.status === 201, 'create comment on real anchor 201');
  const cid = r.data.id;
  assert(r.data.orphaned === false, 'visible anchor -> orphaned=false');

  // DELETE the char via WS (targetId = that char)
  a.ws.send(JSON.stringify({ type: 'DELETE', targetId: charId, refId: null, value: '\u0000' }));
  await sleep(400);

  r = await get(`/api/docs/${doc}/comments`, token);
  const c = r.data.find(x => x.id === cid);
  assert(!!c, 'comment still listed after anchor deleted');
  assert(c.orphaned === true, 'tombstoned anchor -> orphaned=true');

  a.ws.close();
  console.log('WO-12 ANCHOR VISIBILITY SMOKE PASSED');
})().catch(e => { console.error('ERROR', e); process.exit(1); });
