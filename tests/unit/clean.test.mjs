import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanRegressionRuns, formatBytes, listRegressionRuns, parseCleanFlags } from '../../lib/clean.mjs';

function workspace(runs) {
  const dir = mkdtempSync(join(tmpdir(), 'shakedown-clean-'));
  const root = join(dir, '.shakedown', 'regression');
  mkdirSync(root, { recursive: true });
  for (const [name, saved] of Object.entries(runs)) {
    mkdirSync(join(root, name));
    if (saved) writeFileSync(join(root, name, 'run.json'), JSON.stringify(saved));
    writeFileSync(join(root, name, 'shot.png'), 'x'.repeat(100));
  }
  return { dir, root };
}

test('clean keeps the newest runs by start time and removes the rest', () => {
  const { dir, root } = workspace({
    'run-aaaaaa': { started: '2026-12-01T10:00:00.000Z', state: 'complete' },
    'run-bbbbbb': { started: '2026-12-02T10:00:00.000Z', state: 'complete' },
    'run-cccccc': { started: '2026-11-30T10:00:00.000Z', state: 'incomplete' },
  });
  try {
    assert.deepEqual(listRegressionRuns(dir).map(r => r.name), ['run-bbbbbb', 'run-aaaaaa', 'run-cccccc']);
    const preview = cleanRegressionRuns(dir, { keep: 2, dryRun: true });
    assert.deepEqual(preview.removed.map(r => r.name), ['run-cccccc']);
    assert.ok(existsSync(join(root, 'run-cccccc')), 'a dry run removes nothing');
    const result = cleanRegressionRuns(dir);
    assert.deepEqual(result.removed.map(r => r.name), ['run-aaaaaa', 'run-cccccc']);
    assert.deepEqual(result.kept.map(r => r.name), ['run-bbbbbb']);
    assert.ok(result.bytes > 0);
    assert.ok(existsSync(join(root, 'run-bbbbbb')) && !existsSync(join(root, 'run-aaaaaa')) && !existsSync(join(root, 'run-cccccc')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('clean leaves runs in progress, other folders and symlinks alone', () => {
  const now = Date.now();
  const { dir, root } = workspace({
    'run-active': { started: new Date(now - 60_000).toISOString(), state: 'running' },
    'run-stale1': { started: '2026-01-01T10:00:00.000Z', state: 'running' },
    'baselines': null,
  });
  const outside = mkdtempSync(join(tmpdir(), 'shakedown-outside-'));
  symlinkSync(outside, join(root, 'run-linked'));
  // A run that crashed long ago: its files stopped changing.
  const old = new Date('2026-01-01T10:00:00Z');
  for (const path of ['run-stale1/run.json', 'run-stale1/shot.png', 'run-stale1']) utimesSync(join(root, path), old, old);
  try {
    const result = cleanRegressionRuns(dir, { keep: 0, now: now + 1000 });
    assert.deepEqual(result.removed.map(r => r.name), ['run-stale1']);
    assert.deepEqual(result.kept.map(r => r.name), ['run-active']);
    assert.ok(existsSync(join(root, 'baselines')) && existsSync(outside) && existsSync(join(root, 'run-linked')));
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); }
});

test('clean with no regression runs does nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shakedown-clean-'));
  try { assert.deepEqual(cleanRegressionRuns(dir), { removed: [], kept: [], bytes: 0 }); } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('clean flags are validated', () => {
  assert.deepEqual(parseCleanFlags([]), { keep: 1, dryRun: false });
  assert.deepEqual(parseCleanFlags(['--keep=0', '--dry-run']), { keep: 0, dryRun: true });
  assert.throws(() => parseCleanFlags(['--keep=-1']), /Unknown clean option/);
  assert.throws(() => parseCleanFlags(['--all']), /Usage: shakedown clean/);
  assert.throws(() => cleanRegressionRuns('/nowhere', { keep: 1.5 }), /whole number/);
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(285 * 1024 * 1024), '285 MB');
});
