#!/usr/bin/env node
/**
 * shakedown — sea trials for PressGang themes.
 *
 * Run from inside a theme (or anywhere in a WordPress project):
 *
 *   shakedown            derive the matrix, then run every pass
 *   shakedown matrix     derive and print the route matrix only
 *   shakedown test [...] run passes (extra args pass through to Playwright)
 *   shakedown ui         Playwright UI mode
 *   shakedown clean      remove old regression runs (--keep=1, --dry-run)
 *
 * The invocation directory is the workspace: matrix, reports, and traces are
 * written there, and its tests/e2e/ (if present) runs as the journeys suite.
 */
import { parseRegressionFlags } from '../lib/regression-scope.mjs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { resolveTargetWithExtensions } from '../lib/target.mjs';
import { capstanDoctor, deriveMatrix, mergeRoutes } from '../lib/derive.mjs';
import { activeSuppressions } from '../lib/suppress.mjs';
import { describeVisual } from '../lib/visual.mjs';
import { describeInjections, injectionWarnings } from '../lib/injections.mjs';
import { runRegression } from '../lib/regression.mjs';
import { runInit } from '../lib/init.mjs';
import { cleanRegressionRuns, formatBytes, parseCleanFlags } from '../lib/clean.mjs';
import { clearSummary, exitCodeFor } from '../lib/summary.mjs';
import { bootSandbox, DEFAULT_FIXTURE_EPOCH, seedAcfStates, seedJourneySetups, seedThemeMuster } from '../lib/sandbox.mjs';

const pkgRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const workspace = process.cwd();

const argv = process.argv.slice(2);
const targetFlag = (argv.find((a) => a.startsWith('--target=')) || '').split('=')[1];
const args = argv.filter((a) => !a.startsWith('--target='));
const command = args[0] ?? 'all';

// Writing visual baselines is a sandbox-only act. Attached mode runs against
// live content, so a baseline captured there records whatever happened to be
// published that day — and because singles are sampled newest-first, the very
// routes it captures drift as the site is edited. Baselines only mean anything
// when the fixtures behind them are seeded and the epoch is pinned.
const updatingSnapshots = argv.some(
  (a) => a === '-u' || a === '--update-snapshots' || a.startsWith('--update-snapshots=')
);

/**
 * Locate Muster's autoloader for sandbox seeding: explicit config first,
 * then the theme's own composer vendor, then a sibling checkout of the
 * pressgang-muster repo (fleet-dev convenience).
 *
 * @param {ReturnType<import('../lib/target.mjs').resolveTarget>} target
 * @returns {string|null}
 */
function findMusterAutoload(target) {
  const candidates = [
    process.env.SHAKEDOWN_MUSTER_PATH && join(process.env.SHAKEDOWN_MUSTER_PATH, 'vendor/autoload.php'),
    process.env.SHAKEDOWN_MUSTER_PATH,
    target.sandbox?.musterPath && join(target.sandbox.musterPath, 'vendor/autoload.php'),
    target.sandbox?.musterPath,
    join(workspace, 'vendor/pressgang-wp/muster/vendor/autoload.php'),
    existsSync(join(workspace, 'vendor/pressgang-wp/muster')) ? join(workspace, 'vendor/autoload.php') : null,
    join(pkgRoot, '../pressgang-muster/vendor/autoload.php'),
  ].filter(Boolean);

  return candidates.find((p) => existsSync(p)) ?? null;
}

/**
 * Pre-flight: surface `wp capstan doctor` config health before testing.
 * A theme with FAILing checks isn't worth driving a browser at — abort with
 * the failing checks named. Silent no-op when Capstan isn't installed.
 */
function preflight(sitePath) {
  const health = capstanDoctor(sitePath);
  if (!health) return;

  console.log(`⚓ capstan doctor: ${health.checks.length} checks, ${health.failures} failures, ${health.warnings} warnings`);

  for (const check of health.checks.filter((c) => c.status !== 'OK')) {
    console.log(`  [${check.status}] ${check.check}: ${check.detail}`);
  }

  if (health.failures > 0) {
    throw new Error('capstan doctor reports configuration failures — fix the theme before running trials.');
  }
}

