import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeURL, validateURLPolicy, validateResourcePolicy, pairedPlan, regressionOptions } from '../../lib/regression-plan.mjs';
import { addCoverage } from '../../lib/coverage.mjs';

test('additional URL restrictions apply to plans and exhaustive inventory without weakening WordPress guards', () => {
  const policy = { blockedPaths: ['/actions', '/secret-admin'], blockedQueryKeys: ['p', 'token'] };
  for (const path of ['/actions', '/actions/delete', '/%61ctions/delete', '/secret-admin/x', '/?p=actions/delete', '/?ToKeN=x', '/wp-admin/', '/?action=delete']) assert.equal(safeURL('https://local.test' + path, policy), false, path);
  assert.equal(safeURL('https://local.test/actions-news', policy), true);
  assert.doesNotThrow(() => validateResourcePolicy(['media']));
  assert.throws(() => validateResourcePolicy(['video']));
  assert.equal(safeURL('https://local.test/?search=cards', policy), true);
  for (const invalid of [null, { typo: [] }, { blockedPaths: ['/'] }, { blockedPaths: ['/x/'] }, { blockedQueryKeys: [''] }]) assert.throws(() => validateURLPolicy(invalid));
  const options = regressionOptions({ references: { production: 'https://prod.test' }, candidates: { local: 'https://local.test' } }, 'https://local.test');
  options.urlPolicy = policy;
  const routes = [{ url: '/public', expect: 200 }, { url: '/actions/delete', expect: 200 }];
  const plan = pairedPlan({ routes }, options, 'Adapter');
  assert.deepEqual(plan.routes.map(r => r.path), ['/public']);
  assert.equal(plan.excluded.length, 1);
  const coverage = addCoverage(plan, { routes: [{ url: '/?p=actions/delete' }, { url: '/other' }] }, 'exhaustive');
  assert.deepEqual(plan.routes.map(r => r.path), ['/public', '/other']);
  assert.equal(coverage.excluded.length, 1);
});
