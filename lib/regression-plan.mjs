/** Regression has one discovery matrix and two runtime origins; never pair by kind. */
import { selectViewports, runScope, levels } from './regression-scope.mjs';
import { suppressed } from './suppress.mjs';
import { resolve } from 'node:path';

function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be an object`);
}
function keys(value, allowed, name) {
  object(value, name);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`Unknown ${name} key: ${key}`);
}
export function origin(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`Expected an HTTP(S) origin without credentials, path, query or fragment: ${value}`);
  }
  return url.origin;
}
const REFERENCE_KEYS = ['origin', 'directory', 'routes', 'maxDiffPixelRatio', 'ignoreSelectors', 'accept'];

/**
 * A route map value is a reference path, or `{ path, expect }` for a pair whose
 * candidate should answer something other than 200: a designed 404 page.
 *
 * @param {unknown} value
 * @param {string} label
 * @returns {{path: string, expect: 200|404}}
 */
function routeTarget(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be a reference path or { path, expect }`);
  keys(value, ['path', 'expect'], label);
  if (![undefined, 200, 404].includes(value.expect)) throw new Error(`${label}.expect must be 200 or 404`);
  return { path: value.path, expect: value.expect ?? 200 };
}

/**
 * A reference is an origin string, or an object that can also serve a local
 * directory, map candidate paths to differently named reference paths, and
 * carry its own screenshot tolerance and review policies.
 *
 * @param {string|object} value
 * @param {string} name
 * @param {{configDir?: string}} context Relative directories resolve against the config.
 * @returns {{origin: string|null, directory: string|null, routes: Object<string, string|{path: string, expect: 200|404}>|null, maxDiffPixelRatio: number, ignoreSelectors: string[], accept: string[]}}
 */
export function referenceDefinition(value, name, context = {}) {
  const label = `regression.references.${name}`;
  if (typeof value === 'string') return { origin: origin(value), directory: null, routes: null, maxDiffPixelRatio: 0, ignoreSelectors: [], accept: [] };
  keys(value, REFERENCE_KEYS, label);
  if ((value.origin === undefined) === (value.directory === undefined)) throw new Error(`${label} needs exactly one of origin or directory`);
  if (value.directory !== undefined && (typeof value.directory !== 'string' || !value.directory.trim())) throw new Error(`${label}.directory must be a path`);
  let routes = null;
  if (value.routes !== undefined) {
    object(value.routes, `${label}.routes`);
    if (!Object.keys(value.routes).length) throw new Error(`${label}.routes must map at least one path`);
    routes = {};
    for (const [from, to] of Object.entries(value.routes)) {
      const pair = typeof to === 'string' ? to : routeTarget(to, `${label}.routes["${from}"]`);
      for (const path of [from, typeof pair === 'string' ? pair : pair.path]) {
        if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('#') || !safeURL('http://127.0.0.1' + path)) throw new Error(`${label}.routes needs exact, safe local paths: ${path}`);
      }
      routes[from] = pair;
    }
  }
  const maxDiffPixelRatio = value.maxDiffPixelRatio ?? 0;
  if (typeof maxDiffPixelRatio !== 'number' || !(maxDiffPixelRatio >= 0 && maxDiffPixelRatio <= 1)) throw new Error(`${label}.maxDiffPixelRatio must be a number from 0 to 1`);
  const lists = {};
  for (const key of ['ignoreSelectors', 'accept']) {
    lists[key] = value[key] ?? [];
    if (!Array.isArray(lists[key]) || lists[key].some(s => typeof s !== 'string' || !s.trim())) throw new Error(`${label}.${key} must contain non-empty strings`);
  }
  return {
    origin: value.origin === undefined ? null : origin(value.origin),
    directory: value.directory === undefined ? null : resolve(context.configDir ?? process.cwd(), value.directory),
    routes, maxDiffPixelRatio, ...lists,
  };
}

/**
 * @param {object} raw The `regression` config object.
 * @param {string} discovery The discovery origin.
 * @param {object} flags CLI flags.
 * @param {{configDir?: string, extensionReferences?: Object<string, object>}} context
 *     Extension-contributed references join the configured ones; a name clash is
 *     an error, so configuration never silently loses to code.
 */
