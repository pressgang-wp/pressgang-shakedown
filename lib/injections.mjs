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
