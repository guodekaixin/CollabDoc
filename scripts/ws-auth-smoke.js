#!/usr/bin/env node
/**
 * WO-8c smoke test: real register -> login -> authenticated WebSocket
 * handshake, plus the two rejection cases (no token / invalid token).
 *
 * Requires a running CollabDoc instance.  With no MySQL available, start it
 * with the test profile (H2):
 *
 *   bash mvn17.sh spring-boot:run \
 *     -Dspring-boot.run.profiles=test \
 *     -Dspring-boot.run.useTestClasspath=true
 *
 * Then, in another terminal:
 *
 *   node scripts/ws-auth-smoke.js
 *
 * Optional overrides:
 *
 *   BASE_URL=http://127.0.0.1:18080 node scripts/ws-auth-smoke.js
 *   node scripts/ws-auth-smoke.js http://127.0.0.1:18080 my-doc-id
 *
 * Only Node built-ins are used (global fetch + WebSocket, Node 22+); there is
 * nothing to install.  Each run registers a fresh user and opens a fresh
 * document, so repeated runs do not hit the unique-username constraint or the
 * "first visitor owns the document" rule.
 */
'use strict';

const assert = require('node:assert/strict');

const baseUrl = (process.argv[2] || process.env.BASE_URL || 'http://127.0.0.1:8080')
  .replace(/\/+$/, '');
const docId = process.argv[3] || process.env.DOC_ID ||
  ('smoke-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8));
const username = process.env.SMOKE_USERNAME ||
  ('smoke_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8));
const password = process.env.SMOKE_PASSWORD ||
  ('pw-' + Math.random().toString(36).slice(2, 12));
const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS || 5000);

const wsBase = baseUrl.replace(/^http/i, 'ws');
const wsDocUrl = wsBase + '/ws/doc/' + encodeURIComponent(docId);

function step(message) {
  console.log('  - ' + message);
}

async function postJson(path, payload) {
  const response = await fetch(baseUrl + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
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
  return { status: response.status, body };
}

/**
 * Resolves with the WELCOME message once the handshake succeeds and the server
 * greets the client.  Rejects on error/close/timeout.
 */
function waitForWelcome(url, label) {
  return new Promise(function (resolve, reject) {
    const socket = new WebSocket(url);
    let settled = false;
    const timer = setTimeout(function () {
      finish(new Error(label + ': timed out after ' + timeoutMs + 'ms waiting for WELCOME'));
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
      step(label + ': upgrade accepted');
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
function expectRejected(url, label) {
  return new Promise(function (resolve, reject) {
    const socket = new WebSocket(url);
    let settled = false;
    const timer = setTimeout(function () {
      finish(new Error(label + ': expected a rejection, but neither error nor close arrived'));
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
        finish(new Error(label + ': received WELCOME'));
      }
    });
    // A refused 401 upgrade surfaces as error and/or close, never as open.
    socket.addEventListener('error', function () {
      finish(null);
    });
    socket.addEventListener('close', function () {
      finish(null);
    });
  });
}

(async function main() {
  console.log('CollabDoc auth smoke test');
  console.log('  base URL : ' + baseUrl);
  console.log('  docId    : ' + docId);
  console.log('  username : ' + username);

  // 1. Register.  409 means a previous run left the user behind, which is
  // fine: login below proves the account exists and the password matches.
  let response = await postJson('/api/auth/register', { username: username, password: password });
  if (response.status === 409) {
    step('register: username already exists, using it for login');
  } else {
    assert.equal(response.status, 201,
      'register should return 201, got ' + response.status + ' ' + JSON.stringify(response.body));
    step('register: 201 Created');
  }

  // 2. Login and capture the JWT.
  response = await postJson('/api/auth/login', { username: username, password: password });
  assert.equal(response.status, 200,
    'login should return 200, got ' + response.status + ' ' + JSON.stringify(response.body));
  assert.ok(response.body && typeof response.body.token === 'string' && response.body.token.length > 0,
    'login response must contain a non-empty token');
  assert.equal(response.body.username, username, 'login response username should match');
  assert.ok(Number(response.body.expiresIn) > 0, 'login response must contain expiresIn > 0');
  const token = response.body.token;
  step('login: 200 OK, token acquired (' + token.length + ' chars)');

  // 3. Authenticated handshake: must get WELCOME, not 401.
  const authParams = new URLSearchParams({
    siteId: 'smoke-test',
    lastLamport: '0',
    token: token
  });
  const welcome = await waitForWelcome(wsDocUrl + '?' + authParams.toString(), 'authenticated handshake');
  assert.equal(welcome.docId, docId, 'WELCOME should name the requested document');
  step('handshake: WELCOME received for doc "' + welcome.docId + '"');

  // 4. Missing token: the interceptor answers 401 before the upgrade.
  const noTokenParams = new URLSearchParams({ siteId: 'smoke-test', lastLamport: '0' });
  await expectRejected(wsDocUrl + '?' + noTokenParams.toString(), 'no-token handshake');
  step('handshake: connection without a token was rejected');

  // 5. Garbage token: same 401 path.
  const badTokenParams = new URLSearchParams({
    siteId: 'smoke-test',
    lastLamport: '0',
    token: 'not-a-jwt'
  });
  await expectRejected(wsDocUrl + '?' + badTokenParams.toString(), 'invalid-token handshake');
  step('handshake: connection with an invalid token was rejected');

  console.log('\nSMOKE TEST PASSED');
  process.exit(0);
})().catch(function (error) {
  console.error('\nSMOKE TEST FAILED: ' + (error && error.stack ? error.stack : error));
  process.exit(1);
});
