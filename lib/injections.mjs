/**
 * Requests and markup kept out of runs.
 *
 * Development tools and preview hosts inject scripts into the pages they serve
 * (TOOLING_INJECTIONS). They are never the site's: they differ between
 * environments, add their own markup to screenshots, and fail accessibility
 * rules the theme can't fix. So they are blocked in every browser mode, always.
 *
 * A site's own third parties (consent managers, analytics, chat, overlays) are a
 * project decision, made in `injections`: opt-in presets
 * (lib/injection-presets.mjs), extra `blockRequests` and `hideSelectors`. Every
 * block and every hidden selector is disclosed.
 */
import { INJECTION_PRESETS, PRESET_NAMES, presetSelectors, presetVendorFor } from './injection-presets.mjs';

export const TOOLING_INJECTIONS = Object.freeze([
  { name: 'Herd Studio', where: '/herd-studio/', match: u => u.pathname.startsWith('/herd-studio/') },
  { name: 'Browsersync', where: '/browser-sync/', match: u => u.pathname.startsWith('/browser-sync/') },
  { name: 'Vite dev client', where: '/@vite/', match: u => u.pathname.startsWith('/@vite/') },
  { name: 'LiveReload', where: 'livereload.js, port 35729', match: u => /(^|\/)livereload\.js$/.test(u.pathname) || u.port === '35729' },
  { name: 'webpack hot reload', where: '/__webpack_hmr, *.hot-update.*', match: u => u.pathname === '/__webpack_hmr' || /\.hot-update\.(?:js|json)$/.test(u.pathname) },
  { name: 'Netlify preview HUD', where: '/.netlify/scripts/', match: u => u.pathname.startsWith('/.netlify/scripts/') },
  { name: 'Vercel toolbar', where: 'vercel.live', match: u => u.hostname === 'vercel.live' },
]);

const INJECTION_KEYS = ['presets', 'blockRequests', 'hideSelectors'];

/**
 * Normalise `shakedown.config.json` `injections`:
 *  - `presets`: names from lib/injection-presets.mjs (consent, analytics, chat, overlays);
 *  - `blockRequests`: URL substrings to block, matched like `ignore` patterns;
 *  - `hideSelectors`: markup to hide, such as a banner a plugin renders.
 * The returned `hideSelectors` is the effective list, the project's plus the
 * presets'. A mistyped key or preset throws, so a policy can't silently do nothing.
 *
 * @param {object} [raw]
 * @returns {{presets: string[], blockRequests: string[], hideSelectors: string[]}}
 */
export function normaliseInjections(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('injections must be an object');
  const unknown = Object.keys(raw).filter(key => !INJECTION_KEYS.includes(key));
  if (unknown.length) throw new Error(`Unknown injections key(s): ${unknown.join(', ')}. Expected: ${INJECTION_KEYS.join(', ')}`);
  const presets = raw.presets ?? [];
  if (!Array.isArray(presets) || presets.some(p => !PRESET_NAMES.includes(p))) {
    throw new Error(`injections.presets must name presets from: ${PRESET_NAMES.join(', ')}`);
  }
  const blockRequests = raw.blockRequests ?? [];
  if (!Array.isArray(blockRequests) || blockRequests.some(s => typeof s !== 'string' || s.trim().length < 4)) {
    throw new Error('injections.blockRequests must be URL substrings of at least 4 characters');
  }
  const hideSelectors = raw.hideSelectors ?? [];
  if (!Array.isArray(hideSelectors) || hideSelectors.some(s => typeof s !== 'string' || !s.trim() || /[{}]/.test(s))) {
    throw new Error('injections.hideSelectors must be an array of CSS selectors');
  }
  return { presets: [...new Set(presets)], blockRequests, hideSelectors: [...new Set([...hideSelectors, ...presetSelectors(presets)])] };
}

/**
 * The effective policy from the project's `injections` and any extension
 * defaults: presets, request patterns and selectors are all added together, so
 * an extension can extend a project's policy but never narrow it.
 *
 * @param {object} [raw] The project's `injections` block.
 * @param {{extension: string, injections: object}[]} [contributed]
 * @returns {ReturnType<typeof normaliseInjections>}
 */
export function mergeInjections(raw = {}, contributed = []) {
  const policies = [normaliseInjections(raw), ...contributed.map(c => normaliseInjections(c.injections))];
  const union = key => [...new Set(policies.flatMap(policy => policy[key]))];
  const merged = { presets: union('presets'), blockRequests: union('blockRequests'), hideSelectors: union('hideSelectors') };
  // Which extensions added to the policy, for disclosure.
  return contributed.length ? { ...merged, extensions: contributed.map(c => c.extension) } : merged;
}

