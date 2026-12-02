/**
 * `shakedown clean`: remove old regression runs.
 *
 * Every regression run writes a new `.shakedown/regression/run-*` folder, with
 * screenshots for each route and viewport, and nothing removes them. Everything
 * else Shakedown writes (the Trial Report, matrix, Playwright's test-results and
 * playwright-report) is replaced on each run, and visual baselines are the
 * project's own, so clean leaves those alone.
 *
 * Only folders Shakedown itself names (`run-` plus six characters) directly
 * under `.shakedown/regression` are candidates, never symlinks. The newest
 * `keep` runs stay. A run still writing its report (state "running", touched in
 * the last hour) is kept as well, so clean can't remove a run in progress.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const RUN_NAME = /^run-[A-Za-z0-9]{6}$/;
const IN_PROGRESS_MS = 60 * 60 * 1000;

/**
 * Regression runs in a workspace, newest first.
 *
 * @param {string} workspace
 * @param {{now?: number}} [options]
 * @returns {{name: string, dir: string, started: string|undefined, state: string|undefined, running: boolean, bytes: number}[]}
 */
export function listRegressionRuns(workspace, { now = Date.now() } = {}) {
  const root = join(workspace, '.shakedown', 'regression');
  if (!existsSync(root)) return [];
  const runs = [];
  for (const name of readdirSync(root)) {
    const dir = join(root, name);
    if (!RUN_NAME.test(name) || !lstatSync(dir).isDirectory()) continue;
    let saved = {};
    try { saved = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')); } catch { /* an unreadable run sorts by its folder's age */ }
    const modified = statSync(dir).mtimeMs;
    const started = typeof saved.started === 'string' && !Number.isNaN(Date.parse(saved.started)) ? saved.started : undefined;
    runs.push({
      name,
      dir,
      started,
      state: saved.state,
      running: saved.state === 'running' && now - Math.max(modified, lastWrite(dir)) < IN_PROGRESS_MS,
      bytes: size(dir),
      order: started ? Date.parse(started) : modified,
    });
  }
  return runs.sort((a, b) => b.order - a.order).map(({ order, ...run }) => run);
}

/**
 * Remove all but the newest `keep` regression runs.
 *
 * @param {string} workspace
 * @param {{keep?: number, dryRun?: boolean, now?: number}} [options]
 * @returns {{removed: ReturnType<typeof listRegressionRuns>, kept: ReturnType<typeof listRegressionRuns>, bytes: number}}
 */
export function cleanRegressionRuns(workspace, { keep = 1, dryRun = false, now } = {}) {
  if (!Number.isInteger(keep) || keep < 0) throw new Error('--keep must be a whole number, 0 or more');
  const runs = listRegressionRuns(workspace, { now });
  const removed = runs.filter((run, index) => index >= keep && !run.running);
  const kept = runs.filter(run => !removed.includes(run));
  if (!dryRun) for (const run of removed) rmSync(run.dir, { recursive: true, force: true });
  return { removed, kept, bytes: removed.reduce((total, run) => total + run.bytes, 0) };
}

/**
 * Parse `shakedown clean` arguments.
 *
 * @param {string[]} args
 * @returns {{keep: number, dryRun: boolean}}
 */
export function parseCleanFlags(args) {
  const options = { keep: 1, dryRun: false };
  for (const arg of args) {
    if (arg === '--dry-run') options.dryRun = true;
    else if (/^--keep=\d+$/.test(arg)) options.keep = Number(arg.slice('--keep='.length));
    else throw new Error(`Unknown clean option "${arg}". Usage: shakedown clean [--keep=1] [--dry-run]`);
  }
  return options;
}

/**
 * A byte count for people.
 *
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

function entries(dir) {
  return readdirSync(dir, { withFileTypes: true }).map(entry => ({ entry, path: join(dir, entry.name) }));
}

function size(dir) {
  return entries(dir).reduce((total, { entry, path }) => total + (entry.isDirectory() ? size(path) : entry.isFile() ? statSync(path).size : 0), 0);
}

function lastWrite(dir) {
  return entries(dir).reduce((latest, { entry, path }) => Math.max(latest, entry.isDirectory() ? lastWrite(path) : entry.isFile() ? statSync(path).mtimeMs : 0), 0);
}
