import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pairedPlan, regressionOptions } from '../../lib/regression-plan.mjs';

test('adapters can tailor report guidance without injecting HTML', async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { writeRegressionReport } = await import('../../lib/regression-report.mjs');
  const options = regressionOptions({ references: { production: 'https://prod.test' }, candidates: { local: 'https://local.test' } }, 'https://local.test');
  options.urlPolicy = { blockedPaths: ['/control'] };
  options.blockedResourceTypes = ['media'];
  const plan = pairedPlan({ routes: [{ url: '/', expect: 200 }] }, options, 'Adapter');
  plan.instructions = { configFile: 'tests/config.json', exhaustiveCommand: 'npm run compare -- --coverage=exhaustive', inventoryDescription: '<script>unsafe</script> adapter scope' };
  const dir = mkdtempSync(join(tmpdir(), 'shakedown-adapter-report-'));
  try {
    writeRegressionReport(dir, { started: '2026-01-01', state: 'incomplete', results: [], discovery: {}, plan,
      coverage: { mode: 'sampled', state: 'complete', eligible: [{ path: '/other' }], excluded: [], scope: 'Adapter inventory' } });
    const html = readFileSync(join(dir, 'index.html'), 'utf8');
    assert.match(html, /tests\/config.json/);
    assert.match(html, /npm run compare -- --coverage=exhaustive/);
    assert.match(html, /&lt;script&gt;unsafe&lt;\/script&gt;/);
    assert.ok(!html.includes('<script>unsafe</script>'));
    assert.match(html, /blockedResourceTypes/);
    assert.match(html, /\/control/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