export function regressionOptions(raw, discovery, flags = {}, context = {}) {
  keys(raw, ['references', 'candidates', 'defaultReference', 'defaultCandidate', 'viewports', 'defaultViewports', 'defaultLevel', 'accessibility', 'coverage', 'ignoreSelectors', 'accept', 'criticalRoutes', 'navigationLimit', 'timeout'], 'regression');
  object(raw.references, 'regression.references');
  object(raw.candidates, 'regression.candidates');
  const references = { ...raw.references };
  for (const [name, value] of Object.entries(context.extensionReferences ?? {})) {
    if (Object.hasOwn(references, name)) throw new Error(`Extension reference "${name}" clashes with a configured reference of the same name`);
    references[name] = value;
  }
  const definitions = Object.fromEntries(Object.entries(references).map(([name, value]) => [name, referenceDefinition(value, name, context)]));
  for (const value of Object.values(raw.candidates)) origin(value);
  const referenceName = flags.against ?? raw.defaultReference ?? 'production';
  const candidateName = flags.candidate ?? raw.defaultCandidate ?? 'local';
  if (!Object.hasOwn(definitions, referenceName) || !Object.hasOwn(raw.candidates, candidateName)) throw new Error('Unknown regression reference or candidate name');
  const selected = definitions[referenceName];
  // A directory reference is served on loopback at run time; its origin is set then.
  const reference = selected.origin;
  const candidate = origin(raw.candidates[candidateName]);
  if (reference === candidate) throw new Error('Regression reference and candidate must be different origins');
  origin(discovery);
  const configuredViewports = raw.viewports;
  const viewports = configuredViewports ?? [{ name: 'desktop', width: 1280, height: 900 }, { name: 'mobile', width: 390, height: 844 }];
  if (!Array.isArray(viewports) || !viewports.length) throw new Error('regression.viewports must be non-empty');
  const names = new Set();
  for (const v of viewports) {
    keys(v, ['name', 'width', 'height'], 'viewport');
    if (typeof v.name !== 'string' || !/^[a-z0-9-]+$/.test(v.name) || names.has(v.name) || ![v.width, v.height].every(n => Number.isInteger(n) && n >= 200 && n <= 4000)) throw new Error('Invalid or duplicate viewport');
    names.add(v.name);
  }
  if (raw.defaultLevel !== undefined) runScope({ level: raw.defaultLevel });
  if (raw.accessibility !== undefined) runScope({ accessibility: raw.accessibility });
  const accessibility = flags.accessibility ?? raw.accessibility ?? 'on';
  runScope({ accessibility });
  const { level } = runScope({ level: flags.level ?? raw.defaultLevel });
  if (raw.coverage !== undefined && !['sampled', 'exhaustive'].includes(raw.coverage)) throw new Error('regression.coverage must be sampled or exhaustive');
  const coverage = flags.coverage ?? raw.coverage ?? 'sampled';
  if (!['sampled', 'exhaustive'].includes(coverage)) throw new Error('Coverage must be sampled or exhaustive');
  const lists = {};
  const routes = flags.routes === undefined ? undefined : flags.routes.split(',').map(value => {
    if (!value.startsWith('/') || value.includes('#')) throw new Error('--routes requires exact local paths without fragments');
    return routePath(value, discovery);
  });
  for (const key of ['ignoreSelectors', 'accept', 'criticalRoutes']) {
    lists[key] = raw[key] ?? [];
    if (!Array.isArray(lists[key]) || lists[key].some(s => typeof s !== 'string' || !s.trim())) throw new Error(`regression.${key} must contain non-empty strings`);
  }
  for (const path of lists.criticalRoutes) routePath(path, discovery);
  const routeMap = selected.routes && Object.fromEntries(Object.entries(selected.routes).map(([from, to]) => [routePath(from, discovery), to]));
  const navigationLimit = raw.navigationLimit ?? 40;
  const timeout = raw.timeout ?? 20000;
  if (!Number.isInteger(navigationLimit) || navigationLimit < 0 || navigationLimit > 200) throw new Error('navigationLimit must be 0–200');
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 120000) throw new Error('timeout must be 1000–120000ms');
  return {
    routes, coverage, level, accessibility, referenceName, candidateName, reference, candidate, discovery: origin(discovery),
    viewports: selectViewports(configuredViewports, raw.defaultViewports, flags.viewports),
    ...lists,
    // Reference-specific policies add to the global ones for this reference only.
    ignoreSelectors: [...lists.ignoreSelectors, ...selected.ignoreSelectors],
    accept: [...lists.accept, ...selected.accept],
    referenceSource: selected.directory ? { type: 'directory', path: selected.directory } : { type: 'origin' },
    ...(routeMap ? { routeMap } : {}),
    maxDiffPixelRatio: selected.maxDiffPixelRatio,
    navigationLimit, timeout,
  };
}

