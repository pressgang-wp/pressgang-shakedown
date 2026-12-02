/**
 * Requests that development tools and preview hosts inject into pages they
 * serve. They are never the site's: they differ between environments, add
 * their own markup to screenshots, and fail accessibility rules the theme
 * can't fix. So they are blocked in every browser mode, always, and every
 * block is disclosed. (A site's own third parties, such as consent managers,
 * analytics and chat, are a project decision and are not on this list.)
 */

export const TOOLING_INJECTIONS = Object.freeze([
  { name: 'Herd Studio', where: '/herd-studio/', match: u => u.pathname.startsWith('/herd-studio/') },
  { name: 'Browsersync', where: '/browser-sync/', match: u => u.pathname.startsWith('/browser-sync/') },
  { name: 'Vite dev client', where: '/@vite/', match: u => u.pathname.startsWith('/@vite/') },
  { name: 'LiveReload', where: 'livereload.js, port 35729', match: u => /(^|\/)livereload\.js$/.test(u.pathname) || u.port === '35729' },
  { name: 'webpack hot reload', where: '/__webpack_hmr, *.hot-update.*', match: u => u.pathname === '/__webpack_hmr' || /\.hot-update\.(?:js|json)$/.test(u.pathname) },
  { name: 'Netlify preview HUD', where: '/.netlify/scripts/', match: u => u.pathname.startsWith('/.netlify/scripts/') },
  { name: 'Vercel toolbar', where: 'vercel.live', match: u => u.hostname === 'vercel.live' },
]);

/**
 * The name of the tooling injection a URL belongs to, if any.
 *
 * @param {string} url
 * @returns {string|undefined}
 */
export function injectionFor(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return undefined; }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) return undefined;
  return TOOLING_INJECTIONS.find(injection => injection.match(parsed))?.name;
}

/** One line per blocked tool, for the CLI and reports. */
export function describeInjections() {
  return TOOLING_INJECTIONS.map(injection => `${injection.name} (${injection.where})`);
}

/**
 * Block tooling injections in a browser context, recording each block as
 * `<name>: <url>`. Registered before any other routing so nothing else fetches
 * them first.
 *
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string[]} blocked
 */
export async function blockInjections(context, blocked) {
  await context.route(url => injectionFor(url.href) !== undefined, route => {
    blocked.push(`${injectionFor(route.request().url())}: ${route.request().url()}`);
    return route.abort('blockedbyclient');
  });
  await context.routeWebSocket(url => injectionFor(url.href) !== undefined, socket => {
    blocked.push(`${injectionFor(socket.url())}: ${socket.url()}`);
    return socket.close();
  });
}

/**
 * Totals per tool, for summaries.
 *
 * @param {string[]} blocked Entries as recorded by blockInjections.
 * @returns {Object<string, number>}
 */
export function countInjections(blocked) {
  const counts = {};
  for (const entry of blocked) {
    const name = TOOLING_INJECTIONS.find(injection => entry.startsWith(`${injection.name}: `))?.name;
    if (name) counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

const INJECTION_KEYS = ['hideSelectors'];

/**
 * Normalise `shakedown.config.json` `injections`. `hideSelectors` names markup
 * the site renders itself but the project has decided not to test, such as a
 * consent banner from a WordPress plugin. A mistyped key throws, as with
 * `ignore` and `visual`, so a policy can't silently do nothing.
 *
 * @param {object} [raw]
 * @returns {{hideSelectors: string[]}}
 */
export function normaliseInjections(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('injections must be an object');
  const unknown = Object.keys(raw).filter(key => !INJECTION_KEYS.includes(key));
  if (unknown.length) throw new Error(`Unknown injections key(s): ${unknown.join(', ')}. Expected: ${INJECTION_KEYS.join(', ')}`);
  const hideSelectors = raw.hideSelectors ?? [];
  if (!Array.isArray(hideSelectors) || hideSelectors.some(s => typeof s !== 'string' || !s.trim() || /[{}]/.test(s))) {
    throw new Error('injections.hideSelectors must be an array of CSS selectors');
  }
  return { hideSelectors };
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
