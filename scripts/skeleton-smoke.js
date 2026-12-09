#!/usr/bin/env node
/**
 * WO-8.5b skeleton smoke test.
 *
 * Verifies the access chain the rebuilt page relies on:
 *
 *   register a + b
 *   -> a logs in and opens doc "<a's username>" (the default private doc)
 *   -> the WebSocket handshake claims it and a's role becomes OWNER
 *   -> a grants b the EDITOR role
 *   -> b's role endpoint returns EDITOR
 *   -> both can open the document over WebSocket
 *
 * Requires a running CollabDoc instance.  With no MySQL available, start it
 * with the H2 test profile:
 *
 *   bash mvn17.sh spring-boot:run \
 *     -Dspring-boot.run.profiles=test \
 *     -Dspring-boot.run.useTestClasspath=true
 *
 * Then, in another terminal:
 *
 *   node scripts/skeleton-smoke.js
 *
 * Optional overrides:
 *
 *   BASE_URL=http://127.0.0.1:18080 node scripts/skeleton-smoke.js
 *
 * Only Node built-ins are used (global fetch + WebSocket, Node 22+); there is
 * nothing to install.  Each run creates fresh users and a fresh document id,
 * so repeated runs do not collide with previous data.
 */
'use strict';

const assert = require('node:assert/strict');

const baseUrl = (process.env.BASE_URL || process.argv[2] || 'http://127.0.0.1:8080')
  .replace(/\/+$/, '');
const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS || 8000);

// Unique names keep the run repeatable; the document id is a's username to
// exercise the "default private document" rule.
const runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const usernameA = process.env.SMOKE_USER_A || ('a-' + runId);
const usernameB = process.env.SMOKE_USER_B || ('b-' + runId);
const password = process.env.SMOKE_PASSWORD || ('pw-' + runId);
const docId = usernameA;

const wsBase = baseUrl.replace(/^http/i, 'ws');

function step(message) {
  console.log('  ✓ ' + message);
}

