import { test } from 'node:test';
import assert from 'node:assert/strict';
import { injectionFor, countInjections, describeInjections, TOOLING_INJECTIONS } from '../../lib/injections.mjs';

test('known tooling injections are recognised by path, host or port', () => {
  const cases = {
    'https://insert-study.test/herd-studio/loader.js': 'Herd Studio',
    'http://localhost:3000/browser-sync/browser-sync-client.js?v=3.0.2': 'Browsersync',
    'ws://localhost:3000/browser-sync/socket.io/?EIO=4&transport=websocket': 'Browsersync',
    'http://localhost:5173/@vite/client': 'Vite dev client',
    'http://localhost:35729/livereload.js?snipver=1': 'LiveReload',
    'http://localhost:8080/__webpack_hmr': 'webpack hot reload',
    'http://localhost:8080/main.4f2a.hot-update.json': 'webpack hot reload',
    'https://insert.bteam.co/.netlify/scripts/hud?variant=public': 'Netlify preview HUD',
    'https://vercel.live/_next-live/feedback/feedback.js': 'Vercel toolbar',
  };
  for (const [url, name] of Object.entries(cases)) assert.equal(injectionFor(url), name, url);
});

test('the site\'s own files and third parties are left alone', () => {
  for (const url of [
    'https://insert-study.test/assets/js/app.bundle.js',
    'https://insert-study.test/about/herd-studio-guide/',
    'https://unpkg.com/flickity@2/dist/flickity.pkgd.min.js',
    'https://cdn.cookielaw.org/scripttemplates/otSDKStub.js',
    'https://www.googletagmanager.com/gtm.js?id=GTM-X',
    'https://insert-study.test/.netlify/functions/form',
    'data:image/png;base64,AAAA',
    'not a url',
  ]) assert.equal(injectionFor(url), undefined, url);
});

test('blocks are counted per tool and the policy is describable', () => {
  assert.deepEqual(countInjections(['Herd Studio: https://a.test/herd-studio/loader.js', 'Herd Studio: https://a.test/herd-studio/app.js', 'GET https://a.test/x', 'Vercel toolbar: https://vercel.live/x']), { 'Herd Studio': 2, 'Vercel toolbar': 1 });
  assert.deepEqual(countInjections(['GET https://a.test/x', 'WebSocket wss://a.test/', 'transport https://a.test/y: timeout', 'OneTrust (consent): https://cdn.cookielaw.org/x.js']), { 'OneTrust (consent)': 1 });
  assert.equal(describeInjections().length, 1);
  assert.match(describeInjections()[0], /^blocking development tooling: Herd Studio \(\/herd-studio\/\), /);
  assert.equal(TOOLING_INJECTIONS.length, 7);
});

test('hideSelectors are validated and become one rule per selector', async () => {
  const { normaliseInjections, hidingStylesheet } = await import('../../lib/injections.mjs');
  assert.deepEqual(normaliseInjections(), { presets: [], blockRequests: [], hideSelectors: [] });
  assert.deepEqual(normaliseInjections({ hideSelectors: ['#cmplz-cookiebanner-container', '.cky-consent-container'] }).hideSelectors, ['#cmplz-cookiebanner-container', '.cky-consent-container']);
  assert.throws(() => normaliseInjections({ hide: ['#x'] }), /Unknown injections key/);
  assert.throws(() => normaliseInjections({ hideSelectors: '#x' }), /array of CSS selectors/);
  assert.throws(() => normaliseInjections({ hideSelectors: ['#x { color: red }'] }), /array of CSS selectors/);
  assert.equal(hidingStylesheet(['#a', '.b']), '#a { display: none !important; }\n.b { display: none !important; }');
});

test('presets block their vendors only when chosen, and hide their markup', async () => {
  const { normaliseInjections, injectionFor, describeInjections, injectionWarnings } = await import('../../lib/injections.mjs');
  const policy = normaliseInjections({ presets: ['consent', 'analytics'], blockRequests: ['/wp-content/plugins/some-widget/'], hideSelectors: ['#own-banner'] });
  assert.equal(injectionFor('https://cdn.cookielaw.org/scripttemplates/otSDKStub.js', policy), 'OneTrust (consent)');
  assert.equal(injectionFor('https://geolocation.onetrust.com/cookieconsentpub/v1/geo/location', policy), 'OneTrust (consent)');
  assert.equal(injectionFor('https://www.googletagmanager.com/gtm.js?id=GTM-X', policy), 'Google Tag Manager (analytics)');
  assert.equal(injectionFor('https://insert-study.test/js/matomo.js', policy), 'Matomo (analytics)');
  assert.equal(injectionFor('https://site.test/wp-content/plugins/some-widget/app.js', policy), 'blockRequests');
  assert.equal(injectionFor('https://insert-study.test/herd-studio/loader.js', policy), 'Herd Studio');
  assert.equal(injectionFor('https://widget.intercom.io/widget/abc', policy), undefined, 'chat preset not chosen');
  assert.equal(injectionFor('https://notcookielaw.org/x.js', policy), undefined, 'hosts match whole labels only');
  assert.equal(injectionFor('https://www.googletagmanager.com/gtm.js'), undefined, 'no policy, no preset blocking');
  assert.ok(policy.hideSelectors.includes('#own-banner'));
  assert.ok(policy.hideSelectors.includes('#onetrust-consent-sdk'));
  assert.ok(policy.hideSelectors.includes('#cmplz-cookiebanner-container'));
  assert.deepEqual(describeInjections(policy).map(line => line.split(':')[0]), ['blocking development tooling', 'blocking consent preset, cookie consent managers', 'blocking analytics preset, analytics and tag managers', 'blocking requests matching']);
  assert.deepEqual(injectionWarnings(policy), []);
  assert.match(injectionWarnings(normaliseInjections({ presets: ['overlays'] }))[0], /rewrite the page/);
  assert.throws(() => normaliseInjections({ presets: ['cookies'] }), /presets must name presets from: consent, analytics, chat, overlays/);
  assert.throws(() => normaliseInjections({ blockRequests: ['js'] }), /at least 4 characters/);
});
