# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.0.0] - 2026-12-25

First release of the rebuilt client for the **Smobilpay S3P partner API
(v3.x)**. This is a major, breaking rewrite of the HMAC client (tag
`v1.0.0`, package name `s3p-signature`), see *Migration from the HMAC
client* below.

### Added

- **OAuth 2.0 `client_credentials` authentication.** The client mints a
  bearer token via `POST /oauth/token` (HTTP Basic `publicKey:secretKey`),
  caches it in memory until expiry (minus `tokenRefreshSkewMs`), and
  coalesces concurrent requests onto a single in-flight token mint.
  Inspect or force-refresh via `client.tokens`.
- **Full coverage of the `/v2/*` partner endpoints**, grouped by spec tag:
  `client.verify` (ping, account, verifytx, historystd),
  `client.masterdata` (merchant, service, product, voucher, topup, cashin,
  cashout), `client.initiate` (bill, subscription, quotestd),
  `client.confirm` (collectstd), and `client.accountValidation`
  (verify, validate).
- **JSON request bodies** for write operations (`/v2/quotestd`,
  `/v2/collectstd`).
- **`x-api-version` request header** (default `3.0.0`). Under this version
  the server rewrites a collection `SUCCESS` to `PENDING`; poll
  `/v2/verifytx` or await the `callbackUrl` webhook for the final status.
- **Typed error hierarchy** — `SmobilpayError` with `SmobilpayAuthException`
  (OAuth token issuance failures, carrying `httpStatus` + OAuth `error`)
  and `SmobilpayApiException` (any non-2xx `/v2/*` response, carrying
  `httpStatus`, `apiError`, `respCode`, `rawBody`).
- **Read-only smoke test** (`npm run smoke`) exercising every endpoint
  against a real partner environment without moving money unless a flow
  block explicitly opts in with `collect: true`.

### Changed

- **Minimum runtime is now Node.js 18+**, using the built-in `fetch`,
  `node:test`, and `AbortController`.
- **Zero runtime dependencies.**
- **`baseUrl` must use `https`** and must not contain user info, a query or
  a fragment. `http` is accepted only for `localhost`, `127.0.0.1` and
  `::1`. Violations throw a `TypeError`.
- **Redirects are never followed**, on API and token calls. A `3xx` surfaces
  as `SmobilpayApiException` or `SmobilpayAuthException`.
- **`requestTimeoutMs` covers the complete exchange** including the response
  body. A body that cannot be read throws `SmobilpayError` (or
  `SmobilpayAuthException` for the token) with the cause.
- **`collect` resolves only with a response that has a `ptn`.** When the
  response is lost, empty or unusable, it throws a `SmobilpayError` saying
  that the payment may have been executed and to check `/v2/verifytx` by
  `trid`. A `SmobilpayApiException` with status `408` or `5xx` says the
  same. `quote` throws on a response without a `quoteId`.
- **`verifyTransaction` and the `historyBy...` lookups resolve only to an
  array.** An empty array is a valid result; an empty or other response
  throws a `SmobilpayError`, so it cannot be read as "no such payment".
- **The secret key and the bearer stay out of logs.** `config.secretKey`
  and `tokens.cachedToken().accessToken` are readable by name, but
  `console.log`, `util.inspect`, `JSON.stringify` and object spreads leave
  them out, and error messages never quote them.
- **`verifyServiceNumber` never guesses.** It accepts `true` and `false`,
  also as strings, and throws a `SmobilpayError` for any other response.
- **Token responses are checked strictly.** `expires_in` must be a positive
  number or numeric string; anything else throws `SmobilpayAuthException`.

### Removed

- **HMAC-SHA1 request signing.** The authentication scheme of the old client
  is deliberately not implemented. Partners must be provisioned with OAuth
  `client_credentials`.

### Fixed

- **Reactive OAuth 401 refresh.** A `401` on a secured request now forces a
  single token refresh and retries the request once, instead of surfacing
  immediately as a `SmobilpayApiException`. Recovers from server-side token
  expiry, clock drift, and revocation that proactive (clock-based) refresh
  cannot detect. Bounded to one retry (MPAY-30042). Concurrent calls that
  are rejected with the same token share one refresh.

### Migration from the HMAC client

Partners that still authenticate with HMAC-SHA1 should **stay on tag
`v1.0.0`** (package name `s3p-signature`, installed with
`npm install github:maviance/smobilpay-nodejs#v1.0.0`) until they are
issued OAuth credentials. `3.x` is OAuth-only and is not wire-compatible
with the HMAC auth scheme.

[3.0.0]: https://github.com/maviance/smobilpay-nodejs/releases/tag/v3.0.0
