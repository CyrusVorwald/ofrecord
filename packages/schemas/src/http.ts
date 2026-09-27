/**
 * The request header in which the API passes the Content Security Policy nonce it minted for one
 * response to the web app's server renderer (docs/security.md). The API sets it, replacing any value
 * the client sent, and the renderer reads it to put the nonce on every inline script.
 */
export const NONCE_HEADER = "x-ofrecord-csp-nonce";
