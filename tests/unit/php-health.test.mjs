import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePhpSample } from '../../lib/php-health.mjs';
import { availabilityFindings } from '../../lib/health.mjs';

test('PHP issue samples are decoded for failure output', () => {
  const issue = 'Since twig/twig 3.29: Not passing "format" in wp-content/themes/t/views/a.twig:18';
  assert.equal(decodePhpSample(encodeURIComponent(issue)), issue);
  assert.equal(decodePhpSample(undefined), '');
});

test('a sample cut mid-escape by the observer still decodes, marked as truncated', () => {
  // The observer cuts the encoded sample at 900 bytes; shift the text so the cut
  // lands after, inside, and between the escapes of a two-byte character.
  for (const offset of [0, 1, 2, 3, 4, 5]) {
    const cut = encodeURIComponent('a'.repeat(offset) + 'é'.repeat(300)).slice(0, 900);
    assert.match(decodePhpSample(cut), /^a*é+ …\(truncated\)$/);
  }
});

test('an undecodable sample is kept raw rather than lost', () => {
  assert.equal(decodePhpSample('%E9%'), '%E9%');
});

test('availability findings show the decoded sample', () => {
  const findings = availabilityFindings(
    { url: 'http://127.0.0.1/', expect: 200 },
    { status: 200, headers: { 'x-shakedown-php-issues': '1', 'x-shakedown-php-sample': encodeURIComponent('Deprecated thing in a.php:1') } },
    '<title>x</title>',
  );
  assert.deepEqual(findings, ['PHP issues: 1 Deprecated thing in a.php:1']);
});
