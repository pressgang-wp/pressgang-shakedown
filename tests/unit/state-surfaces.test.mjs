import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../bin/state-surfaces.php', import.meta.url));
const surfaces = group => JSON.parse(execFileSync('php', ['-r', `require ${JSON.stringify(script)}; echo json_encode(shakedown_state_surfaces(json_decode($argv[1], true)));`, JSON.stringify(group)], { encoding: 'utf8' }));
const rule = (param, value, operator = '==') => ({ param, operator, value });

test('every OR location group is a surface, not just the first', () => {
  // INSERT's "Media hero": front page, OR default-template pages, OR the grid template.
  assert.deepEqual(surfaces({ location: [
    [rule('page_type', 'front_page')],
    [rule('post_type', 'page'), rule('page_template', 'default'), rule('page_type', 'front_page', '!=')],
    [rule('page_template', 'grid-page')],
  ] }), [
    { param: 'page_type', value: 'front_page' },
    { param: 'post_type', value: 'page' },
    { param: 'page_template', value: 'grid-page' },
  ]);
});

test('within an AND group the most specific rule names the surface', () => {
  assert.deepEqual(surfaces({ location: [[rule('post_type', 'page'), rule('page_template', 'contact')]] }), [{ param: 'page_template', value: 'contact' }]);
  assert.deepEqual(surfaces({ location: [[rule('page_template', 'default')]] }), [{ param: 'post_type', value: 'page' }]);
  assert.deepEqual(surfaces({ location: [[rule('options_page', 'site-options')]] }), [{ param: 'options_page', value: 'site-options' }]);
});

test('duplicate surfaces collapse and unseedable or negative rules are ignored', () => {
  assert.deepEqual(surfaces({ location: [
    [rule('post_type', 'event')],
    [rule('post_type', 'event'), rule('taxonomy', 'category:news')],
    [rule('user_role', 'administrator')],
    [rule('post_type', 'page', '!=')],
  ] }), [{ param: 'post_type', value: 'event' }]);
  assert.deepEqual(surfaces({}), []);
});
