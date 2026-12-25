'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const util = require('node:util');

const {
  createConfig,
  DEFAULT_API_VERSION,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_TOKEN_REFRESH_SKEW_MS,
} = require('../../src/config');

const VALID = Object.freeze({
  baseUrl: 'https://api.acceptance.example.invalid',
  publicKey: 'pk_test',
  secretKey: 'sk_test',
});

test('createConfig populates required fields and defaults', () => {
  const cfg = createConfig(VALID);
  assert.equal(cfg.baseUrl, VALID.baseUrl);
  assert.equal(cfg.publicKey, 'pk_test');
  assert.equal(cfg.secretKey, 'sk_test');
  assert.equal(cfg.apiVersion, DEFAULT_API_VERSION);
  assert.equal(cfg.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
  assert.equal(cfg.tokenRefreshSkewMs, DEFAULT_TOKEN_REFRESH_SKEW_MS);
});

test('createConfig strips trailing slash from baseUrl', () => {
  const cfg = createConfig({ ...VALID, baseUrl: 'https://api.example.invalid/' });
  assert.equal(cfg.baseUrl, 'https://api.example.invalid');
});

test('createConfig trims whitespace from strings', () => {
  const cfg = createConfig({ baseUrl: '  https://api.example.invalid ', publicKey: ' k ', secretKey: ' s ' });
  assert.equal(cfg.baseUrl, 'https://api.example.invalid');
  assert.equal(cfg.publicKey, 'k');
  assert.equal(cfg.secretKey, 's');
});

test('createConfig returns a frozen object', () => {
  const cfg = createConfig(VALID);
  assert.ok(Object.isFrozen(cfg));
  assert.throws(() => { cfg.publicKey = 'mutated'; });
});

test('secretKey is readable but stays out of printed and serialised output', () => {
  const cfg = createConfig(VALID);
  assert.equal(cfg.secretKey, 'sk_test');
  for (const output of [util.inspect(cfg), util.format('%o', cfg), JSON.stringify(cfg), String(cfg)]) {
    assert.doesNotMatch(output, /sk_test/);
  }
});

test('createConfig accepts custom api version', () => {
  const cfg = createConfig({ ...VALID, apiVersion: '3.2.0' });
  assert.equal(cfg.apiVersion, '3.2.0');
});

test('createConfig rejects missing required fields', () => {
  assert.throws(() => createConfig({ publicKey: 'k', secretKey: 's' }), /baseUrl/);
  assert.throws(() => createConfig({ baseUrl: 'https://x', secretKey: 's' }), /publicKey/);
  assert.throws(() => createConfig({ baseUrl: 'https://x', publicKey: 'k' }), /secretKey/);
});

test('createConfig rejects non-string credentials', () => {
  assert.throws(() => createConfig({ ...VALID, publicKey: 42 }), /publicKey/);
  assert.throws(() => createConfig({ ...VALID, secretKey: '' }), /secretKey/);
});

test('createConfig rejects malformed baseUrl', () => {
  assert.throws(() => createConfig({ ...VALID, baseUrl: 'not-a-url' }), /baseUrl/);
});

test('createConfig accepts http only for loopback hosts', () => {
  for (const baseUrl of ['http://localhost:8080', 'http://127.0.0.1:8080', 'http://[::1]:8080']) {
    assert.equal(createConfig({ ...VALID, baseUrl }).baseUrl, baseUrl);
  }
  for (const baseUrl of ['http://api.example.invalid', 'http://localhost.example.invalid', 'http://127.0.0.2', 'ftp://localhost']) {
    assert.throws(() => createConfig({ ...VALID, baseUrl }), { name: 'TypeError', message: /'baseUrl' must use https/ });
  }
});

test('createConfig rejects baseUrl without host or with user info, query or fragment', () => {
  for (const baseUrl of [
    'https:api.example.invalid',
    'https:///v2',
    'https://user:hunter2@api.example.invalid',
    'https://user@api.example.invalid',
    'https://api.example.invalid?a=1',
    'https://api.example.invalid/?',
    'https://api.example.invalid/#',
    'https://user:hunter2@:bad',
  ]) {
    assert.throws(() => createConfig({ ...VALID, baseUrl }), (err) => {
      assert.ok(err instanceof TypeError, baseUrl);
      assert.match(err.message, /baseUrl/);
      assert.doesNotMatch(err.message, /hunter2/);
      return true;
    });
  }
});

test('createConfig rejects non-positive timeout', () => {
  assert.throws(() => createConfig({ ...VALID, requestTimeoutMs: 0 }), /requestTimeoutMs/);
  assert.throws(() => createConfig({ ...VALID, requestTimeoutMs: -1 }), /requestTimeoutMs/);
  assert.throws(() => createConfig({ ...VALID, requestTimeoutMs: 1.5 }), /requestTimeoutMs/);
});

test('createConfig accepts zero token refresh skew', () => {
  const cfg = createConfig({ ...VALID, tokenRefreshSkewMs: 0 });
  assert.equal(cfg.tokenRefreshSkewMs, 0);
});

test('createConfig rejects negative skew', () => {
  assert.throws(() => createConfig({ ...VALID, tokenRefreshSkewMs: -10 }), /tokenRefreshSkewMs/);
});

test('createConfig rejects null options', () => {
  assert.throws(() => createConfig(null), /options object/);
});
