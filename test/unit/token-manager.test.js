'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const util = require('node:util');

const { createTokenManager } = require('../../src/auth/token-manager');
const { createConfig } = require('../../src/config');
const { SmobilpayAuthException } = require('../../src/errors');
const { createMockFetch } = require('./_helpers/mock-fetch');
const { startServer, breakOff, stall } = require('./_helpers/local-server');

function makeConfig(overrides = {}) {
  const fetchImpl = overrides.fetch || createMockFetch();
  const cfg = createConfig({
    baseUrl: 'https://api.example.invalid',
    publicKey: 'pk',
    secretKey: 'sk',
    tokenRefreshSkewMs: 0,
    ...overrides,
    fetch: fetchImpl,
  });
  return { cfg, fetchImpl };
}

test('accessToken mints and caches a token', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueJson(200, { access_token: 't1', expires_in: 3600, token_type: 'Bearer' });
  let nowMs = 1_000_000;
  const mgr = createTokenManager(cfg, { now: () => nowMs });

  assert.equal(await mgr.accessToken(), 't1');
  assert.equal(await mgr.accessToken(), 't1');
  assert.equal(fetchImpl.calls.length, 1, 'second call should reuse cached token');
});

test('mint posts Basic auth + client_credentials body to /oauth/token', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueJson(200, { access_token: 't', expires_in: 3600 });
  const mgr = createTokenManager(cfg, { now: () => 0 });
  await mgr.accessToken();
  const call = fetchImpl.lastCall();
  assert.equal(call.url, 'https://api.example.invalid/oauth/token');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.body, 'grant_type=client_credentials');
  assert.equal(call.init.headers['Content-Type'], 'application/x-www-form-urlencoded');
  // Basic base64("pk:sk") = "cGs6c2s="
  assert.equal(call.init.headers.Authorization, 'Basic cGs6c2s=');
});

test('accessToken refreshes when within the skew window', async () => {
  const { cfg, fetchImpl } = makeConfig({ tokenRefreshSkewMs: 60_000 });
  fetchImpl.queueJson(200, { access_token: 't1', expires_in: 100 });
  fetchImpl.queueJson(200, { access_token: 't2', expires_in: 3600 });

  let nowMs = 1_000_000;
  const mgr = createTokenManager(cfg, { now: () => nowMs });

  assert.equal(await mgr.accessToken(), 't1');
  // Move clock to within skew of expiry (token expires at +100s, skew 60s).
  nowMs += 45_000;
  assert.equal(await mgr.accessToken(), 't2');
  assert.equal(fetchImpl.calls.length, 2);
});

test('refresh() forces a fresh mint even when cache is valid', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueJson(200, { access_token: 't1', expires_in: 3600 });
  fetchImpl.queueJson(200, { access_token: 't2', expires_in: 3600 });
  const mgr = createTokenManager(cfg, { now: () => 0 });
  assert.equal(await mgr.accessToken(), 't1');
  assert.equal(await mgr.refresh(), 't2');
  assert.equal(fetchImpl.calls.length, 2);
});

test('concurrent accessToken calls coalesce onto a single mint', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueJson(200, { access_token: 't1', expires_in: 3600 });
  const mgr = createTokenManager(cfg, { now: () => 0 });
  const results = await Promise.all([mgr.accessToken(), mgr.accessToken(), mgr.accessToken()]);
  assert.deepEqual(results, ['t1', 't1', 't1']);
  assert.equal(fetchImpl.calls.length, 1);
});

test('refresh(rejected) returns a newer cached token without minting', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueJson(200, { access_token: 't1', expires_in: 3600 });
  fetchImpl.queueJson(200, { access_token: 't2', expires_in: 3600 });
  const mgr = createTokenManager(cfg, { now: () => 0 });
  await mgr.accessToken();
  assert.equal(await mgr.refresh('t1'), 't2');
  assert.equal(await mgr.refresh('t1'), 't2');
  assert.equal(fetchImpl.calls.length, 2);
});

test('refresh(rejected) drops the rejected token even when the mint fails', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueJson(200, { access_token: 't1', expires_in: 3600 });
  fetchImpl.queueJson(503, {});
  fetchImpl.queueJson(200, { access_token: 't2', expires_in: 3600 });
  const mgr = createTokenManager(cfg, { now: () => 0 });
  await mgr.accessToken();
  await assert.rejects(() => mgr.refresh('t1'), SmobilpayAuthException);
  assert.equal(await mgr.accessToken(), 't2');
});

test('accessToken and refresh share one mint in flight, success and failure', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueJson(200, { access_token: 't1', expires_in: 3600 });
  fetchImpl.queueJson(200, { access_token: 't2', expires_in: 3600 });
  fetchImpl.queueJson(503, {});
  const mgr = createTokenManager(cfg, { now: () => 0 });
  await mgr.accessToken();
  assert.deepEqual(await Promise.all([mgr.refresh('t1'), mgr.accessToken(), mgr.refresh('t1')]), ['t2', 't2', 't2']);
  assert.equal(fetchImpl.calls.length, 2);
  const results = await Promise.allSettled([mgr.refresh('t2'), mgr.accessToken(), mgr.refresh('t2')]);
  assert.deepEqual(results.map((r) => r.reason?.httpStatus), [503, 503, 503]);
  assert.equal(fetchImpl.calls.length, 3);
});

test('non-2xx response throws SmobilpayAuthException with oauth error', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueJson(401, { error: 'invalid_client', error_description: 'bad creds' });
  const mgr = createTokenManager(cfg, { now: () => 0 });
  await assert.rejects(() => mgr.accessToken(), (err) => {
    assert.ok(err instanceof SmobilpayAuthException);
    assert.equal(err.httpStatus, 401);
    assert.equal(err.oauthError, 'invalid_client');
    return true;
  });
});

