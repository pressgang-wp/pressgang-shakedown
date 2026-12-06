import { createHash } from 'node:crypto';
import { accessibilityStyles, renderAccessibilityEvidence } from './accessibility-report.mjs';
/**
 * Trial Report reporter: turns a run into a client-readable, self-contained
 * HTML page (route × pass matrix, summary, plain-English failures) plus a
 * machine-readable run.json — the QA handover artifact, distinct from
 * Playwright's developer report (traces and stack dumps stay dev-side).
 *
 * Written to <workspace>/.shakedown/{run.json, trial-report.html}.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { activeSuppressions, IGNORE_KEYS } from './suppress.mjs';
import { describeVisual, snapshotName } from './visual.mjs';
import { countInjections, describeInjections, injectionWarnings } from './injections.mjs';
import { buildSummary, writeSummary } from './summary.mjs';

const PASS_NAMES = { '00': 'Availability', '01': 'Integrity', '02': 'Accessibility', '03': 'Visual' };

export default class TrialReporter {
  constructor() {
    this.workspace = process.env.SHAKEDOWN_WORKSPACE ?? process.cwd();
    this.results = new Map(); // test.id → route identity + the TestCase
    this.unreported = new Map(); // test.id → TestCase for everything this report omits
    this.started = new Date();
  }

  onTestEnd(test, result) {
    // Pass 03 titles end with the viewport: `03 kind url @desktop`.
    const match = test.title.match(/^(\d\d) (\S+) (\S+)(?: @(\S+))?$/);
    if (!match) {
      // Journeys and other suites aren't detailed here, but they are TRACKED:
      // a report that prints "All checks passed" while an authored journey
      // failed is telling the reader something untrue, and an otherwise-empty
      // report should say what did run rather than imply nothing happened.
      this.unreported.set(test.id, test);
      return;
    }

    // Fires once per ATTEMPT, so retries collapse onto one entry by test.id.
    // Deliberately keeps the TestCase rather than this attempt's result: a
    // retried route ends on a PASS, so recording the latest attempt reports a
    // route that failed and was retried as if it had been green all along.
    // The verdict needs every attempt, so it is computed in onEnd().
    const previous = this.results.get(test.id);

    this.results.set(test.id, {
      pass: match[1],
      kind: match[2],
      url: match[3],
      ...(match[4] ? { viewport: match[4] } : {}),
      test,
      // What pass 03 actually rendered, when it differed from the baseline.
      // Kept from whichever attempt produced it; only USED for a route whose
      // final verdict is a failure (see collectScreenshots).
      actual: attachedActual(result) ?? previous?.actual ?? null,
    });
  }

  /**
   * Always writes, even with nothing to report. Bailing out on an empty run
   * used to leave the PREVIOUS run's report in place, and nothing about it
   * said so — a red run that died before testing, or a filter that matched no
   * route, would hand the reader last week's green report as if it were this
   * one. A report that says "nothing ran" is the honest artifact; a stale one
   * that looks current is worse than none.
   */
  onEnd(result = {}) {
    const dir = join(this.workspace, '.shakedown');
    mkdirSync(dir, { recursive: true });
    const entries = [...this.results.values()].map(({ test, ...route }) => ({
      ...route, ...verdict(test), accessibility: collectAccessibility(test, dir),
    }));
    const otherTests = [...this.unreported.values()];
    const blocked = [...this.results.values()].flatMap(({ test }) => injectionAnnotations(test));

    let target = {};
    let ignore = {};
    let discovery = {};
    let visual = null;
    let injectionPolicy = {};
    // From the current config, not the saved matrix: `shakedown test` reuses
    // a matrix derived before the config changed.
    const failOn = process.env.SHAKEDOWN_FAIL_ON ? JSON.parse(process.env.SHAKEDOWN_FAIL_ON) : undefined;
    try {
      const m = JSON.parse(readFileSync(join(this.workspace, '.shakedown', 'matrix.json'), 'utf8'));
      target = { name: m.target, baseUrl: m.baseUrl };
      ignore = m.ignore ?? {};
      discovery = { warnings: m.discoveryWarnings ?? [], excluded: m.discoveryExcluded ?? [] };
      visual = m.visual ?? null;
      injectionPolicy = m.injections ?? {};
    } catch {
      // matrix metadata is decoration; the report stands without it
    }

    const run = {
      generated: this.started.toISOString(),
      target,
      discovery,
      results: entries,
      unreported: {
        total: otherTests.length,
        failed: otherTests.filter((t) => t.outcome() === 'unexpected').length,
      },
      // Suppressions are disclosed, not merely applied: a green report produced
      // by declining to look is not the same artifact as a green report.
      suppressions: activeSuppressions(ignore),
      // The visual policy is disclosed for the same reason: a mask or a looser
      // threshold narrows what pass 03 can see.
      visual: visual ? describeVisual(visual) : [],
      // Tooling injections are always blocked; the project's injections policy
      // adds presets, URLs and hidden selectors (lib/injections.mjs).
      injections: { policy: describeInjections(injectionPolicy), warnings: injectionWarnings(injectionPolicy), blocked: countInjections(blocked), hidden: injectionPolicy.hideSelectors ?? [] },
    };
    const screenshots = this.collectScreenshots(entries, dir, visual?.viewports?.[0]?.name ?? 'desktop');

    writeFileSync(join(dir, 'run.json'), JSON.stringify(run, null, 2));
    writeFileSync(join(dir, 'trial-report.html'), render(run, screenshots));
    console.log(`\n⚓ Trial report: ${join(dir, 'trial-report.html')}`);
    const summary = trialSummary(entries, otherTests.map(t => t.outcome()), result.status, failOn, join(dir, 'trial-report.html'));
    writeSummary(this.workspace, summary);
    console.log(`⚓ Summary: ${summary.state === 'complete' ? summary.result : 'incomplete'} (failing on ${summary.failOn.join(', ') || 'nothing'}); ${join(dir, 'summary.md')}`);
  }

  /**
   * Copy one image per route into .shakedown/screenshots/, so the report and its
   * pictures travel together (artifacts, zips, client emails).
   *
   * A route that PASSED shows its committed baseline. A route that FAILED shows
   * what actually rendered — the baseline is by definition the expected image,
   * so putting it beside a ✗ showed the reader the one picture that certainly
   * wasn't what happened.
   *
   * @returns {Map<string, string>} route url → report-relative image path.
   */
  collectScreenshots(entries, reportDir, defaultViewport = 'desktop') {
    // The CURRENT platform's baselines. Playwright keys snapshots by
    // `{platform}` (process.platform), and a repo can hold several — taking
    // whichever directory readdir happened to list first meant a Linux CI run
    // illustrating itself with macOS baselines.
    const root = join(this.workspace, 'tests', '__screenshots__', process.platform);
    const shots = new Map();
    const outDir = join(reportDir, 'screenshots');

    // One picture per route: a failed visual comparison's actual image first,
    // otherwise the first viewport's baseline.
    const ordered = [...entries].sort((a, b) => Number(Boolean(b.outcome === 'unexpected' && b.actual)) - Number(Boolean(a.outcome === 'unexpected' && a.actual)));

    for (const entry of ordered) {
      if (shots.has(entry.url)) continue;

      const viewport = entry.viewport ?? defaultViewport;
      const name = snapshotName(entry, viewport);
      const failedActual = entry.outcome === 'unexpected' && entry.actual;
      const source = failedActual ? entry.actual : join(root, name);
      if (!failedActual && entry.viewport && entry.viewport !== defaultViewport) continue;

      if (existsSync(source)) {
        mkdirSync(outDir, { recursive: true });
        cpSync(source, join(outDir, name));
        shots.set(entry.url, `screenshots/${name}`);
      }
    }

    return shots;
  }
}

