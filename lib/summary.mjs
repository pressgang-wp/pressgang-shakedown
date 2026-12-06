/**
 * The run summary: what a pipeline, a developer and a project manager need from
 * a run, without reading its report.
 *
 * Every run (the passes and regression) writes `.shakedown/summary.json` and
 * `.shakedown/summary.md` for the latest run, at a fixed path, so CI can find
 * them. Findings fall into three categories:
 *
 *   health        pages that don't load, PHP and console errors, failed
 *                 requests, failed journeys
 *   accessibility serious or critical axe findings
 *   visual        pages that look different from their baseline or reference
 *
 * `failOn` in shakedown.config.json names the categories that fail the run. A
 * run that didn't finish, or checked nothing, always fails: a missing result is
 * never a pass. Without `failOn`, each command fails on what it always has.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const CATEGORIES = Object.freeze(['health', 'accessibility', 'visual']);

/** What each command failed on before `failOn` existed. */
export const DEFAULT_FAIL_ON = Object.freeze({
  passes: Object.freeze(['health', 'accessibility', 'visual']),
  regression: Object.freeze(['health', 'accessibility']),
});

const LABELS = {
  health: ['page with errors', 'pages with errors'],
  accessibility: ['page with serious accessibility issues', 'pages with serious accessibility issues'],
  visual: ['page that looks different', 'pages that look different'],
};

/**
 * Validate `failOn`. Undefined means the command's default.
 *
 * @param {unknown} raw
 * @returns {string[]|undefined}
 */
export function normaliseFailOn(raw) {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.some(c => !CATEGORIES.includes(c))) {
    throw new Error(`failOn must be an array of categories from: ${CATEGORIES.join(', ')}`);
  }
  return [...new Set(raw)];
}

/**
 * Build a summary.
 *
 * @param {object} input
 * @param {'passes'|'regression'} input.command
 * @param {boolean} input.complete Whether the run finished and checked something.
 * @param {string} [input.incompleteReason]
 * @param {{health: number, accessibility: number, visual: number}} input.counts Pages with findings, per category.
 * @param {{health: boolean, accessibility: boolean, visual: boolean}} input.checked Which categories the run checked.
 * @param {number} input.pages Pages (routes) checked.
 * @param {string[]} [input.failOn] From config; the command's default when absent.
 * @param {string} input.report Path of the full report.
 * @returns {object}
 */
export function buildSummary({ command, complete, incompleteReason, counts, checked, pages, failOn, report }) {
  const policy = failOn ?? [...DEFAULT_FAIL_ON[command]];
  const categories = Object.fromEntries(CATEGORIES.map(c => [c, {
    checked: Boolean(checked[c]),
    pages: counts[c] ?? 0,
    failsRun: policy.includes(c),
  }]));
  const failing = CATEGORIES.filter(c => categories[c].failsRun && categories[c].pages > 0);
  return {
    command,
    generated: new Date().toISOString(),
    state: complete ? 'complete' : 'incomplete',
    ...(complete ? {} : { incompleteReason: incompleteReason ?? 'The run did not finish.' }),
    result: complete && !failing.length ? 'pass' : 'fail',
    failOn: policy,
    pages,
    categories,
    report,
  };
}

/**
 * The process exit code for a summary: 0 pass, 1 failed on findings, 2
 * incomplete. The same codes regression has always used.
 *
 * @param {object|null|undefined} summary
 * @returns {number}
 */
export function exitCodeFor(summary) {
  if (!summary || summary.state !== 'complete') return 2;
  return summary.result === 'pass' ? 0 : 1;
}

/**
 * The summary as short, plain Markdown, for a merge request, a pipeline log or
 * an email to a client.
 *
 * @param {object} summary
 * @returns {string}
 */
export function summaryMarkdown(summary) {
  const title = summary.command === 'regression' ? 'Shakedown regression' : 'Shakedown';
  const verdict = summary.state !== 'complete' ? '⚠ Incomplete' : summary.result === 'pass' ? '✓ Passed' : '✗ Failed';
  const lines = [`## ${title}: ${verdict}`, ''];
  if (summary.state !== 'complete') lines.push(`${summary.incompleteReason} An incomplete run is never a pass.`, '');
  lines.push(`${summary.pages} ${summary.pages === 1 ? 'page' : 'pages'} checked.`, '');
  for (const category of CATEGORIES) {
    const { checked, pages, failsRun } = summary.categories[category];
    const [one, many] = LABELS[category];
    const text = !checked ? `${category}: not checked` : pages ? `${pages} ${pages === 1 ? one : many}` : `no ${many}`;
    lines.push(`- ${checked && pages ? (failsRun ? '✗' : '⚠') : checked ? '✓' : '–'} ${text}${checked && pages && !failsRun ? ' (to review; does not fail the run)' : ''}`);
  }
  lines.push('', `Full report: ${summary.report}`, '');
  return lines.join('\n');
}

/**
 * Remove the previous summary, so a run that dies before writing one can't be
 * read as the last run's result.
 *
 * @param {string} workspace
 */
export function clearSummary(workspace) {
  for (const name of ['summary.json', 'summary.md']) rmSync(join(workspace, '.shakedown', name), { force: true });
}

/**
 * Write `.shakedown/summary.json` and `.shakedown/summary.md`.
 *
 * @param {string} workspace
 * @param {object} summary
 */
export function writeSummary(workspace, summary) {
  const dir = join(workspace, '.shakedown');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  writeFileSync(join(dir, 'summary.md'), summaryMarkdown(summary));
}