/** Derive and persist the matrix, printing a summary. */
function matrix(target) {
  const { matrix: m, source, ignored, supplemented } = deriveMatrix(target, workspace);
  const via = supplemented > 0 ? `${source} + ${supplemented} supplementary` : source;
  console.log(`⚓ ${m.routes.length} routes for ${target.baseUrl} (via ${via})`);
  for (const warning of m.discoveryWarnings ?? []) console.warn(`⚓ ${warning}`);

  // Suppression is never silent: what a run declines to check is stated up
  // front, here and in the trial report, so a shrinking suite can't pass for
  // a healthy one.
  if (ignored > 0) {
    console.log(`⚓ ${ignored} route(s) skipped by ignore.routes`);
  }

  for (const { key, patterns } of activeSuppressions(target.ignore)) {
    console.log(`⚓ suppressing ${patterns.length} ${key} pattern(s): ${patterns.join(', ')}`);
  }

  if (target.visual) {
    for (const line of describeVisual(target.visual)) console.log(`⚓ visual: ${line}`);
  }

  for (const line of describeInjections(target.injections)) console.log(`⚓ injections: ${line}`);
  for (const warning of injectionWarnings(target.injections)) console.warn(`⚓ ⚠ ${warning}`);
  if (target.injections?.hideSelectors.length) {
    console.log(`⚓ hiding and not testing: ${target.injections.hideSelectors.join(', ')}`);
  }

  return m;
}

/** Run Playwright with the packaged config against the workspace. */
function test(extraArgs = [], failOn) {
  // Resolve Playwright's CLI from this package's own dependency tree —
  // consumers installing via file:/github: symlinks have no `playwright`
  // binary on their PATH or in their local node_modules/.bin.
  const playwrightCli = createRequire(import.meta.url).resolve('@playwright/test/cli');

  clearSummary(workspace);
  const result = spawnSync(
    process.execPath,
    [playwrightCli, 'test', `--config=${join(pkgRoot, 'playwright.config.mjs')}`, ...extraArgs],
    {
      cwd: workspace,
      stdio: 'inherit',
      env: { ...process.env, SHAKEDOWN_WORKSPACE: workspace, ...(failOn ? { SHAKEDOWN_FAIL_ON: JSON.stringify(failOn) } : {}) },
    }
  );

  // The summary decides the exit code, so `failOn` applies. Without one (the
  // reporter never ran) Playwright's failure stands, and its success doesn't:
  // a run with no summary is incomplete.
  let summary = null;
  try { summary = JSON.parse(readFileSync(join(workspace, '.shakedown', 'summary.json'), 'utf8')); } catch { /* no summary */ }
  process.exitCode = summary ? exitCodeFor(summary) : (result.status || 2);
}

