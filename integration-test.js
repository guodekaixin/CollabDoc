// WO-4 集成测试：两个 WebSocket 客户端连同一 docId，验证广播链路
const assert = require('node:assert/strict');

const URL_A = 'ws://127.0.0.1:18080/ws/doc/itest?siteId=client-A&lastLamport=0';
const URL_B = 'ws://127.0.0.1:18080/ws/doc/itest?siteId=client-B&lastLamport=0';

function collect(url, label) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const msgs = [];
    ws.onopen = () => console.log(label, 'connected');
    ws.onmessage = (e) => {
      msgs.push(e.data);
      console.log(label, 'recv:', e.data);
    };
    ws.onerror = (e) => reject(new Error(label + ' ws error'));
    setTimeout(() => resolve({ ws, msgs }), 3000); // 3 秒内收集
  });
}

(async () => {
  const [a, b] = await Promise.all([collect(URL_A, 'A'), collect(URL_B, 'B')]);

  // 两边都应收到 WELCOME
  assert.ok(a.msgs.some(m => m.includes('"type":"WELCOME"')), 'A should get WELCOME');
  assert.ok(b.msgs.some(m => m.includes('"type":"WELCOME"')), 'B should get WELCOME');

  // A 发一个 INSERT 操作
  const op = {
    type: 'INSERT',
    targetId: { lamport: 1, siteId: 'client-A' },
    refId: null,
    value: 'X'
  };
  console.log('A sending:', JSON.stringify(op));
  a.ws.send(JSON.stringify(op));

  // 等 B 收到
  await new Promise(r => setTimeout(r, 1500));

  const bGot = b.msgs.some(m => m.includes('"value":"X"') && m.includes('"type":"INSERT"'));
  assert.ok(bGot, 'B should receive A\'s INSERT via broadcast');
  assert.ok(!a.msgs.some(m => m.includes('"value":"X"')), 'A should NOT get its own echo');

  console.log('INTEGRATION TEST PASSED');
  a.ws.close(); b.ws.close();
  process.exit(0);
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