async function api(path, options) {
  const opts = options || {};
  const headers = { 'Accept': 'application/json' };
  if (opts.token) {
    headers['Authorization'] = 'Bearer ' + opts.token;
  }
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(baseUrl + path, {
    method: opts.method || 'GET',
    headers: headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await response.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch (error) {
      body = text;
    }
  }
  return { status: response.status, body: body };
}

async function register(username) {
  return api('/api/auth/register', {
    method: 'POST',
    body: { username: username, password: password }
  });
}

async function login(username) {
  const response = await api('/api/auth/login', {
    method: 'POST',
    body: { username: username, password: password }
  });
  assert.equal(response.status, 200,
    'login(' + username + ') should return 200, got ' + response.status +
    ' ' + JSON.stringify(response.body));
  assert.ok(response.body && typeof response.body.token === 'string' &&
    response.body.token.length > 0,
    'login(' + username + ') must return a non-empty token');
  return response.body.token;
}

async function role(token, doc) {
  const response = await api('/api/docs/' + encodeURIComponent(doc) + '/role', {
    token: token
  });
  assert.equal(response.status, 200,
    'GET role for "' + doc + '" should return 200, got ' + response.status +
    ' ' + JSON.stringify(response.body));
  return response.body;
}

async function grant(token, doc, username, roleName) {
  return api('/api/docs/' + encodeURIComponent(doc) + '/grant', {
    method: 'POST',
    token: token,
    body: { username: username, role: roleName }
  });
}

async function members(token, doc) {
  const response = await api('/api/docs/' + encodeURIComponent(doc) + '/members', {
    token: token
  });
  assert.equal(response.status, 200,
    'GET members for "' + doc + '" should return 200, got ' + response.status +
    ' ' + JSON.stringify(response.body));
  return response.body;
}

/**
 * Opens an authenticated WebSocket and resolves with the WELCOME frame.
 * Rejects on refusal, error, close or timeout.
 */
function openSocket(token, doc, label) {
  return new Promise(function (resolve, reject) {
    const params = new URLSearchParams({
      siteId: 'skeleton-smoke',
      lastLamport: '0',
      token: token
    });
    const url = wsBase + '/ws/doc/' + encodeURIComponent(doc) + '?' +
      params.toString();
    const socket = new WebSocket(url);
    let settled = false;
    const timer = setTimeout(function () {
      finish(new Error(label + ': timed out waiting for WELCOME'));
    }, timeoutMs);

    function finish(error, result) {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch (ignored) {
        // Already closed.
      }
      if (error) {
        reject(error);
      } else {
        resolve(result);
      }
    }

    socket.addEventListener('message', function (event) {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch (error) {
        return;
      }
      if (message && message.type === 'WELCOME') {
        finish(null, message);
      }
    });
    socket.addEventListener('error', function () {
      finish(new Error(label + ': WebSocket errored before WELCOME ' +
        '(handshake refused?)'));
    });
    socket.addEventListener('close', function (event) {
      finish(new Error(label + ': closed before WELCOME (code ' + event.code + ')'));
    });
  });
}

(async function main() {
  console.log('CollabDoc skeleton smoke test');
  console.log('  base URL : ' + baseUrl);
  console.log('  user a   : ' + usernameA);
  console.log('  user b   : ' + usernameB);
  console.log('  docId    : ' + docId);
  console.log('');

  // 1. Two fresh accounts.
  let response = await register(usernameA);
  assert.equal(response.status, 201,
    'register(a) should return 201, got ' + response.status + ' ' +
    JSON.stringify(response.body));
  step('registered user a');

  response = await register(usernameB);
  assert.equal(response.status, 201,
    'register(b) should return 201, got ' + response.status + ' ' +
    JSON.stringify(response.body));
  step('registered user b');

  // 2. Both log in.
  const tokenA = await login(usernameA);
  step('user a logged in (token acquired)');
  const tokenB = await login(usernameB);
  step('user b logged in (token acquired)');

  // 3. doc=a is unclaimed before anyone opens it.
  const before = await role(tokenA, docId);
  assert.equal(before.docId, docId);
  assert.equal(before.username, usernameA);
  assert.equal(before.role, null, 'doc should have no role before it is opened');
  assert.equal(before.claimed, false, 'doc should be unclaimed before it is opened');
  step('GET role before open: role=null, claimed=false');

  // 4. a opens the default private document over WebSocket; the handshake
  //    claims it for a.
  const welcomeA = await openSocket(tokenA, docId, 'user a handshake');
  assert.equal(welcomeA.docId, docId, 'WELCOME should name the opened document');
  step('user a WebSocket handshake accepted (WELCOME)');

  const afterClaim = await role(tokenA, docId);
  assert.equal(afterClaim.role, 'OWNER', 'the first opener should become OWNER');
  assert.equal(afterClaim.claimed, true, 'the document should now be claimed');
  step('GET role after open: a is OWNER, claimed=true');

  // 5. b is authenticated but not on the ACL yet.
  const beforeGrantB = await role(tokenB, docId);
  assert.equal(beforeGrantB.role, null,
    'b should have no role before being granted access');
  assert.equal(beforeGrantB.claimed, true,
    'the claimed flag must stay true for a document owned by somebody else');
  step('GET role as b before grant: role=null, claimed=true (no access)');

  // 6. a grants b EDITOR.
  response = await grant(tokenA, docId, usernameB, 'EDITOR');
  assert.equal(response.status, 200,
    'grant should return 200, got ' + response.status + ' ' +
    JSON.stringify(response.body));
  assert.equal(response.body.role, 'EDITOR');
  step('a granted b EDITOR');

  // 7. b now reads EDITOR from the role endpoint.
  const afterGrantB = await role(tokenB, docId);
  assert.equal(afterGrantB.role, 'EDITOR',
    'b should be EDITOR after the grant');
  step('GET role as b after grant: EDITOR');

  // 8. Member list reflects both users and b can actually open the socket.
  const memberList = await members(tokenA, docId);
  const byName = new Map((memberList.members || []).map(function (m) {
    return [m.username, m.role];
  }));
  assert.equal(byName.get(usernameA), 'OWNER', 'a should appear as OWNER');
  assert.equal(byName.get(usernameB), 'EDITOR', 'b should appear as EDITOR');
  step('member list: a=OWNER, b=EDITOR');

  const welcomeB = await openSocket(tokenB, docId, 'user b handshake');
  assert.equal(welcomeB.docId, docId);
  step('user b WebSocket handshake accepted (EDITOR can connect)');

  console.log('\nSKELETON SMOKE TEST PASSED');
  process.exit(0);
})().catch(function (error) {
  console.error('\nSKELETON SMOKE TEST FAILED: ' +
    (error && error.stack ? error.stack : error));
  process.exit(1);
});