/**
 * The `-actual.png` image Playwright attaches when a screenshot comparison
 * fails, i.e. what the page really looked like.
 *
 * @param {import('@playwright/test/reporter').TestResult} result
 * @returns {string|null}
 */
function attachedActual(result) {
  const shot = (result?.attachments ?? []).find(
    (a) => a.contentType === 'image/png' && a.name.endsWith('-actual.png') && a.path
  );

  return shot?.path ?? null;
}

/**
 * The final verdict for one route × pass, once every attempt is in.
 *
 * `TestResult.status` is per-attempt and never reports flakiness — that lives
 * on `TestCase.outcome()`, which is only meaningful after the last retry. A
 * flaky route is called out rather than folded into the passes: on a shared
 * server a retry legitimately absorbs load transients, but it can equally hide
 * a race in the theme, and the client's report should not quietly decide which.
 *
 * @param {import('@playwright/test/reporter').TestCase} test
 * @returns {{outcome: string, attempts: number, error: string|null}}
 *     outcome is Playwright's: 'expected' | 'unexpected' | 'flaky' | 'skipped'.
 */
const PASS_CATEGORY = { '00': 'health', '01': 'health', '02': 'accessibility', '03': 'visual' };

/**
 * The run summary for the passes: pages failing per category, from each
 * route's final outcome (a flaky route passed on retry). Failed journeys count
 * as health. A run Playwright didn't finish, or that ran nothing, is incomplete.
 *
 * @param {{pass: string, url: string, outcome: string}[]} entries
 * @param {string[]} journeyOutcomes Outcomes of tests outside the passes.
 * @param {string|undefined} status Playwright's overall status.
 * @param {string[]|undefined} failOn
 * @param {string} report
 * @returns {object}
 */
