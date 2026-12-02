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
  assert.equal(describeInjections().length, TOOLING_INJECTIONS.length);
  assert.match(describeInjections()[0], /^Herd Studio \(\/herd-studio\/\)$/);
});

test('hideSelectors are validated and become one rule per selector', async () => {
  const { normaliseInjections, hidingStylesheet } = await import('../../lib/injections.mjs');
  assert.deepEqual(normaliseInjections(), { hideSelectors: [] });
  assert.deepEqual(normaliseInjections({ hideSelectors: ['#cmplz-cookiebanner-container', '.cky-consent-container'] }).hideSelectors, ['#cmplz-cookiebanner-container', '.cky-consent-container']);
  assert.throws(() => normaliseInjections({ hide: ['#x'] }), /Unknown injections key/);
  assert.throws(() => normaliseInjections({ hideSelectors: '#x' }), /array of CSS selectors/);
  assert.throws(() => normaliseInjections({ hideSelectors: ['#x { color: red }'] }), /array of CSS selectors/);
  assert.equal(hidingStylesheet(['#a', '.b']), '#a { display: none !important; }\n.b { display: none !important; }');
});
