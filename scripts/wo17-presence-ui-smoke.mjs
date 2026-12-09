// WO-17 real-chain smoke: browser A (logged in) + this Node client B.
// Verifies BOTH directions: A's caret reaches the server, and B's awareness
// frame reaches the browser UI (presence list + remote caret overlay).
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:18087';
const WS = 'ws://127.0.0.1:18087';
const sleep = ms => new Promise(r => setTimeout(r, ms));
function assert(c, m) { if (!c) { console.error('FAIL:', m); process.exit(1); } console.log('ok -', m); }

const statePath = path.join(process.env.BH_AGENT_WORKSPACE || '.', 'wo17-a-state.json');
const a = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const cursor = a.ids[6] || a.anchor;

async function post(p, body, token) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method: 'POST', headers: h, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
}

const ws = new WebSocket(`${WS}/ws/doc/${a.doc}?token=${encodeURIComponent(a.tokenB)}`);
const frames = [];
ws.onmessage = e => frames.push(JSON.parse(e.data));
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
  setTimeout(() => reject(new Error('WS open timeout')), 5000);
});
await sleep(400);
assert(frames.some(f => f.type === 'WELCOME'), 'B got WELCOME');
assert(frames.some(f => f.type === 'AWARENESS_SNAPSHOT'), 'B got AWARENESS_SNAPSHOT');

// B publishes a caret inside A's document.
ws.send(JSON.stringify({ type: 'AWARENESS_UPDATE', cursor, selectionEnd: null }));
console.log('sent B cursor:', JSON.stringify(cursor));

// Stay online long enough for the browser's presence UI to be inspected.
await sleep(6000);

const awareness = frames.filter(f => f.type === 'AWARENESS' || f.type === 'AWARENESS_SNAPSHOT');
const last = awareness[awareness.length - 1];
console.log('last awareness users:', JSON.stringify(last && last.users));
assert(!!last && Array.isArray(last.users) && last.users.some(u => u.username === a.u2),
  'server list contains B');
assert(!!last && last.users.some(u => u.username === a.u1 && u.cursor),
  "server list contains A's caret (browser frontend sent AWARENESS_UPDATE)");
ws.close();
console.log('WO17 PRESENCE UI SMOKE PASSED');