export function trialSummary(entries, journeyOutcomes, status, failOn, report) {
  const ran = entries.filter(e => e.outcome !== 'skipped');
  const failing = category => new Set(ran.filter(e => PASS_CATEGORY[e.pass] === category && e.outcome === 'unexpected').map(e => e.url)).size;
  const journeysRan = journeyOutcomes.filter(o => o !== 'skipped');
  const checked = category => ran.some(e => PASS_CATEGORY[e.pass] === category) || (category === 'health' && journeysRan.length > 0);
  const finished = status === 'passed' || status === 'failed';
  const complete = finished && (ran.length > 0 || journeysRan.length > 0);
  return buildSummary({
    command: 'passes',
    complete,
    incompleteReason: !finished ? `Playwright stopped with status "${status ?? 'unknown'}".` : 'No checks ran.',
    counts: { health: failing('health') + journeysRan.filter(o => o === 'unexpected').length, accessibility: failing('accessibility'), visual: failing('visual') },
    checked: { health: checked('health'), accessibility: checked('accessibility'), visual: checked('visual') },
    pages: new Set(ran.map(e => e.url)).size,
    failOn,
    report,
  });
}

function verdict(test) {
  // The first failing attempt carries the useful message; for a flaky route the
  // LAST attempt passed and has no error at all, which is precisely the
  // evidence that was being dropped.
  const failed = test.results.find((r) => r.status === 'failed' || r.status === 'timedOut');

  return {
    outcome: test.outcome(),
    attempts: test.results.length,
    error: failed?.error ? String(failed.error.message ?? '').split('\n')[0].slice(0, 300) : null,
  };
}

/** Worst-first ordering of Playwright outcomes, for cells that merge viewports. */
function severity(result) {
  return { unexpected: 3, flaky: 2, expected: 1, skipped: 0 }[result.outcome] ?? 0;
}

/**
 * @param {{generated: string, target: object, results: array}} run
 * @param {Map<string, string>} screenshots route url → relative image path.
 * @returns {string} HTML (images referenced from the sibling screenshots/ dir).
 */
