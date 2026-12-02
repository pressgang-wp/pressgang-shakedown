import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadExtensions, validateExtension, extensionReferences } from '../../lib/extensions.mjs';

test('extensions must declare a name, API version 1 and known hooks only', () => {
  assert.throws(() => validateExtension(null, './x.mjs'), /default-export an object/);
  assert.throws(() => validateExtension({ apiVersion: 1 }, './x.mjs'), /lower-case name/);
  assert.throws(() => validateExtension({ name: 'design', apiVersion: 2 }, './x.mjs'), /API version 2; this Shakedown supports 1/);
  assert.throws(() => validateExtension({ name: 'design', apiVersion: 1, discover() {} }, './x.mjs'), /unknown key\(s\): discover/);
  assert.ok(validateExtension({ name: 'design', apiVersion: 1, injections() { return {}; } }, './x.mjs'));
  assert.throws(() => validateExtension({ name: 'design', apiVersion: 1, references: {} }, './x.mjs'), /must be a function/);
  assert.ok(validateExtension({ name: 'design', apiVersion: 1, references() { return {}; } }, './x.mjs'));
});

test('extensions load relative to the config directory', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shakedown-ext-'));
  try {
    writeFileSync(join(dir, 'design.mjs'), "export default { name: 'design', apiVersion: 1, async references({ sitePath }) { return { design: { directory: sitePath + '/patterns', routes: { '/': '/home/' } } }; } };");
    const loaded = await loadExtensions(['./design.mjs'], { configDir: dir });
    assert.deepEqual(loaded.map(l => l.name), ['design']);
    const { references, contributed } = await extensionReferences(loaded, { sitePath: '/srv/site' });
    assert.deepEqual(references, { design: { directory: '/srv/site/patterns', routes: { '/': '/home/' } } });
    assert.deepEqual(contributed, [{ extension: 'design', references: ['design'] }]);
    await assert.rejects(loadExtensions(['./missing.mjs'], { configDir: dir }), /could not be loaded/);
    await assert.rejects(loadExtensions('./design.mjs', { configDir: dir }), /must be an array/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('extension references must not collide or use relative directories', async () => {
  const make = (name, result) => ({ name, extension: { name, apiVersion: 1, references: () => result } });
  await assert.rejects(extensionReferences([make('a', { design: 'https://a.test' }), make('b', { design: 'https://b.test' })], {}), /both contribute a reference named "design"/);
  await assert.rejects(extensionReferences([make('a', { design: { directory: 'patterns' } })], {}), /absolute directory/);
  await assert.rejects(extensionReferences([make('a', [])], {}), /must return an object/);
});

test('extensions can add injection defaults, validated and merged additively', async () => {
  const { extensionInjections } = await import('../../lib/extensions.mjs');
  const { mergeInjections, describeInjections } = await import('../../lib/injections.mjs');
  const make = (name, injections) => ({ name, extension: { name, apiVersion: 1, injections: () => injections } });
  const contributed = await extensionInjections([make('team', { presets: ['consent'], blockRequests: ['/team-widget/'] }), { name: 'other', extension: { name: 'other', apiVersion: 1 } }], {});
  assert.deepEqual(contributed, [{ extension: 'team', injections: { presets: ['consent'], blockRequests: ['/team-widget/'] } }]);
  const policy = mergeInjections({ presets: ['analytics'], hideSelectors: ['#own'] }, contributed);
  assert.deepEqual(policy.presets, ['analytics', 'consent']);
  assert.deepEqual(policy.blockRequests, ['/team-widget/']);
  assert.ok(policy.hideSelectors.includes('#own') && policy.hideSelectors.includes('#onetrust-consent-sdk'));
  assert.deepEqual(policy.extensions, ['team']);
  assert.match(describeInjections(policy).at(-1), /defaults from extensions: team/);
  assert.equal(mergeInjections({}).extensions, undefined);
  await assert.rejects(extensionInjections([make('team', { presets: ['cookies'] })], {}), /Extension "team" injections\(\): injections.presets must name/);
  await assert.rejects(extensionInjections([make('team', null)], {}), /must return an injections object/);
});
