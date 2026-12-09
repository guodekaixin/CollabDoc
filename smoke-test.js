const assert = require('node:assert/strict');
const RgaDocument = require('./src/main/resources/static/crdt.js');

const A = new RgaDocument('site-A');
const B = new RgaDocument('site-B');
const ins = (doc, ch, ref) => {
  const t = doc.localInsert(ch, ref);
  return { type: 'INSERT', targetId: t, refId: ref, value: ch };
};
const build = (doc, text) => {
  const ops = []; let ref = null;
  for (const ch of text) { const op = ins(doc, ch, ref); ops.push(op); ref = op.targetId; }
  return ops;
};
const aOps = build(A, 'Hello');
const bOps = build(B, 'World');

[...bOps].reverse().forEach(op => A.applyRemote(op));
[...aOps].reverse().forEach(op => B.applyRemote(op));
assert.equal(A.content(), B.content());
console.log('after merge:', JSON.stringify(A.content()), 'pending=', A.pendingCount(), B.pendingCount());

const tailA = ins(A, '!', aOps[aOps.length - 1].targetId);
const tailB = ins(B, '?', bOps[bOps.length - 1].targetId);
A.applyRemote(tailB); B.applyRemote(tailA);
assert.equal(A.content(), B.content());

const delA = { type: 'DELETE', targetId: aOps[0].targetId, refId: null, value: '\0' };
const delB = { type: 'DELETE', targetId: bOps[1].targetId, refId: null, value: '\0' };
// 删除操作必须双向应用（真实系统里服务端会广播给所有人）
[A, B].forEach(doc => { doc.applyRemote(delA); doc.applyRemote(delB); });
assert.equal(A.content(), B.content());
assert.equal(A.pendingCount(), 0);
assert.equal(B.pendingCount(), 0);
console.log('after delete:', JSON.stringify(A.content()), 'visible=', A.visibleChars(), 'total=', A.totalChars());
console.log('SMOKE TEST PASSED');
