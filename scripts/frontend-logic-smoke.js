#!/usr/bin/env node
/**
 * WO-8.5b frontend-logic smoke test.
 *
 * Exercises the exact access chain the rebuilt page uses, against a real
 * running server (no mocks):
 *
 *   u1 registers / logs in
 *   -> GET /api/docs/u1/role          (pre-check: unclaimed or already OWNER)
 *   -> WS /ws/doc/u1?token=...        (handshake claims the doc for u1)
 *   -> GET /api/docs/u1/role          (u1 is now OWNER, claimed=true)
 *
 *   u2 registers / logs in
 *   -> GET /api/docs/u1/role          (200, role=null, claimed=true: no access,
 *                                      token stays valid)
 *   -> WS /ws/doc/u1?token=...        (handshake refused: 403, no WELCOME)
 *
 * The role pre-check is the branch the browser uses to decide between
 * "connect", "no permission (keep token)" and "session expired (clear token)".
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
 *   node scripts/frontend-logic-smoke.js
 *
 * Optional overrides:
 *
 *   BASE_URL=http://127.0.0.1:18080 node scripts/frontend-logic-smoke.js
 *   SMOKE_USER_U1=alice SMOKE_USER_U2=bob node scripts/frontend-logic-smoke.js
 *
 * Only Node built-ins are used (global fetch + WebSocket, Node 22+); there is
 * nothing to install.  Default usernames are the literal u1/u2 required by the
 * work order; the document id is u1's username, so the run proves the
 * "default private document is the logged-in username" rule.  Registering an
 * existing account is tolerated (409), which keeps reruns repeatable.
 */
'use strict';

const assert = require('node:assert/strict');

const baseUrl = (process.env.BASE_URL || process.argv[2] || 'http://127.0.0.1:8080')
  .replace(/\/+$/, '');
const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS || 8000);

const username1 = process.env.SMOKE_USER_U1 || 'u1';
const username2 = process.env.SMOKE_USER_U2 || 'u2';
const password = process.env.SMOKE_PASSWORD || 'frontend-smoke-pw';
// The frontend defaults `doc` to the logged-in username when the URL has no
// ?doc= parameter.  Use u1's username as the document id.
const docId = process.env.SMOKE_DOC_ID || username1;

const wsBase = baseUrl.replace(/^http/i, 'ws');

function step(message) {
  console.log('  ✓ ' + message);
}

function note(message) {
  console.log('  · ' + message);
}

if (typeof fetch !== 'function' || typeof WebSocket !== 'function') {
  console.error('This script needs Node 22+ (global fetch and WebSocket).');
  process.exit(1);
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
  const response = await api('/api/auth/register', {
    method: 'POST',
    body: { username: username, password: password }
  });
  if (response.status === 201) {
    return 'created';
  }
  if (response.status === 409) {
    // Left over from an earlier run: login below proves the password matches.
    return 'already exists';
  }
  assert.equal(response.status, 201,
    'register(' + username + ') should return 201, got ' + response.status +
    ' ' + JSON.stringify(response.body));
  return 'created';
}

async function login(username) {
  const response = await api('/api/auth/login', {
    method: 'POST',
    body: { username: username, password: password }
  });
  if (response.status !== 200) {
    throw new Error('login(' + username + ') should return 200, got ' +
      response.status + ' ' + JSON.stringify(response.body) +
      (response.status === 401
        ? ' — the account may exist with a different SMOKE_PASSWORD'
        : ''));
  }
  assert.ok(response.body && typeof response.body.token === 'string' &&
    response.body.token.length > 0,
    'login(' + username + ') must return a non-empty token');
  assert.equal(response.body.username, username,
    'login response username should match');
  return response.body.token;
}

/**
 * GET /api/docs/{doc}/role.  Asserts 200 and returns the body.
 */
async function role(token, doc) {
  const response = await api('/api/docs/' + encodeURIComponent(doc) + '/role', {
    token: token
  });
  assert.equal(response.status, 200,
    'GET role for "' + doc + '" should return 200, got ' + response.status +
    ' ' + JSON.stringify(response.body));
  assert.ok(response.body && typeof response.body === 'object',
    'role response must be a JSON object');
  return response.body;
}

/**
 * Opens an authenticated WebSocket and resolves with the WELCOME frame.
 * Rejects on refusal, error, close or timeout.
 */
function openSocket(token, doc, siteId, label) {
  return new Promise(function (resolve, reject) {
    const params = new URLSearchParams({
      siteId: siteId,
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

    socket.addEventListener('open', function () {
      note(label + ': upgrade accepted');
    });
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
      finish(new Error(label + ': WebSocket errored before WELCOME (handshake refused?)'));
    });
    socket.addEventListener('close', function (event) {
      finish(new Error(label + ': closed before WELCOME (code ' + event.code + ')'));
    });
  });
}