test('non-JSON success body throws SmobilpayAuthException', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueText(200, 'not json');
  const mgr = createTokenManager(cfg, { now: () => 0 });
  await assert.rejects(() => mgr.accessToken(), /not valid JSON/);
});

test('an unusable token response never puts the token into the error', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueText(200, 'tok-123');
  fetchImpl.queueJson(200, { access_token: 'tok-123\n', expires_in: 3600 });
  const mgr = createTokenManager(cfg, { now: () => 0 });
  for (let i = 0; i < 2; i += 1) {
    await assert.rejects(() => mgr.accessToken(), (err) => {
      assert.ok(err instanceof SmobilpayAuthException);
      assert.doesNotMatch(util.inspect(err), /tok-123/);
      return true;
    });
  }
});

test('missing access_token field throws SmobilpayAuthException', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueJson(200, { expires_in: 3600 });
  const mgr = createTokenManager(cfg, { now: () => 0 });
  await assert.rejects(() => mgr.accessToken(), /access_token/);
});

test('missing expires_in field throws SmobilpayAuthException', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueJson(200, { access_token: 'x' });
  const mgr = createTokenManager(cfg, { now: () => 0 });
  await assert.rejects(() => mgr.accessToken(), /expires_in/);
});

test('JSON null token body throws SmobilpayAuthException', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueText(200, 'null');
  const mgr = createTokenManager(cfg, { now: () => 0 });
  await assert.rejects(() => mgr.accessToken(), SmobilpayAuthException);
});

test('expires_in as numeric string is accepted', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueJson(200, { access_token: 't', expires_in: '3600' });
  const mgr = createTokenManager(cfg, { now: () => 1000 });
  await mgr.accessToken();
  assert.equal(mgr.cachedToken().expiresAt.getTime(), 1000 + 3600 * 1000);
});

test('expires_in that is not a positive number throws SmobilpayAuthException', async () => {
  const { cfg, fetchImpl } = makeConfig();
  const mgr = createTokenManager(cfg, { now: () => 0 });
  for (const expiresIn of [0, -1, '0', '-5', '', ' ', 'soon', 'Infinity', null, true, [3600], {}]) {
    fetchImpl.queueJson(200, { access_token: 't', expires_in: expiresIn });
    await assert.rejects(() => mgr.accessToken(), (err) => {
      assert.ok(err instanceof SmobilpayAuthException);
      assert.match(err.message, /expires_in/);
      return true;
    });
  }
});

test('network error wraps as SmobilpayAuthException with httpStatus=0', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueError(new Error('ECONNREFUSED'));
  const mgr = createTokenManager(cfg, { now: () => 0 });
  await assert.rejects(() => mgr.accessToken(), (err) => {
    assert.ok(err instanceof SmobilpayAuthException);
    assert.equal(err.httpStatus, 0);
    assert.match(err.message, /Failed to call/);
    return true;
  });
});

test('token body that breaks off throws SmobilpayAuthException with the cause', async (t) => {
  const baseUrl = await startServer(t, (req, res) => breakOff(res));
  const { cfg } = makeConfig({ baseUrl, fetch: globalThis.fetch });
  await assert.rejects(() => createTokenManager(cfg).accessToken(), (err) => {
    assert.ok(err instanceof SmobilpayAuthException);
    assert.equal(err.httpStatus, 0);
    assert.match(err.message, /Failed to call/);
    assert.ok(err.cause instanceof Error);
    return true;
  });
});

test('request timeout covers reading the token body', { timeout: 5000 }, async (t) => {
  const baseUrl = await startServer(t, (req, res) => stall(res));
  const { cfg } = makeConfig({ baseUrl, fetch: globalThis.fetch, requestTimeoutMs: 200 });
  await assert.rejects(() => createTokenManager(cfg).accessToken(), (err) => {
    assert.ok(err instanceof SmobilpayAuthException);
    assert.match(err.message, /timed out after 200ms/);
    return true;
  });
});

test('token redirects are not followed and surface as SmobilpayAuthException', async (t) => {
  const paths = [];
  const baseUrl = await startServer(t, (req, res) => {
    paths.push(req.url);
    res.writeHead(307, { Location: '/elsewhere' });
    res.end();
  });
  const { cfg } = makeConfig({ baseUrl, fetch: globalThis.fetch });
  await assert.rejects(() => createTokenManager(cfg).accessToken(), (err) => {
    assert.ok(err instanceof SmobilpayAuthException);
    assert.equal(err.httpStatus, 307);
    return true;
  });
  assert.deepEqual(paths, ['/oauth/token']);
});

test('cachedToken returns null before first call, snapshot after', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueJson(200, { access_token: 't', expires_in: 3600 });
  const mgr = createTokenManager(cfg, { now: () => 1000 });
  assert.equal(mgr.cachedToken(), null);
  await mgr.accessToken();
  const snap = mgr.cachedToken();
  assert.equal(snap.accessToken, 't');
  assert.equal(snap.expiresAt.getTime(), 1000 + 3600 * 1000);
});

test('cachedToken keeps the bearer out of printed and serialised output', async () => {
  const { cfg, fetchImpl } = makeConfig();
  fetchImpl.queueJson(200, { access_token: 'tok-123', expires_in: 3600 });
  const mgr = createTokenManager(cfg);
  await mgr.accessToken();
  const snap = mgr.cachedToken();
  assert.equal(snap.accessToken, 'tok-123');
  for (const output of [util.inspect(snap), util.format('%o', snap), JSON.stringify(snap), String(snap)]) {
    assert.doesNotMatch(output, /tok-123/);
  }
});
