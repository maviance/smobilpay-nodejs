'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const { startServer } = require('./_helpers/local-server');

const SMOKE_TEST = path.join(__dirname, '../../samples/smoke-test.js');

/** Runs the sample with a voucher collection against `routes` (path to [status, body]) and resolves to its output. */
async function runVoucherCollect(t, routes) {
  const baseUrl = await startServer(t, (req, res) => {
    const [status, body] = {
      '/oauth/token': [200, { access_token: 't', expires_in: 3600 }],
      '/v2/voucher': [200, [{ payItemId: 'PI-1', amountLocalCur: 500 }]],
      '/v2/quotestd': [200, { quoteId: 'Q-1' }],
      ...routes,
    }[req.url.split('?')[0]] || [404, {}];
    res.statusCode = status;
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({
    baseUrl,
    publicKey: 'pk',
    secretKey: 'sk',
    voucher: { serviceId: 1, collect: true, customerPhonenumber: '237699999999', customerEmailaddress: 'e@example.com' },
  }));
  return new Promise((resolve) => {
    execFile(process.execPath, [SMOKE_TEST, configPath], (err, stdout) => resolve(stdout));
  });
}

test('smoke test never prints the value of a voucher pin', async (t) => {
  const output = await runVoucherCollect(t, {
    '/v2/collectstd': [200, { ptn: 'PTN-1', status: 'PENDING', pin: 'PIN-4711' }],
    '/v2/verifytx': [200, [{ ptn: 'PTN-1', status: 'SUCCESS', pin: 'PIN-4711' }]],
    '/v2/historystd': [200, [{ ptn: 'PTN-1', pin: 'PIN-4711' }, { ptn: 'PTN-0', pin: null }]],
  });
  assert.doesNotMatch(output, /PIN-4711/);
  assert.equal(output.match(/"pin": "REDACTED"/g).length, 3, 'collect, verifytx and history');
  assert.equal(output.match(/"pin": "empty"/g).length, 1);
  assert.match(output, /"ptn": "PTN-0"/);
});

test('smoke test tells the operator to check verifytx when a collect ends in 504', async (t) => {
  const output = await runVoucherCollect(t, { '/v2/collectstd': [504, '<html>gateway timeout</html>'] });
  assert.match(output, /FAIL .*voucher.*HTTP 504.*may have been executed.*\/v2\/verifytx by trid/);
});

test('smoke test does not print the source of a config file with a syntax error', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, '{"publicKey":"pk","secretKey":SECRET-4711}'); // the parser message of Node 20+ quotes this
  const { code, stderr } = await new Promise((resolve) => {
    execFile(process.execPath, [SMOKE_TEST, configPath], (err, out, stderr) => resolve({ code: err?.code, stderr }));
  });
  assert.equal(code, 2);
  assert.match(stderr, /could not parse .*config\.json/);
  assert.doesNotMatch(stderr, /SECRET/);
});