/**
 * Resolves only when the handshake is refused.  If the socket opens or a
 * WELCOME frame arrives, the expectation failed.
 */
function expectRejected(token, doc, siteId, label) {
  return new Promise(function (resolve, reject) {
    const params = new URLSearchParams({
      siteId: siteId,
      lastLamport: '0',
      token: token
    });
    const url = wsBase + '/ws/doc/' + encodeURIComponent(doc) + '?' +
      params.toString();
    const socket = new WebSocket(url);
    let settled = false;
    const timer = setTimeout(function () {
      finish(new Error(label + ': expected a refused handshake, but neither error nor close arrived'));
    }, timeoutMs);

    function finish(error) {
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
        resolve();
      }
    }

    socket.addEventListener('open', function () {
      finish(new Error(label + ': handshake unexpectedly succeeded'));
    });
    socket.addEventListener('message', function (event) {
      if (String(event.data).includes('WELCOME')) {
        finish(new Error(label + ': received WELCOME from a user without access'));
      }
    });
    // A refused 403 upgrade surfaces as error and/or close, never as open.
    socket.addEventListener('error', function () {
      finish(null);
    });
    socket.addEventListener('close', function () {
      finish(null);
    });
  });
}

(async function main() {
  console.log('CollabDoc frontend-logic smoke test');
  console.log('  base URL : ' + baseUrl);
  console.log('  user u1  : ' + username1);
  console.log('  user u2  : ' + username2);
  console.log('  docId    : ' + docId + '  (default: u1 username)');
  console.log('');

  // 1. Register both accounts (a rerun gets 409 and just logs in).
  note('register(' + username1 + '): ' + await register(username1));
  note('register(' + username2 + '): ' + await register(username2));
  step('u1 and u2 accounts are available');

  // 2. Both log in; the browser stores these tokens and sends them to the
  //    role endpoint and the WebSocket handshake.
  const token1 = await login(username1);
  step('u1 logged in, token acquired');
  const token2 = await login(username2);
  step('u2 logged in, token acquired');

  // 3. u1 pre-checks doc=u1.  On a fresh database it is unclaimed
  //    (role=null, claimed=false) and the next handshake claims it; on a rerun
  //    u1 is already OWNER.  Both are valid states for the pre-check.
  const before = await role(token1, docId);
  assert.equal(before.docId, docId);
  assert.equal(before.username, username1);
  note('u1 pre-check: role=' + JSON.stringify(before.role) +
    ', claimed=' + before.claimed);
  assert.ok(before.role === null || before.role === 'OWNER',
    'u1 pre-check should be null (unclaimed) or OWNER, got ' +
    JSON.stringify(before.role));
  step('u1 pre-check returned a usable state');

  // 4. u1 opens doc=u1 over WebSocket: the handshake claims it if needed.
  const welcome1 = await openSocket(token1, docId, 'frontend-smoke-u1', 'u1 handshake');
  assert.equal(welcome1.docId, docId, 'WELCOME should name the opened document');
  step('u1 WebSocket handshake accepted (WELCOME)');

  const afterOwner = await role(token1, docId);
  assert.equal(afterOwner.role, 'OWNER', 'u1 should be OWNER after opening doc=u1');
  assert.equal(afterOwner.claimed, true, 'doc=u1 should be claimed after u1 opens it');
  step('u1 is OWNER of doc=u1, claimed=true');

  // 5. u2 logs in and pre-checks the same document.  This is the bug under
  //    test: an occupied doc must answer 200 with role=null, claimed=true —
  //    NOT 401/403, which the frontend would mistranslate as "login failed".
  const asU2 = await role(token2, docId);
  assert.equal(asU2.docId, docId);
  assert.equal(asU2.username, username2);
  assert.equal(asU2.role, null,
    'u2 must have no role on u1\'s document, got ' + JSON.stringify(asU2.role));
  assert.equal(asU2.claimed, true,
    'u1\'s document must report claimed=true to u2');
  step('u2 pre-check: role=null, claimed=true (authenticated, no permission)');

  // 6. The role endpoint kept u2's token valid (it is a 200, not 401), and the
  //    handshake itself refuses the connection (403) without a WELCOME.
  await expectRejected(token2, docId, 'frontend-smoke-u2', 'u2 handshake');
  step('u2 WebSocket handshake refused (no permission, token still valid)');

  // 7. A missing token is a separate, 401 path.
  const anonymous = await api('/api/docs/' + encodeURIComponent(docId) + '/role');
  assert.equal(anonymous.status, 401,
    'role without a token should return 401, got ' + anonymous.status);
  step('role without token returns 401 (login-expired branch)');

  console.log('\nFRONTEND LOGIC SMOKE TEST PASSED');
  process.exit(0);
})().catch(function (error) {
  console.error('\nFRONTEND LOGIC SMOKE TEST FAILED: ' +
    (error && error.stack ? error.stack : error));
  process.exit(1);
});
