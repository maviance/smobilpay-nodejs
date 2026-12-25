'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const util = require('node:util');

const { createClient } = require('../../src/client');
const { SmobilpayError, SmobilpayApiException, SmobilpayAuthException } = require('../../src/errors');
const { createMockFetch } = require('./_helpers/mock-fetch');
const { startServer, breakOff } = require('./_helpers/local-server');

const COLLECTION = { quoteId: 'q', customerPhonenumber: 'p', customerEmailaddress: 'e@e', trid: 'TRID-1' };

function makeFakeFetch() {
  const fetchImpl = createMockFetch();
  fetchImpl.queueJson(200, { access_token: 'bearer-x', expires_in: 3600 });
  return fetchImpl;
}

test('createClient exposes all API surfaces', () => {
  const client = createClient({
    baseUrl: 'https://api.example.invalid',
    publicKey: 'pk',
    secretKey: 'sk',
    fetch: makeFakeFetch(),
  });
  assert.equal(typeof client.tokens.accessToken, 'function');
  assert.equal(typeof client.masterdata.merchants, 'function');
  assert.equal(typeof client.initiate.quote, 'function');
  assert.equal(typeof client.confirm.collect, 'function');
  assert.equal(typeof client.verify.ping, 'function');
  assert.equal(typeof client.accountValidation.validateAccount, 'function');
  assert.equal(client.config.apiVersion, '3.0.0');
});

test('returned client is frozen', () => {
  const client = createClient({
    baseUrl: 'https://api.example.invalid',
    publicKey: 'pk',
    secretKey: 'sk',
    fetch: makeFakeFetch(),
  });
  assert.ok(Object.isFrozen(client));
  assert.throws(() => { client.masterdata = null; });
});

test('printing the client shows neither secret key nor bearer', async () => {
  const client = createClient({
    baseUrl: 'https://api.example.invalid',
    publicKey: 'pk',
    secretKey: 'sk-secret',
    fetch: makeFakeFetch(),
  });
  await client.tokens.accessToken();
  assert.equal(client.config.secretKey, 'sk-secret');
  for (const output of [util.inspect(client, { depth: null }), util.format('%o', client), JSON.stringify(client)]) {
    assert.doesNotMatch(output, /sk-secret|bearer-x/);
  }
});

test('collect says that the payment may have been executed when the response is lost', async (t) => {
  const baseUrl = await startServer(t, (req, res) => {
    if (req.url === '/oauth/token') res.end('{"access_token":"bearer-x","expires_in":3600}');
    else breakOff(res);
  });
  const client = createClient({ baseUrl, publicKey: 'pk', secretKey: 'sk' });
  await assert.rejects(() => client.confirm.collect(COLLECTION), (err) => {
    assert.ok(err instanceof SmobilpayError);
    assert.match(err.message, /may have been executed.*\/v2\/verifytx by trid/);
    assert.ok(err.cause instanceof Error);
    return true;
  });
});

test('collect keeps the original error as cause when the response is lost', async () => {
  const fetchImpl = makeFakeFetch();
  const original = new Error('socket hang up');
  fetchImpl.queueError(original);
  const client = createClient({ baseUrl: 'https://api.example.invalid', publicKey: 'pk', secretKey: 'sk', fetch: fetchImpl });
  await assert.rejects(() => client.confirm.collect(COLLECTION), (err) => {
    assert.equal(err.cause, original);
    return true;
  });
});

test('collect says that the payment may have been executed when the response is not JSON', async () => {
  const fetchImpl = makeFakeFetch();
  fetchImpl.queueText(200, '<html>');
  const client = createClient({ baseUrl: 'https://api.example.invalid', publicKey: 'pk', secretKey: 'sk', fetch: fetchImpl });
  await assert.rejects(() => client.confirm.collect(COLLECTION), /may have been executed/);
});

test('collect says that the payment may have been executed on 408 and 5xx, not on other 4xx', async () => {
  const envelope = JSON.stringify({ respCode: 50000, devMsg: 'internal error', usrMsg: null, link: null });
  const cases = [
    { status: 504, body: '<html>gateway timeout</html>', respCode: null, unknown: true },
    { status: 500, body: envelope, respCode: 50000, unknown: true },
    { status: 408, body: '', respCode: null, unknown: true },
    { status: 400, body: envelope, respCode: 50000, unknown: false },
    { status: 498, body: '', respCode: null, unknown: false },
  ];
  for (const { status, body, respCode, unknown } of cases) {
    const fetchImpl = makeFakeFetch();
    fetchImpl.queueText(status, body);
    const client = createClient({ baseUrl: 'https://api.example.invalid', publicKey: 'pk', secretKey: 'sk', fetch: fetchImpl });
    await assert.rejects(() => client.confirm.collect(COLLECTION), (err) => {
      assert.ok(err instanceof SmobilpayApiException);
      assert.equal(err.httpStatus, status);
      assert.equal(err.respCode, respCode);
      assert.equal(err.rawBody, body);
      const hint = /may have been executed.*\/v2\/verifytx by trid/;
      assert.equal(hint.test(err.message), unknown, `message for ${status}`);
      assert.equal(hint.test(util.inspect(err)), unknown, `printed error for ${status}`);
      return true;
    });
  }
});