export function focusRoutes(plan, inventory) {
  if (!plan.options.routes) return;
  const wanted = new Set(plan.options.routes);
  for (const path of wanted) {
    if (plan.routes.some(r => r.path === path)) continue;
    if (plan.options.routeMap) throw new Error(`Requested route is not in the reference route map: ${path}`);
    const item = inventory?.eligible?.find(r => r.path === path);
    if (!item) throw new Error(`Requested route was not discovered or is excluded: ${path}`);
    plan.routes.push({ ...item, expect: 200, referenceUrl: plan.options.reference + path, candidateUrl: plan.options.candidate + path, source: 'public content inventory (focused selection)' });
  }
  plan.focusExcluded = plan.routes.filter(r => !wanted.has(r.path)).map(r => ({ path: r.path, reason: '--routes selection' }));
  plan.routes = plan.routes.filter(r => wanted.has(r.path));
}

/** Additional platform restrictions only narrow the built-in GET policy. */
export function validateURLPolicy(policy = {}) {
  keys(policy, ['blockedPaths', 'blockedQueryKeys'], 'urlPolicy');
  for (const key of ['blockedPaths', 'blockedQueryKeys']) {
    if (policy[key] !== undefined && (!Array.isArray(policy[key]) || policy[key].some(v => typeof v !== 'string' || !v.trim()))) throw new Error(`urlPolicy.${key} must contain non-empty strings`);
  }
  for (const path of policy.blockedPaths ?? []) {
    if (!/^\/[a-z0-9_./-]+$/i.test(path) || path === '/' || path.split('/').some(segment => segment === '.' || segment === '..') || path.includes('//') || path.endsWith('/')) throw new Error(`Invalid blocked path prefix: ${path}`);
  }
  return policy;
}
export function validateResourcePolicy(types = []) {
  const known = ['document', 'stylesheet', 'image', 'media', 'font', 'script', 'texttrack', 'xhr', 'fetch', 'eventsource', 'websocket', 'manifest', 'other'];
  if (!Array.isArray(types) || types.some(type => !known.includes(type))) throw new Error('blockedResourceTypes must contain known browser resource types');
}
export function safeURL(value, policy = {}) {
  const u = new URL(value);
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return false;
  let path;
  try { path = decodeURIComponent(u.pathname); } catch { return false; }
  if (/(?:^|\/)(?:wp-admin|wp-login\.php|wp-cron\.php|xmlrpc\.php)(?:\/|$)/i.test(path)) return false;
  if (path.includes('\\') || path.split('/').some(segment => segment === '.' || segment === '..')) return false;
  if ((policy.blockedPaths ?? []).some(prefix => path.toLowerCase() === prefix.toLowerCase() || path.toLowerCase().startsWith(prefix.toLowerCase() + '/'))) return false;
  return ![...u.searchParams.keys()].some(k => /^(?:action|_wpnonce|preview|add-to-cart|wc-ajax|doing_wp_cron)$/i.test(k) || (policy.blockedQueryKeys ?? []).some(key => key.toLowerCase() === k.toLowerCase()));
}
export function routePath(value, discovery, policy) {
  if (typeof value !== 'string' || /[\\\u0000-\u0020]/.test(value) || value.startsWith('//')) throw new Error(`Unsafe route: ${value}`);
  const u = new URL(value, discovery);
  if (u.origin !== origin(discovery) || !safeURL(u.href, policy)) throw new Error(`Route is outside discovery or unsafe: ${value}`);
  return u.pathname + u.search;
}
export function mapRoute(value, discovery, destination, policy) {
  // Concatenate, rather than resolving a path beginning // as a new authority.
  return origin(destination) + routePath(value, discovery, policy);
}
export function pairedPlan(matrix, options, source) {
  validateURLPolicy(options.urlPolicy);
  if (options.routeMap) return mappedPlan(matrix, options);
  const routes = [], excluded = [], seen = new Set();
  const entries = [...matrix.routes, ...options.criticalRoutes.map(url => ({ url, kind: 'critical', expect: 200 }))];
  for (const route of entries) {
    try {
      const path = routePath(route.url, options.discovery, options.urlPolicy);
      if (seen.has(path)) continue;
      const referenceUrl = mapRoute(route.url, options.discovery, options.reference, options.urlPolicy);
      const candidateUrl = mapRoute(route.url, options.discovery, options.candidate, options.urlPolicy);
      if ([route.url, referenceUrl, candidateUrl].some(url => suppressed(matrix.ignore?.routes, url))) {
        excluded.push({ ...route, reason: 'ignore.routes' }); continue;
      }
      seen.add(path);
      routes.push({ ...route, path, referenceUrl, candidateUrl, source: route.kind === 'critical' ? 'critical supplement' : route.derivation ?? source });
    } catch (error) { excluded.push({ ...route, reason: error.message }); }
  }
  return { version: 1, options, routes, excluded, ignore: matrix.ignore ?? {} };
}
/**
 * A route map is the plan: each mapped candidate path is paired with its
 * reference path. Discovered routes keep their oracle metadata when mapped;
 * discovered routes outside the map are disclosed as excluded, not dropped.
 */