/**
 * What blocks a URL, if anything: a tooling injection by name, a preset vendor
 * as `<vendor> (<preset>)`, or `blockRequests`.
 *
 * @param {string} url
 * @param {{presets?: string[], blockRequests?: string[]}} [injections]
 * @returns {string|undefined}
 */
export function injectionFor(url, { presets = [], blockRequests = [] } = {}) {
  let parsed;
  try { parsed = new URL(url); } catch { return undefined; }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) return undefined;
  const tool = TOOLING_INJECTIONS.find(injection => injection.match(parsed));
  if (tool) return tool.name;
  const vendor = presetVendorFor(parsed, presets);
  if (vendor) return `${vendor.vendor} (${vendor.preset})`;
  return blockRequests.some(pattern => url.includes(pattern)) ? 'blockRequests' : undefined;
}

/**
 * Lines describing what is blocked, for the CLI and reports.
 *
 * @param {{presets?: string[], blockRequests?: string[]}} [injections]
 * @returns {string[]}
 */
export function describeInjections({ presets = [], blockRequests = [], extensions = [] } = {}) {
  return [
    `blocking development tooling: ${TOOLING_INJECTIONS.map(injection => `${injection.name} (${injection.where})`).join(', ')}`,
    ...presets.map(preset => `blocking ${preset} preset, ${INJECTION_PRESETS[preset].label}: ${INJECTION_PRESETS[preset].vendors.map(v => v.name).join(', ')}`),
    ...(blockRequests.length ? [`blocking requests matching: ${blockRequests.join(', ')}`] : []),
    ...(extensions.length ? [`policy includes defaults from extensions: ${extensions.join(', ')}`] : []),
  ];
}

/**
 * Warnings that belong with the chosen presets (overlays change what axe sees).
 *
 * @param {{presets?: string[]}} [injections]
 * @returns {string[]}
 */
export function injectionWarnings({ presets = [] } = {}) {
  return presets.map(preset => INJECTION_PRESETS[preset].warning).filter(Boolean);
}

/**
 * Block injections in a browser context, recording each block as
 * `<name>: <url>`. Callers register this after their own routing, so it runs
 * first and nothing else fetches these URLs.
 *
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string[]} blocked
 * @param {{presets?: string[], blockRequests?: string[]}} [injections]
 */
export async function blockInjections(context, blocked, injections = {}) {
  const match = url => injectionFor(url.href, injections) !== undefined;
  await context.route(match, route => {
    blocked.push(`${injectionFor(route.request().url(), injections)}: ${route.request().url()}`);
    return route.abort('blockedbyclient');
  });
  await context.routeWebSocket(match, socket => {
    blocked.push(`${injectionFor(socket.url(), injections)}: ${socket.url()}`);
    return socket.close();
  });
}

/**
 * Totals per blocker, for summaries.
 *
 * @param {string[]} blocked Entries as recorded by blockInjections.
 * @returns {Object<string, number>}
 */
export function countInjections(blocked) {
  const counts = {};
  for (const entry of blocked) {
    const at = entry.indexOf(': ');
    const name = at > 0 ? entry.slice(0, at) : '';
    if (!name || /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|WebSocket|transport)\b/.test(name)) continue;
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

/**
 * The stylesheet that hides selected elements: one rule per selector, so a
 * selector the browser can't parse only disables itself.
 *
 * @param {string[]} selectors
 * @returns {string}
 */
export function hidingStylesheet(selectors) {
  return selectors.map(selector => `${selector} { display: none !important; }`).join('\n');
}

/**
 * Hide selected elements on every page in a context, from before the page's
 * own scripts run, as a dismissed banner would look. Hidden elements are also
 * excluded from axe by the callers, and from regression comparison.
 *
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string[]} selectors
 */
export async function hideElements(context, selectors = []) {
  if (!selectors.length) return;
  await context.addInitScript(css => {
    const add = () => {
      if (!document.documentElement) return false;
      const style = document.createElement('style');
      style.dataset.shakedown = 'hidden';
      style.textContent = css;
      document.documentElement.appendChild(style);
      return true;
    };
    if (!add()) new MutationObserver((_, observer) => { if (add()) observer.disconnect(); }).observe(document, { childList: true });
  }, hidingStylesheet(selectors));
}