test('collect passes typed API and auth errors through', async () => {
  const fetchImpl = makeFakeFetch();
  fetchImpl.queueText(498, '');
  const options = { baseUrl: 'https://api.example.invalid', publicKey: 'pk', secretKey: 'sk', fetch: fetchImpl };
  await assert.rejects(() => createClient(options).confirm.collect(COLLECTION), (err) => {
    assert.ok(err instanceof SmobilpayApiException);
    assert.equal(err.httpStatus, 498);
    return true;
  });
  fetchImpl.queueJson(401, { error: 'invalid_client' });
  await assert.rejects(() => createClient(options).confirm.collect(COLLECTION), (err) => {
    assert.ok(err instanceof SmobilpayAuthException);
    assert.doesNotMatch(err.message, /may have been executed/);
    return true;
  });
});

test('verifytx and history lookups resolve only to an array, never to null', async () => {
  const fetchImpl = makeFakeFetch();
  const { verify } = createClient({ baseUrl: 'https://api.example.invalid', publicKey: 'pk', secretKey: 'sk', fetch: fetchImpl });
  const lookups = {
    verifyTransaction: () => verify.verifyTransaction(null, 'TRID-1'),
    historyByPtn: () => verify.historyByPtn('PTN-1'),
    historyByTrid: () => verify.historyByTrid('TRID-1'),
    historyByDateRange: () => verify.historyByDateRange('2026-05-20', '2026-05-27'),
  };
  for (const [name, lookup] of Object.entries(lookups)) {
    fetchImpl.queueText(200, '[]');
    assert.deepEqual(await lookup(), [], name);
    for (const body of ['', 'null', '{}', 'true', '"text"']) {
      fetchImpl.queueText(200, body);
      await assert.rejects(lookup, SmobilpayError, `${name} with body ${body}`);
    }
  }
});

test('a late 401 for the old token reuses the token another call already refreshed', { timeout: 5000 }, async (t) => {
  let mints = 0;
  let rejectSlowCall;
  const baseUrl = await startServer(t, (req, res) => {
    if (req.url === '/oauth/token') {
      mints += 1;
      res.end(JSON.stringify({ access_token: `t${mints}`, expires_in: 3600 }));
      return;
    }
    const reject = () => { res.statusCode = 401; res.end(); };
    if (req.headers.authorization !== 'Bearer t1') res.end('{"version":"3.0.0"}');
    else if (req.url === '/v2/account') rejectSlowCall = reject;
    else reject();
  });
  const client = createClient({ baseUrl, publicKey: 'pk', secretKey: 'sk' });
  await client.tokens.accessToken();

  const slow = client.verify.account();
  while (!rejectSlowCall) await new Promise((resolve) => setTimeout(resolve, 5));
  await client.verify.ping();
  assert.equal(mints, 2);

  rejectSlowCall();
  assert.deepEqual(await slow, { version: '3.0.0' });
  assert.equal(mints, 2);
});

test('end-to-end: ping triggers token mint + authed GET', async () => {
  const fetchImpl = createMockFetch();
  fetchImpl.queueJson(200, { access_token: 'bearer-x', expires_in: 3600 });
  fetchImpl.queueJson(200, {
    time: '2026-05-27T10:00:00+00:00',
    version: '3.0.0',
    nonce: 'abc',
    key: 'pk',
  });

  const client = createClient({
    baseUrl: 'https://api.example.invalid',
    publicKey: 'pk',
    secretKey: 'sk',
    fetch: fetchImpl,
  });

  const pong = await client.verify.ping();
  assert.equal(pong.version, '3.0.0');
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(fetchImpl.calls[0].url, 'https://api.example.invalid/oauth/token');
  assert.equal(fetchImpl.calls[1].url, 'https://api.example.invalid/v2/ping');
  assert.equal(fetchImpl.calls[1].init.headers.Authorization, 'Bearer bearer-x');
});