function mappedPlan(matrix, options) {
  const routes = [], excluded = [];
  const discovered = new Map();
  for (const route of matrix.routes) {
    try { discovered.set(routePath(route.url, options.discovery, options.urlPolicy), route); } catch { /* unsafe routes are never mapped */ }
  }
  for (const [path, target] of Object.entries(options.routeMap)) {
    const referencePath = typeof target === 'string' ? target : target.path;
    const discoveredRoute = discovered.get(path) ?? { kind: 'mapped', expect: 200 };
    const route = typeof target === 'string' ? discoveredRoute : { ...discoveredRoute, expect: target.expect };
    const url = options.discovery + path;
    const referenceUrl = origin(options.reference) + referencePath;
    const candidateUrl = options.candidate + path;
    if ([url, candidateUrl].some(value => suppressed(matrix.ignore?.routes, value))) {
      excluded.push({ ...route, url, reason: 'ignore.routes' }); continue;
    }
    routes.push({ ...route, url, path, referencePath, referenceUrl, candidateUrl, source: 'reference route map' });
  }
  for (const [path, route] of discovered) {
    if (!Object.hasOwn(options.routeMap, path)) excluded.push({ ...route, reason: 'not in the reference route map' });
  }
  return { version: 1, options, routes, excluded, ignore: matrix.ignore ?? {} };
}

export function classifyRoute(route, reference, candidate) {
  if (reference.error || candidate.error || reference.unavailableReason || candidate.unavailableReason) return 'inconclusive';
  const missing = x => [404, 410].includes(x.status);
  const present = x => x.status >= 200 && x.status < 300;
  if (route.expect !== 404 && missing(reference) && present(candidate)) return 'candidate-only';
  if (route.expect !== 404 && present(reference) && missing(candidate)) return 'reference-only';
  if (route.expect !== 404 && (missing(reference) || missing(candidate))) return 'unmatched';
  if (reference.status >= 500 || candidate.status >= 500 || [401, 403, 429].includes(reference.status) || [401, 403, 429].includes(candidate.status)) return 'inconclusive';
  // A mapped pair compares differently named pages: each side must end where the map says.
  if (route.referencePath !== undefined) return reference.finalPath === route.referencePath && candidate.finalPath === route.path ? 'matched' : 'unmatched';
  if (reference.finalPath !== candidate.finalPath) return 'unmatched';
  return 'matched';
}
export const normaliseText = value => String(value ?? '').replace(/\s+/g, ' ').trim();
export function compareEvidence(reference, candidate, path, accept = [], level = 'full') {
  const normalize = evidence => ({
    ...evidence,
    title: evidence.title === undefined ? undefined : normaliseText(evidence.title),
    h1: evidence.h1?.map(normaliseText),
    // Location is capture evidence, not the identity/content of an empty link.
    emptyLinks: evidence.emptyLinks?.map(({ x, y, width, height, ...semantic }) => semantic),
  });
  const normalizedReference = normalize(reference);
  const normalizedCandidate = normalize(candidate);
  const differences = [];
  for (const key of levels[level].differenceKeys) {
    const signature = `${key} on ${path}`;
    if (key === 'structure' && (reference.structure !== undefined || candidate.structure !== undefined)) {
      const scope = evidence => evidence.structureScope ?? (Array.isArray(evidence.landmarks)
        ? { selector: 'main', count: evidence.landmarks.filter(l => l.tag === 'main').length, inferred: true }
        : { selector: 'unknown', count: null });
      const referenceScope = scope(reference), candidateScope = scope(candidate);
      if (referenceScope.selector !== 'main' || candidateScope.selector !== 'main' ||
          referenceScope.count !== 1 || candidateScope.count !== 1 ||
          !Array.isArray(reference.structure) || !Array.isArray(candidate.structure)) {
        differences.push({
          key, signature, comparison: 'unavailable',
          reason: 'Structural comparison requires exactly one captured <main> region on each page. Missing, multiple or unknown regions cannot establish structural additions or removals.',
          referenceScope, candidateScope,
          reference: reference.structure, candidate: candidate.structure,
          suppressed: suppressed(accept, signature),
        });
        continue;
      }
    }
    if (JSON.stringify(normalizedReference[key]) === JSON.stringify(normalizedCandidate[key])) continue;
    differences.push({ key, signature, reference: reference[key], candidate: candidate[key], suppressed: suppressed(accept, signature) });
  }
  return differences;
}
