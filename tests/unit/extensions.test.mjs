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
