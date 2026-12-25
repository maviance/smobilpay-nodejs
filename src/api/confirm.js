'use strict';

const { SmobilpayError, SmobilpayApiException } = require('../errors');

/**
 * Execute payment collections against a previously-issued quote. Backed
 * by the partner spec `Confirm` tag.
 */

const MAX_TAG_LEN = 50;
const MAX_CALLBACK_URL_LEN = 255;
const OUTCOME_UNKNOWN = 'The payment may have been executed: check /v2/verifytx by trid before paying again.';

/**
 * @typedef {Object} CollectionRequest
 * @property {string} quoteId               UUID of the quote returned by `POST /v2/quotestd`.
 * @property {string} customerPhonenumber   Phone number that initiates the payment.
 * @property {string} customerEmailaddress  Email address that receives the receipt.
 * @property {string} [customerName]        Required only if the {@link Service}'s `isReqCustomerName` flag is set.
 * @property {string} [customerAddress]     Required only if the service's `isReqCustomerAddress` flag is set.
 * @property {string} [customerNumber]      Required only if the service's `isReqCustomerNumber` flag is set.
 * @property {string} [serviceNumber]       Required only if the service's `isReqServiceNumber` flag is set.
 * @property {string} [trid]                Caller's transaction reference. Returned on responses and webhooks.
 * @property {string} [tag]                 Free-form tag attached to the payment (max 50 chars).
 * @property {string} [callbackUrl]         Webhook URL invoked when the payment clears (max 255 chars).
 * @property {string} [cdata]               Custom data string echoed back on the response.
 */

/**
 * @param {import('../http/transport').HttpTransport} transport
 */
function createConfirmApi(transport) {
  return {
    /**
     * `POST /v2/collectstd` — execute a payment collection against a
     * valid (unexpired) quote.
     *
     * A `498` response indicates the quote has expired; re-quote before
     * retrying.
     *
     * Note: when the request header `x-api-version: 3.0.0` is set, the
     * server rewrites `SUCCESS` to `PENDING` on the response. Poll
     * `/v2/verifytx` or wait for the `callbackUrl` webhook to learn the
     * final status.
     *
     * Resolves only with a response that has a `ptn`. When the response is
     * lost or unusable ({@link SmobilpayError}), or has status 408 or 5xx
     * ({@link SmobilpayApiException}), the message says that the payment may
     * have been executed: look it up by `trid` with `/v2/verifytx`.
     *
     * @param {CollectionRequest} request
     */
    collect(request) {
      const body = validateCollectionRequest(request);
      return postCollection(transport, body);
    },
  };
}

async function postCollection(transport, body) {
  let response;
  try {
    response = await transport.post('/v2/collectstd', body);
  } catch (e) {
    // A gateway can answer 408 or 5xx after the payment was executed. Other API errors are definite rejections.
    if (e instanceof SmobilpayApiException && (e.httpStatus === 408 || e.httpStatus >= 500)) {
      e.message += `. ${OUTCOME_UNKNOWN}`;
      Error.captureStackTrace(e); // console.error prints the stack, which repeats the message
    }
    if (e.name !== 'SmobilpayError') throw e;
    throw new SmobilpayError(`collect: ${e.message}. ${OUTCOME_UNKNOWN}`, e.cause);
  }
  if (!response?.ptn) {
    throw new SmobilpayError(`collect: the response has no ptn. ${OUTCOME_UNKNOWN}`);
  }
  return response;
}

function validateCollectionRequest(request) {
  if (request == null || typeof request !== 'object') {
    throw new TypeError('collect: request object is required');
  }
  const required = ['quoteId', 'customerPhonenumber', 'customerEmailaddress'];
  for (const field of required) {
    if (typeof request[field] !== 'string' || request[field].length === 0) {
      throw new TypeError(`collect: '${field}' is required`);
    }
  }
  if (request.tag != null && request.tag.length > MAX_TAG_LEN) {
    throw new RangeError(`collect: 'tag' exceeds ${MAX_TAG_LEN}-character limit (length=${request.tag.length})`);
  }
  if (request.callbackUrl != null && request.callbackUrl.length > MAX_CALLBACK_URL_LEN) {
    throw new RangeError(
      `collect: 'callbackUrl' exceeds ${MAX_CALLBACK_URL_LEN}-character limit (length=${request.callbackUrl.length})`,
    );
  }
  const body = {};
  for (const [k, v] of Object.entries(request)) {
    if (v !== undefined && v !== null) body[k] = v;
  }
  return body;
}

module.exports = {
  createConfirmApi,
};
