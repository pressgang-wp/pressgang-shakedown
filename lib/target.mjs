/**
 * Target resolution: which site is under trial, and where is it?
 *
 * Resolution order:
 *  1. `shakedown.config.json` found in the cwd or an ancestor directory.
 *     - With a `targets` map (central/multi-site shape): pick `--target`,
 *       $SHAKEDOWN_TARGET, or `defaultTarget`.
 *     - Otherwise the file is a single-target config for this theme.
 *  2. Auto-detection fills any gaps: walk up from cwd to find wp-config.php
 *     (the WP-CLI `sitePath`), then ask WP-CLI for the home URL.
 *
 * A theme therefore needs NO config at all when its site is resolvable by
 * WP-CLI and served at its home URL — config exists for overrides.
 */
import { loadProjectConfig } from './config.mjs';
import { normaliseVisual } from './visual.mjs';
import { resolveWordPressTarget } from './wordpress-target.mjs';
import { normaliseIgnore } from './suppress.mjs';
import { regressionOptions } from './regression-plan.mjs';
import { loadExtensions, extensionReferences, extensionInjections } from './extensions.mjs';
import { mergeInjections } from './injections.mjs';
import { normaliseFailOn } from './summary.mjs';

// Preserve the existing helper exports for callers outside target resolution.
export { findUp } from './config.mjs';
export { detectBaseUrl } from './wordpress-target.mjs';

/**
 * Resolve the target for a shakedown run.
 *
 * @param {string} cwd Directory the CLI was invoked from (the workspace).
 * @param {{target?: string}} flags
 * @param {{requireBaseUrl?: boolean, regression?: boolean}} options
 *     Sandbox runs serve their own URL, so they resolve targets without
 *     needing the real site to answer WP-CLI (a bare core checkout in CI has
 *     no installed database). Runs that load the project's extensions go
 *     through resolveTargetWithExtensions, which is async.
 * @returns {{name: string, sitePath: string, baseUrl: string, samplesPerType: number, searchTerm: string}}
 */
export function resolveTarget(cwd, flags = {}, { requireBaseUrl = true, regression = false } = {}) {
  const selection = loadProjectConfig(cwd, flags);
  return buildTarget(cwd, flags, selection, resolveWordPressTarget(cwd, selection, { requireBaseUrl }), { regression });
}

/**
 * Resolve a target after running the project's extensions (lib/extensions.mjs):
 * `injections` hooks add team defaults to the injection policy for every run,
 * and, for regression, `references` hooks contribute references. What each
 * extension contributed is recorded on the target (`extensions`).
 *
 * @param {string} cwd
 * @param {object} flags
 * @param {{requireBaseUrl?: boolean, regression?: boolean}} [options]
 * @returns {Promise<ReturnType<typeof resolveTarget>>}
 */
export async function resolveTargetWithExtensions(cwd, flags = {}, { requireBaseUrl = true, regression = false } = {}) {
  const selection = loadProjectConfig(cwd, flags);
  const configDir = selection.configDir ?? cwd;
  const site = resolveWordPressTarget(cwd, selection, { requireBaseUrl });
  const extensions = await loadExtensions(selection.config.extensions ?? [], { configDir });
  const context = { configDir, workspace: cwd, sitePath: site.sitePath, baseUrl: site.baseUrl, config: selection.config };
  const injections = await extensionInjections(extensions, context);
  const references = regression ? await extensionReferences(extensions, context) : { references: {}, contributed: [] };
  const target = buildTarget(cwd, flags, selection, site, { regression, extensionReferences: references.references, extensionInjections: injections });
  target.extensions = { loaded: extensions.map(e => e.name), injections, references: references.contributed };
  if (regression) target.regression.extensions = references.contributed;
  return target;
}

/** Regression resolution with extensions; kept for existing callers. */
export function resolveRegressionTarget(cwd, flags = {}) {
  return resolveTargetWithExtensions(cwd, flags, { regression: true });
}

function buildTarget(cwd, flags, { config, name, configDir }, { sitePath, baseUrl }, { regression, extensionReferences = {}, extensionInjections = [] }) {
  const injections = mergeInjections(config.injections ?? {}, extensionInjections);
  const failOn = normaliseFailOn(config.failOn);
  return {
    name,
    sitePath,
    baseUrl,
    ...(regression ? { regression: { ...withHiddenElements(regressionOptions(config.regression, baseUrl, flags, { configDir: configDir ?? cwd, extensionReferences }), injections), ...(failOn ? { failOn } : {}) } } : {}),
    samplesPerType: config.samplesPerType ?? 2,
    searchTerm: config.searchTerm ?? 'test',
    // Sandbox policy, e.g. { "plugins": ["contact-form-7"] } — the plugin
    // allowlist for throwaway environments (default: none).
    sandbox: config.sandbox ?? {},
    // Suppression policy: findings already judged as not this theme's problem.
    // Normalised (and validated) here so nothing downstream has to guess at
    // missing keys or a mistyped one. See lib/suppress.mjs.
    ignore: normaliseIgnore(config.ignore ?? {}),
    // Visual pass policy: viewports, masks and thresholds. Validated here so a
    // mistyped key fails before any browser starts. See lib/visual.mjs.
    visual: normaliseVisual(config.visual ?? {}),
    // Elements the project has chosen not to test: hidden in every browser
    // mode and excluded from axe. See lib/injections.mjs.
    injections,
    // Which finding categories fail a run; each command's default when absent.
    // See lib/summary.mjs.
    ...(failOn ? { failOn } : {}),
  };
}

// Hidden elements are also left out of regression comparison, on both sides.
function withHiddenElements(options, injections) {
  const { hideSelectors } = injections;
  return { ...options, injections, hideSelectors, ignoreSelectors: [...new Set([...options.ignoreSelectors, ...hideSelectors])] };
}