function render(run, screenshots = new Map()) {
  const passes = [...new Set(run.results.map((r) => r.pass))].sort();
  const routes = new Map();
  for (const r of run.results) {
    if (!routes.has(r.url)) routes.set(r.url, { kind: r.kind, url: r.url, cells: {} });
    // Pass 03 runs once per viewport; the cell shows the worst of them.
    const cells = routes.get(r.url).cells;
    if (!cells[r.pass] || severity(r) > severity(cells[r.pass])) cells[r.pass] = r;
  }

  const total = run.results.length;
  const failed = run.results.filter((r) => r.outcome === 'unexpected');
  const flaky = run.results.filter((r) => r.outcome === 'flaky');
  const skipped = run.results.filter((r) => r.outcome === 'skipped').length;
  // Flaky is its own column: "passed" here means passed first time, every time.
  const passedCount = total - failed.length - flaky.length - skipped;
  // Journeys aren't detailed here, but a failure among them still has to stop
  // this page claiming everything passed.
  const otherTotal = run.unreported?.total ?? 0;
  const otherFailed = run.unreported?.failed ?? 0;

  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const mark = (r) =>
    !r ? '<td class="na">–</td>'
    : r.outcome === 'expected' ? '<td class="ok">✓</td>'
    : r.outcome === 'flaky' ? `<td class="flaky" title="failed, then passed on retry (${r.attempts} attempts)">⚠</td>`
    : r.outcome === 'skipped' ? '<td class="na">–</td>'
    : '<td class="bad">✗</td>';

  const hasShots = screenshots.size > 0;
  const rows = [...routes.values()]
    .map((route) => {
      const path = new URL(route.url).pathname + (new URL(route.url).search || '');
      const shot = screenshots.get(route.url);
      const preview = !hasShots ? ''
        : shot ? `<td class="shot"><a href="${esc(shot)}"><img src="${esc(shot)}" alt="${esc(route.kind)}" loading="lazy"></a></td>`
        : '<td class="shot"></td>';
      return `<tr>${preview}<td class="kind">${esc(route.kind)}</td><td class="url">${esc(path)}</td>${passes.map((p) => mark(route.cells[p])).join('')}</tr>`;
    })
    .join('\n');

  const item = (f, note = '') =>
    `<li><strong>${esc(PASS_NAMES[f.pass] ?? f.pass)}</strong> — ${esc(f.kind)} <code>${esc(new URL(f.url).pathname + new URL(f.url).search)}</code>${f.viewport ? ` <span class="meta">@${esc(f.viewport)}</span>` : ''}${note}<br>${esc(f.error ?? '')}</li>`;

  const failures = failed.map((f) => item(f)).join('\n');
  const flakes = flaky
    .map((f) => item(f, ` <span class="meta">— passed on attempt ${f.attempts} of ${f.attempts}</span>`))
    .join('\n');

  return `<!doctype html>
<meta charset="utf-8">
<title>Trial Report — ${esc(run.target.name ?? 'shakedown')}</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 2rem auto; max-width: 60rem; padding: 0 1rem; color: #1b2a32; }
  h1 { font-size: 1.4rem; } .meta { color: #5b6b72; font-size: .9rem; }
  .strip { display: flex; gap: 2rem; margin: 1.2rem 0; }
  .stat b { display: block; font-size: 1.6rem; font-variant-numeric: tabular-nums; }
  .stat span { color: #5b6b72; font-size: .8rem; text-transform: uppercase; letter-spacing: .06em; }
  table { border-collapse: collapse; width: 100%; font-size: .85rem; }
  th, td { padding: .35rem .6rem; border-bottom: 1px solid #dde2dc; text-align: left; }
  th { font-size: .7rem; text-transform: uppercase; letter-spacing: .06em; color: #5b6b72; }
  td.ok { color: #2e7d4f; } td.bad { color: #b3453a; font-weight: 700; } td.na { color: #9aa7a0; }
  td.flaky { color: #a8730a; font-weight: 700; }
  td.kind { font-family: ui-monospace, monospace; font-size: .75rem; white-space: nowrap; }
  td.shot img { width: 96px; max-height: 64px; object-fit: cover; object-position: top; border: 1px solid #dde2dc; display: block; }
  td.url { font-family: ui-monospace, monospace; font-size: .75rem; word-break: break-all; }
  ul.failures li { margin-bottom: .7rem; } code { background: #eef1eb; padding: 0 .3em; }
${accessibilityStyles}
</style>
<h1>⚓ Trial Report — ${esc(run.target.name ?? 'shakedown')}</h1>
<p class="meta">${esc(run.target.baseUrl ?? '')} · generated ${esc(run.generated)}</p>
<div class="strip">
  <div class="stat"><b>${routes.size}</b><span>routes</span></div>
  <div class="stat"><b>${passedCount}</b><span>checks passed</span></div>
  <div class="stat"><b>${failed.length}</b><span>failed</span></div>
  ${flaky.length ? `<div class="stat"><b>${flaky.length}</b><span>flaky</span></div>` : ''}
  <div class="stat"><b>${skipped}</b><span>skipped</span></div>
</div>
${total === 0 ? '' : `<table>
  <tr>${hasShots ? '<th>Preview</th>' : ''}<th>Kind</th><th>Route</th>${passes.map((p) => `<th>${esc(PASS_NAMES[p] ?? p)}</th>`).join('')}</tr>
  ${rows}
</table>`}
${failed.length ? `<h2>Failures</h2><ul class="failures">${failures}</ul>` : ''}
${flaky.length ? `<h2>⚠ Passed only on retry</h2>
<p class="meta">These went green on a second attempt. On a shared server a retry
absorbs load transients, but the same signature can mean a race in the theme —
the first failure is shown so it can be judged rather than assumed.</p>
<ul class="failures">${flakes}</ul>` : ''}
${run.results.map(r => (r.accessibility ?? []).filter(a => a.findings?.length || a.captureError).map(a => `<h2>${esc(r.kind)} · ${esc(r.url)} · attempt ${a.attempt}</h2>${a.captureError && !a.findings?.length ? `<p>${esc(a.captureError)}</p>` : renderAccessibilityEvidence(a)}`).join('')).join('')}
${otherTotal > 0 ? `<p class="meta">${otherTotal} test${otherTotal === 1 ? '' : 's'} from another suite
(journeys) also ran and ${otherTotal === 1 ? 'is' : 'are'} not detailed here${otherFailed
  ? ` — <strong class="bad">${otherFailed} failed.</strong>`
  : '; all passed.'}</p>` : ''}
${total === 0 ? `<h2>No checks ran</h2>
<p>This run recorded no derived checks, so there is nothing to report.${otherTotal
  ? ` ${otherTotal} test${otherTotal === 1 ? '' : 's'} from another suite (journeys) did run — those are not covered by this report.`
  : ''}</p>
<p class="meta">Usually a filter that matched no route, an empty route matrix, or
a run that stopped before testing began. This page deliberately replaces any
earlier report rather than leaving one that looks current.</p>` : ''}
${total > 0 && !failed.length && !flaky.length && !otherFailed ? '<p><strong>All checks passed.</strong></p>' : ''}
${run.discovery?.excluded?.length || run.discovery?.warnings?.length ? `<h2>Discovery exclusions and warnings</h2><pre>${esc(JSON.stringify(run.discovery, null, 2))}</pre>` : ''}
${(run.suppressions ?? []).length ? `<h2>Suppressed by configuration</h2>
<p class="meta">These findings were declared out of scope in
<code>shakedown.config.json</code> and were not checked. Listed so a clean run
can be read for what it is.</p>
<table>
  <tr><th>Category</th><th>Not checked</th></tr>
  ${run.suppressions.map((s) => `<tr><td class="kind">${esc(s.key)}</td><td class="url">${s.patterns.map((p) => `<code>${esc(p)}</code>`).join(' ')}<br><span class="meta">${esc(IGNORE_KEYS[s.key] ?? '')}</span></td></tr>`).join('\n  ')}
</table>` : ''}
${(run.injections?.hidden ?? []).length ? `<h2>Hidden and not tested</h2>
<p class="meta">Hidden on every page and excluded from accessibility checks, as the <code>injections</code> policy in <code>shakedown.config.json</code> asks (its <code>hideSelectors</code> and presets).</p>
<ul>${run.injections.hidden.map((selector) => `<li><code>${esc(selector)}</code></li>`).join('')}</ul>` : ''}
${(run.injections?.policy ?? []).length > 1 ? `<h2>Injection policy</h2>
<p class="meta">What this run blocks, from <code>injections</code> in <code>shakedown.config.json</code> and extension defaults.</p>
<ul>${run.injections.policy.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>` : ''}
${(run.injections?.warnings ?? []).map((warning) => `<p class="meta">⚠ ${esc(warning)}</p>`).join('\n')}
${Object.keys(run.injections?.blocked ?? {}).length ? `<h2>Injections blocked</h2>
<p class="meta">Development-tool scripts are always blocked: they are never the site's. Anything else here was blocked by the <code>injections</code> policy in <code>shakedown.config.json</code>. Blocked scripts don't appear in screenshots or findings.</p>
<ul>${Object.entries(run.injections.blocked).map(([name, count]) => `<li>${esc(name)}: ${count} request${count === 1 ? '' : 's'}</li>`).join('')}</ul>` : ''}
${(run.visual ?? []).length && run.results.some((r) => r.pass === '03') ? `<h2>Visual comparison policy</h2>
<p class="meta">How pass 03 compared screenshots. Masked areas are not compared; <code>&lt;time&gt;</code> and <code>&lt;iframe&gt;</code> are always masked.</p>
<ul>${run.visual.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>` : ''}
`;
}

// Keep each attempt's evidence; a passing retry must not erase a failed capture.
function collectAccessibility(test, dir) {
  return test.results.flatMap((result, index) => {
    const attachment = (result.attachments ?? []).find(a => a.name === 'accessibility-evidence');
    if (!attachment) return [];
    try {
      const evidence = JSON.parse(attachment.body ? attachment.body.toString() : readFileSync(attachment.path, 'utf8'));
      const image = result.attachments.find(a => a.name === 'accessibility-screenshot');
      delete evidence.screenshot;
      if (image) {
        const name = createHash('sha256').update(test.id).digest('hex').slice(0, 20) + '-' + index + '.png';
        mkdirSync(join(dir, 'accessibility'), { recursive: true });
        const destination = join(dir, 'accessibility', name);
        try {
          if (image.body) writeFileSync(destination, image.body);
          else cpSync(image.path, destination);
          evidence.screenshot = 'accessibility/' + name;
        } catch { evidence.captureError = 'Screenshot attachment could not be copied.'; }
      }
      return [{ ...evidence, attempt: index + 1 }];
    } catch { return [{ attempt: index + 1, captureError: 'Accessibility evidence attachment could not be read.' }]; }
  });
}

/** Blocked-injection annotations from every attempt, without duplicates. */
function injectionAnnotations(test) {
  const annotations = [...(test.annotations ?? []), ...test.results.flatMap((result) => result.annotations ?? [])];
  return [...new Set(annotations.filter((a) => a.type === 'blocked-injection').map((a) => a.description))];
}
