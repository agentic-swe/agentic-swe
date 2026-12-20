'use strict';

/**
 * AE-043e: stable codes for errors reported by `agentic-swe setup` and `agentic-swe doctor`.
 * Every code used with setupError() or as a doctor check code needs a heading of the same
 * name in docs/troubleshooting.md (enforced by test/troubleshooting-docs.test.js).
 */

const TROUBLESHOOTING_DOC = 'docs/troubleshooting.md';
const SETUP_FALLBACK_CODE = 'SETUP_FAILED';
const SETUP_CODE_RE = /^SETUP_[A-Z][A-Z_]*$/;

function setupError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/** Code to report for any error setup surfaces; uncoded errors fall back to SETUP_FAILED. */
function setupErrorCode(error) {
  const code = error && error.code;
  return typeof code === 'string' && SETUP_CODE_RE.test(code) ? code : SETUP_FALLBACK_CODE;
}

function troubleshootingRef(code) {
  return `${TROUBLESHOOTING_DOC}#${String(code).toLowerCase()}`;
}

module.exports = {
  TROUBLESHOOTING_DOC,
  SETUP_FALLBACK_CODE,
  setupError,
  setupErrorCode,
  troubleshootingRef,
};