try {
  if (updatingSnapshots && command !== 'sandbox') {
    throw new Error(
      'Visual baselines can only be written in sandbox mode, where fixtures are seeded and dates pinned.\n' +
      '  Run: npx shakedown sandbox --update-snapshots'
    );
  }

  if (command === 'regression' && args.length === 2 && args[1] === '--help') {
    console.log(`Usage: shakedown regression [--against=production] [--candidate=local]
  --accessibility=on|off       Enable/disable the regression accessibility audit
  --level=errors|core|full       Override regression.defaultLevel (default: full)
  --coverage=sampled|exhaustive     Include all published public content and public terms, including empty terms
  --routes=/path/,/other/          Focus on exact discovered routes (comma-separated; encode literal commas)
  --viewports=desktop,tablet,mobile
                                Select viewport names; comma-separated, no spaces
  --target=<name>                Select a centrally registered project

errors: candidate application health; no production comparison or axe audit.
core:   application health + serious/critical axe findings + status, redirects,
        forms and empty-link differences. Changes require review.
full:   all checks, content/structure differences and paired screenshots.

Default viewports: desktop, tablet and mobile. Explicit configuration or flags override this.
Viewport presets set screen dimensions, not device or touch emulation.
Flags also accept a separate value, e.g. --level errors.
Skipped checks are disclosed in the report; a clean limited run is not a full pass.`);
    process.exit(0);
  }
  const flags = { target: targetFlag };
  if (command === 'regression') {
    Object.assign(flags, parseRegressionFlags(args.slice(1)));
  }
  if (command === 'clean') {
    // Only touches .shakedown/regression in this workspace: no config needed.
    const { keep, dryRun } = parseCleanFlags(args.slice(1));
    const { removed, kept, bytes } = cleanRegressionRuns(workspace, { keep, dryRun });
    for (const run of removed) console.log(`  ${dryRun ? 'would remove' : 'removed'} ${run.name} (${run.started ?? 'start unknown'}, ${formatBytes(run.bytes)})`);
    for (const run of kept) console.log(`  kept ${run.name} (${run.started ?? 'start unknown'}${run.running ? ', still running' : ''})`);
    console.log(removed.length
      ? `⚓ ${dryRun ? 'would free' : 'freed'} ${formatBytes(bytes)} from ${removed.length} regression run(s)`
      : '⚓ no regression runs to remove');
    process.exit(0);
  }
  const target = command === 'init' ? null
    : await resolveTargetWithExtensions(workspace, flags, { requireBaseUrl: command !== 'sandbox', regression: command === 'regression' });
  for (const { extension, injections } of target?.extensions?.injections ?? []) {
    console.log(`⚓ extension ${extension} contributed injections: ${JSON.stringify(injections)}`);
  }
  for (const { extension, references } of target?.extensions?.references ?? []) {
    console.log(`⚓ extension ${extension} contributed references: ${references.join(', ') || 'none'}`);
  }

  switch (command) {
    case 'init':
      await runInit(workspace, argv.slice(1));
      break;
    case 'regression': {
      const run = await runRegression(target, workspace);
      process.exitCode = run.exitCode;
      break;
    }
    case 'matrix':
      for (const r of matrix(target).routes) {
        console.log(`  [${r.expect}] ${r.kind.padEnd(28)} ${r.url}`);
      }
      break;
    case 'test':
      test(args.slice(1), target.failOn);
      break;
    case 'ui':
      test(['--ui'], target.failOn);
      break;
    case 'all':
      preflight(target.sitePath);
      matrix(target);
      test(args.slice(1), target.failOn);
      break;
    case 'sandbox': {
      // Throwaway WP: your code, symlinked read-only; its own SQLite DB and
      // uploads in a temp dir. The real database is never touched — this is
      // the only engine allowed to seed, because nothing persists.
      console.log('⚓ assembling sandbox (fresh SQLite, code symlinked read-only)…');
      const sandbox = await bootSandbox(target);
      console.log(`⚓ sandbox up at ${sandbox.baseUrl} (isolation verified)`);
      try {
        // ACF state fixtures — populated + minimal per field group. Seeding
        // is sandbox-only by design: the isolation witness has already
        // proven this database is throwaway.
        const seed = target.sandbox?.seed ?? 42;
        const epoch = target.sandbox?.epoch ?? DEFAULT_FIXTURE_EPOCH;

        // Convention-first baseline: run the theme's own Muster seeders so its
        // real menus, terms and pages are present. Falls through silently when
        // the theme ships none — the derived ACF states below still cover it.
        if (seedThemeMuster(sandbox, { seed, epoch })) {
          console.log('⚓ seeded theme baseline via `wp capstan seed`');
        }

        let states = [];
        const muster = findMusterAutoload(target);
        if (muster) {
          states = seedAcfStates(sandbox, muster, { seed, epoch });
          console.log(`⚓ seeded ${states.length} ACF state fixtures via Muster`);
        } else {
          console.log('⚓ Muster not found — skipping ACF state fixtures (set sandbox.musterPath)');
        }

        // Per-journey scenarios: tests/e2e/*.setup.php seed the fixtures their
        // paired *.spec.mjs feature tests assert on.
        const journeys = seedJourneySetups(sandbox, muster, workspace, { seed, epoch });
        if (journeys > 0) {
          console.log(`⚓ seeded ${journeys} journey scenario(s) from tests/e2e/*.setup.php`);
        }

        preflight(sandbox.root);
        matrix({ ...target, name: 'sandbox', sitePath: sandbox.root, baseUrl: sandbox.baseUrl });

        if (states.length > 0) {
          mergeRoutes(workspace, states);
        }

        // Give journeys (tests/e2e/) a base URL to navigate against.
        process.env.SHAKEDOWN_BASE_URL = sandbox.baseUrl;

        test(args.slice(1), target.failOn);
      } finally {
        sandbox.stop();
        console.log('⚓ sandbox destroyed');
      }
      break;
    }
    default:
      console.error(`Unknown command "${command}". Usage: shakedown [init|matrix|test|ui|sandbox|regression|clean] [--target=<name>]`);
      process.exitCode = 1;
  }
} catch (err) {
  console.error(`shakedown: ${err.message}`);
  process.exitCode = 1;
}
