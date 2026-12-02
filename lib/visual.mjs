/** Visual pass policy: viewports, masks and thresholds, validated once and disclosed. */
import { selectViewports } from './regression-scope.mjs';

export const DEFAULT_MAX_DIFF_PIXEL_RATIO = 0.001;
export const ALWAYS_MASKED = ['time', 'iframe'];
const KEYS = ['viewports', 'mask', 'maxDiffPixelRatio', 'routes'];
const ROUTE_KEYS = ['mask', 'maxDiffPixelRatio'];

/**
 * Normalise `shakedown.config.json` `visual`. Viewports are preset names
 * (desktop, tablet, mobile) or `{name, width, height}` objects that add or
 * override one; the default is desktop alone. Route overrides are keyed by
 * exact path and query (`/about/`, `/?s=term`). A mistyped key throws, as with
 * `ignore`, so a policy can't silently do nothing.
 *
 * @param {object} [raw]
 * @returns {{viewports: {name: string, width: number, height: number}[], mask: string[], maxDiffPixelRatio: number, routes: Object<string, {mask: string[], maxDiffPixelRatio?: number}>}}
 */
export function normaliseVisual(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('visual must be an object');
  unknownKeys(raw, KEYS, 'visual');

  const entries = raw.viewports ?? ['desktop'];
  if (!Array.isArray(entries)) throw new Error('visual.viewports must be an array');
  const custom = entries.filter(v => typeof v === 'object' && v !== null);
  for (const v of custom) {
    if (typeof v.name !== 'string' || !v.name || !positiveInteger(v.width) || !positiveInteger(v.height)) {
      throw new Error('visual.viewports objects need a name and integer width and height');
    }
  }
  const viewports = selectViewports(custom, entries.map(v => (typeof v === 'object' && v !== null ? v.name : v)));

  const routes = {};
  for (const [path, policy] of Object.entries(raw.routes ?? {})) {
    if (!path.startsWith('/')) throw new Error(`visual.routes keys are paths beginning "/": ${path}`);
    if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw new Error(`visual.routes["${path}"] must be an object`);
    unknownKeys(policy, ROUTE_KEYS, `visual.routes["${path}"]`);
    routes[path] = {
      mask: selectors(policy.mask, `visual.routes["${path}"].mask`),
      ...(policy.maxDiffPixelRatio === undefined ? {} : { maxDiffPixelRatio: ratio(policy.maxDiffPixelRatio, `visual.routes["${path}"].maxDiffPixelRatio`) }),
    };
  }

  return {
    viewports,
    mask: selectors(raw.mask, 'visual.mask'),
    maxDiffPixelRatio: raw.maxDiffPixelRatio === undefined ? DEFAULT_MAX_DIFF_PIXEL_RATIO : ratio(raw.maxDiffPixelRatio, 'visual.maxDiffPixelRatio'),
    routes,
  };
}

/**
 * The comparison settings for one route. Always masked: `<time>` (core's
 * sample content carries the install date) and `<iframe>` (third-party embeds
 * such as YouTube render live content the theme doesn't control). Global and
 * route masks add to these, and a route threshold replaces the global one.
 *
 * @param {ReturnType<typeof normaliseVisual>} visual
 * @param {string} url
 * @returns {{mask: string[], maxDiffPixelRatio: number}}
 */
export function visualPolicyFor(visual, url) {
  const { pathname, search } = new URL(url);
  const route = visual.routes[pathname + search] ?? {};
  return {
    mask: [...ALWAYS_MASKED, ...visual.mask, ...(route.mask ?? [])],
    maxDiffPixelRatio: route.maxDiffPixelRatio ?? visual.maxDiffPixelRatio,
  };
}

/**
 * Stable, unique baseline file name: kind, path, query and viewport. Shared by
 * pass 03 and the Trial Report so they always agree.
 *
 * @param {{kind: string, url: string}} route
 * @param {string} viewport
 * @returns {string}
 */
export function snapshotName(route, viewport) {
  const { pathname, search } = new URL(route.url);
  const slug = value => value.replace(/\W+/g, '-').replace(/^-|-$/g, '');
  const query = slug(search);
  return `${slug(route.kind)}--${slug(pathname) || 'home'}${query ? `--${query}` : ''}--${viewport}.png`;
}

/**
 * Human-readable lines describing a non-default policy, for the CLI and report.
 *
 * @param {ReturnType<typeof normaliseVisual>} visual
 * @returns {string[]}
 */
export function describeVisual(visual) {
  const lines = [`viewports ${visual.viewports.map(v => `${v.name} ${v.width}×${v.height}`).join(', ')}`];
  lines.push(`maxDiffPixelRatio ${visual.maxDiffPixelRatio}`);
  if (visual.mask.length) lines.push(`masked everywhere: ${visual.mask.join(', ')}`);
  for (const [path, policy] of Object.entries(visual.routes)) {
    const parts = [];
    if (policy.mask.length) parts.push(`masked ${policy.mask.join(', ')}`);
    if (policy.maxDiffPixelRatio !== undefined) parts.push(`maxDiffPixelRatio ${policy.maxDiffPixelRatio}`);
    if (parts.length) lines.push(`${path}: ${parts.join('; ')}`);
  }
  return lines;
}

function unknownKeys(object, allowed, label) {
  const unknown = Object.keys(object).filter(key => !allowed.includes(key));
  if (unknown.length) throw new Error(`Unknown ${label} key(s): ${unknown.join(', ')}. Expected: ${allowed.join(', ')}`);
}

function selectors(value = [], label) {
  if (!Array.isArray(value) || value.some(s => typeof s !== 'string' || !s.trim())) throw new Error(`${label} must be an array of CSS selectors`);
  return value;
}

function ratio(value, label) {
  if (typeof value !== 'number' || !(value >= 0 && value <= 1)) throw new Error(`${label} must be a number from 0 to 1`);
  return value;
}

function positiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}
