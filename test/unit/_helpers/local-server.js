'use strict';

const http = require('node:http');

/**
 * Loopback HTTP server for tests that need the behavior of the real `fetch`
 * (redirects, timeouts, broken bodies). Closed when the test `t` ends.
 * Resolves to the base URL.
 */
async function startServer(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

/** Sends the headers and half a body, then drops the connection. */
function breakOff(res) {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100' });
  res.write('{"half":');
  setTimeout(() => res.destroy(), 20);
}

/** Sends the headers and half a body, then stalls. */
function stall(res) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.write('{"half":');
}

module.exports = { startServer, breakOff, stall };
