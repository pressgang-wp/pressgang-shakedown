/**
 * The observer reports controllers as the snake_case short name used in the
 * pressgang_render_{key} action; the oracle stores an FQCN. Normalise the
 * FQCN to the observer's shape for comparison.
 *
 * @param {string} fqcn
 * @returns {string}
 */
export function controllerHeaderName(fqcn) {
  const short = fqcn.split('\\').pop() ?? fqcn;
  return short.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

/**
 * Decode the observer's `X-Shakedown-Php-Sample` header for failure output.
 *
 * The observer rawurlencodes the first few issues (header values must be one
 * line) and then cuts the result at 900 bytes, which can split an escape. Drop
 * a trailing partial escape and mark the cut; keep the raw value if it still
 * doesn't decode, so the evidence is never lost.
 *
 * @param {string|undefined} sample
 * @returns {string}
 */
export function decodePhpSample(sample) {
  if (!sample) return '';
  const truncated = sample.length >= 900;
  // A cut can split an escape ("%C") or a multi-byte character ("%C3"): drop
  // up to a character's worth of trailing escapes until the rest decodes.
  let whole = sample.replace(/%[0-9A-Fa-f]?$/, '');
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const decoded = decodeURIComponent(whole);
      return truncated ? `${decoded} …(truncated)` : decoded;
    } catch {
      if (!truncated) break;
      whole = whole.replace(/%[0-9A-Fa-f]{2}$/, '');
    }
  }
  return sample;
}

/**
 * Signatures of PHP/Twig failure output in a rendered page body.
 *
 * Covers both plain-text (CLI/log style) and PHP's HTML display format
 * (`<b>Warning</b>:`). Trade-off: a page whose *content* legitimately contains
 * one of these strings will false-positive — accepted, because a marketing
 * page reading "Fatal error" deserves a human look anyway.
 */
export const ERROR_SIGNATURES = [
  'Fatal error',
  'Parse error',
  'Warning: ',
  'Notice: ',
  'Deprecated: ',
  '<b>Fatal error</b>',
  '<b>Warning</b>:',
  '<b>Notice</b>:',
  '<b>Deprecated</b>:',
  'Uncaught Error',
  'Twig\\Error',
  'Stack trace:',
];
