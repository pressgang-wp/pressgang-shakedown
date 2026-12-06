import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSummary, clearSummary, exitCodeFor, normaliseFailOn, summaryMarkdown, writeSummary } from '../../lib/summary.mjs';
import { trialSummary } from '../../lib/trial-reporter.mjs';
import { regressionSummary, reportSummary } from '../../lib/regression-report.mjs';

const checkedAll = { health: true, accessibility: true, visual: true };

test('failOn names known categories; absent means the command default', () => {
  assert.equal(normaliseFailOn(undefined), undefined);
  assert.deepEqual(normaliseFailOn(['health', 'health']), ['health']);
  assert.deepEqual(normaliseFailOn([]), []);
  assert.throws(() => normaliseFailOn(['visuals']), /failOn must be an array of categories from: health, accessibility, visual/);
  assert.throws(() => normaliseFailOn('health'), /failOn must be an array/);
});

test('a run fails only on the categories failOn names', () => {
  const counts = { health: 0, accessibility: 0, visual: 2 };
  const passes = buildSummary({ command: 'passes', complete: true, counts, checked: checkedAll, pages: 6, report: 'r.html' });
  assert.deepEqual([passes.failOn, passes.result, exitCodeFor(passes)], [['health', 'accessibility', 'visual'], 'fail', 1]);
  const regression = buildSummary({ command: 'regression', complete: true, counts, checked: checkedAll, pages: 6, report: 'r.html' });
  assert.deepEqual([regression.failOn, regression.result, exitCodeFor(regression)], [['health', 'accessibility'], 'pass', 0]);
  const relaxed = buildSummary({ command: 'passes', complete: true, counts, checked: checkedAll, pages: 6, failOn: ['health'], report: 'r.html' });
  assert.equal(exitCodeFor(relaxed), 0);
  assert.deepEqual(relaxed.categories.visual, { checked: true, pages: 2, failsRun: false });
});

test('an incomplete or missing summary is never a pass', () => {
  const incomplete = buildSummary({ command: 'passes', complete: false, incompleteReason: 'No checks ran.', counts: {}, checked: {}, pages: 0, failOn: [], report: 'r.html' });
  assert.deepEqual([incomplete.state, incomplete.result, exitCodeFor(incomplete)], ['incomplete', 'fail', 2]);
  assert.equal(exitCodeFor(null), 2);
  assert.match(summaryMarkdown(incomplete), /⚠ Incomplete[\s\S]*No checks ran\. An incomplete run is never a pass/);
});

test('the Markdown summary is plain language, marking what fails and what is only to review', () => {
  const summary = buildSummary({ command: 'regression', complete: true, counts: { health: 0, accessibility: 1, visual: 2 }, checked: { health: true, accessibility: true, visual: true }, pages: 6, report: '/x/index.html' });
  const text = summaryMarkdown(summary);
  assert.match(text, /^## Shakedown regression: ✗ Failed/);
  assert.match(text, /6 pages checked/);
  assert.match(text, /✓ no pages with errors/);
  assert.match(text, /✗ 1 page with serious accessibility issues/);
  assert.match(text, /⚠ 2 pages that look different \(to review; does not fail the run\)/);
  assert.match(text, /Full report: \/x\/index.html/);
  const unchecked = summaryMarkdown(buildSummary({ command: 'passes', complete: true, counts: {}, checked: { health: true }, pages: 1, report: 'r' }));
  assert.match(unchecked, /– visual: not checked/);
});

test('summaries are written to a fixed path and cleared before a run', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'shakedown-summary-'));
  try {
    writeSummary(workspace, buildSummary({ command: 'passes', complete: true, counts: {}, checked: checkedAll, pages: 1, report: 'r' }));
    assert.equal(JSON.parse(readFileSync(join(workspace, '.shakedown', 'summary.json'), 'utf8')).result, 'pass');
    assert.ok(existsSync(join(workspace, '.shakedown', 'summary.md')));
    clearSummary(workspace);
    assert.ok(!existsSync(join(workspace, '.shakedown', 'summary.json')) && !existsSync(join(workspace, '.shakedown', 'summary.md')));
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});

test('the passes count failing pages per category from final outcomes', () => {
  const entries = [
    { pass: '00', url: '/a', outcome: 'expected' },
    { pass: '01', url: '/a', outcome: 'unexpected' },
    { pass: '00', url: '/a', outcome: 'unexpected' },
    { pass: '02', url: '/b', outcome: 'flaky' },
    { pass: '02', url: '/c', outcome: 'unexpected' },
    { pass: '03', url: '/c', outcome: 'skipped' },
  ];
  const summary = trialSummary(entries, ['unexpected', 'expected'], 'failed', ['health'], 'report.html');
  assert.equal(summary.pages, 3);
  assert.deepEqual(summary.categories.health, { checked: true, pages: 2, failsRun: true });
  assert.deepEqual(summary.categories.accessibility, { checked: true, pages: 1, failsRun: false });
  assert.deepEqual(summary.categories.visual, { checked: false, pages: 0, failsRun: false });
  assert.equal(exitCodeFor(summary), 1);
  assert.equal(trialSummary(entries, [], 'interrupted', undefined, 'r').state, 'incomplete');
  assert.match(trialSummary([], [], 'passed', undefined, 'r').incompleteReason, /No checks ran/);
});

test('regression keeps its old exit codes by default and counts pages, not viewports', () => {
  const result = (path, extra = {}) => ({ path, classification: 'matched', health: [], differences: [], candidate: { accessibility: { findings: [] } }, ...extra });
  const blocking = { message: '[serious] x', blocking: true };
  const run = {
    state: 'complete',
    scope: { accessibility: true, screenshots: true },
    plan: { options: {} },
    results: [
      result('/', { visual: { changed: true } }),
      result('/', { visual: { changed: true } }),
      result('/about/', { health: [blocking.message], candidate: { accessibility: { findings: [blocking] } } }),
    ],
  };
  const summary = regressionSummary(run, reportSummary(run), 'index.html');
  assert.deepEqual([summary.pages, summary.categories.visual.pages, summary.categories.accessibility.pages, summary.categories.health.pages], [2, 1, 1, 0]);
  assert.equal(exitCodeFor(summary), 1);
  run.plan.options.failOn = ['health'];
  assert.equal(exitCodeFor(regressionSummary(run, reportSummary(run), 'index.html')), 0);
  run.results.push(result('/gone/', { classification: 'inconclusive' }));
  const inconclusive = regressionSummary(run, reportSummary(run), 'index.html');
  assert.deepEqual([inconclusive.state, exitCodeFor(inconclusive)], ['incomplete', 2]);
  assert.match(inconclusive.incompleteReason, /1 route\/viewport\(s\) could not be compared/);
});
