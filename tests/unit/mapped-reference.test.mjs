import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { referenceDefinition, regressionOptions, pairedPlan, classifyRoute, focusRoutes } from '../../lib/regression-plan.mjs';
import { serveDirectory, resolveStaticPath } from '../../lib/static-reference.mjs';
import { diffRatio } from '../../lib/screenshot-diff.mjs';

const DISCOVERY = 'https://site.test';
const raw = references => ({ references, candidates: { local: 'https://site.test' }, defaultReference: 'design' });

test('a string reference keeps the old shape', () => {
  assert.deepEqual(referenceDefinition('https://example.org/', 'production'), { origin: 'https://example.org', directory: null, routes: null, maxDiffPixelRatio: 0, ignoreSelectors: [], accept: [] });
});

test('an object reference needs exactly one of origin or directory', () => {
  assert.throws(() => referenceDefinition({}, 'design'), /exactly one of origin or directory/);
  assert.throws(() => referenceDefinition({ origin: 'https://a.test', directory: 'x' }, 'design'), /exactly one/);
  assert.throws(() => referenceDefinition({ origin: 'https://a.test', route: {} }, 'design'), /Unknown|unknown|key/);
});

test('directories resolve against the config directory', () => {
  assert.equal(referenceDefinition({ directory: '../patterns/public' }, 'design', { configDir: '/srv/site/tests' }).directory, '/srv/site/patterns/public');
});

test('route maps need exact local paths and a tolerance from 0 to 1', () => {
  for (const bad of [{ 'about/': '/a/' }, { '/about/': '//evil.test/' }, { '/about/#top': '/a/' }]) {
    assert.throws(() => referenceDefinition({ directory: 'x', routes: bad }, 'design'), /exact, safe local paths/);
  }
  assert.throws(() => referenceDefinition({ directory: 'x', routes: {} }, 'design'), /at least one/);
  assert.throws(() => referenceDefinition({ directory: 'x', maxDiffPixelRatio: 2 }, 'design'), /0 to 1/);
});

test('regression options carry the map, source, tolerance and per-reference policies', () => {
  const options = regressionOptions({ ...raw({ design: { directory: '/lib/patterns', routes: { '/': '/T01-home/' }, maxDiffPixelRatio: 0.02, accept: ['images on '], ignoreSelectors: ['.carousel'] } }), accept: ['title'], ignoreSelectors: ['.cookie'] }, DISCOVERY, {}, { configDir: '/x' });
  assert.equal(options.reference, null);
  assert.deepEqual(options.referenceSource, { type: 'directory', path: '/lib/patterns' });
  assert.deepEqual(options.routeMap, { '/': '/T01-home/' });
  assert.equal(options.maxDiffPixelRatio, 0.02);
  assert.deepEqual(options.accept, ['title', 'images on ']);
  assert.deepEqual(options.ignoreSelectors, ['.cookie', '.carousel']);
});

test('extension references join configured ones, and a name clash is an error', () => {
  const options = regressionOptions(raw({ production: 'https://example.org' }), DISCOVERY, {}, { extensionReferences: { design: { origin: 'https://patterns.example.org' } } });
  assert.equal(options.reference, 'https://patterns.example.org');
  assert.throws(() => regressionOptions(raw({ design: 'https://example.org' }), DISCOVERY, {}, { extensionReferences: { design: 'https://other.example.org' } }), /clashes/);
});

function mappedOptions() {
  const options = regressionOptions(raw({ design: { origin: 'http://127.0.0.1:9', routes: { '/': '/T01-home/', '/about/': '/T02-standard/', '/new/': '/T03/' } } }), DISCOVERY);
  return options;
}

test('a route map is the plan: mapped pairs keep oracle metadata, unmapped routes are disclosed', () => {
  const matrix = { routes: [{ url: 'https://site.test/', kind: 'front-page', expect: 200 }, { url: 'https://site.test/about/', kind: 'page', expect: 200, template: 'page.php' }, { url: 'https://site.test/news/', kind: 'archive', expect: 200 }] };
  const plan = pairedPlan(matrix, mappedOptions(), 'capstan');
  assert.deepEqual(plan.routes.map(r => [r.path, r.referenceUrl, r.candidateUrl, r.kind]), [
    ['/', 'http://127.0.0.1:9/T01-home/', 'https://site.test/', 'front-page'],
    ['/about/', 'http://127.0.0.1:9/T02-standard/', 'https://site.test/about/', 'page'],
    ['/new/', 'http://127.0.0.1:9/T03/', 'https://site.test/new/', 'mapped'],
  ]);
  assert.equal(plan.routes[1].template, 'page.php');
  assert.deepEqual(plan.excluded.map(r => [r.url, r.reason]), [['https://site.test/news/', 'not in the reference route map']]);
});

test('a mapped pair can expect a 404, for a designed not-found page', () => {
  const options = regressionOptions(raw({ design: { origin: 'http://127.0.0.1:9', routes: { '/shakedown-404-probe': { path: '/T00-404-error/', expect: 404 }, '/about/': { path: '/T02-standard/' } } } }), DISCOVERY);
  const plan = pairedPlan({ routes: [{ url: 'https://site.test/about/', kind: 'page', expect: 200, template: 'page.php' }] }, options, 'capstan');
  assert.deepEqual(plan.routes.map(r => [r.path, r.referenceUrl, r.kind, r.expect]), [
    ['/shakedown-404-probe', 'http://127.0.0.1:9/T00-404-error/', 'mapped', 404],
    ['/about/', 'http://127.0.0.1:9/T02-standard/', 'page', 200],
  ]);
  assert.equal(plan.routes[1].template, 'page.php');
  const route = plan.routes[0];
  assert.equal(classifyRoute(route, { status: 200, finalPath: '/T00-404-error/' }, { status: 404, finalPath: '/shakedown-404-probe' }), 'matched');
});

test('a route map target object needs a safe path and an expect of 200 or 404', () => {
  for (const bad of [{ '/x/': { path: '//evil.test/' } }, { '/x/': {} }]) {
    assert.throws(() => referenceDefinition({ directory: 'x', routes: bad }, 'design'), /exact, safe local paths/);
  }
  assert.throws(() => referenceDefinition({ directory: 'x', routes: { '/x/': { path: '/a/', expect: 500 } } }, 'design'), /200 or 404/);
  assert.throws(() => referenceDefinition({ directory: 'x', routes: { '/x/': { path: '/a/', status: 404 } } }, 'design'), /Unknown|unknown|key/);
  assert.throws(() => referenceDefinition({ directory: 'x', routes: { '/x/': ['/a/'] } }, 'design'), /reference path or/);
});

test('--routes can narrow a route map but not go beyond it', () => {
  const plan = pairedPlan({ routes: [] }, { ...mappedOptions(), routes: ['/about/'] }, 'capstan');
  focusRoutes(plan, { inventory: [] });
  assert.deepEqual(plan.routes.map(r => r.path), ['/about/']);
  const outside = pairedPlan({ routes: [] }, { ...mappedOptions(), routes: ['/elsewhere/'] }, 'capstan');
  assert.throws(() => focusRoutes(outside, { inventory: [] }), /not in the reference route map/);
});

test('a mapped pair matches when each side ends at its own expected path', () => {
  const route = { path: '/about/', referencePath: '/T02-standard/', expect: 200 };
  const side = finalPath => ({ status: 200, finalPath, html: true });
  assert.equal(classifyRoute(route, side('/T02-standard/'), side('/about/')), 'matched');
  assert.equal(classifyRoute(route, side('/T01-home/'), side('/about/')), 'unmatched');
  assert.equal(classifyRoute(route, side('/T02-standard/'), side('/elsewhere/')), 'unmatched');
});

test('diffRatio recomputes the share from Playwright\'s pixel count', () => {
  assert.equal(diffRatio('\u001b[31m1500 pixels (ratio 0.01 of all image pixels) are different.\u001b[39m', 1280 * 900), 1500 / (1280 * 900));
  assert.equal(diffRatio('Expected an image 1280px by 900px, received 1280px by 950px.', 1280 * 900), undefined);
});

test('the static reference serves files, index pages and slash redirects, and nothing else', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shakedown-static-'));
  const outside = mkdtempSync(join(tmpdir(), 'shakedown-outside-'));
  try {
    mkdirSync(join(root, 'T01-home'));
    writeFileSync(join(root, 'T01-home', 'index.html'), '<h1>Home</h1>');
    writeFileSync(join(root, 'site.css'), 'body{}');
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    symlinkSync(outside, join(root, 'escape'));
    assert.equal(resolveStaticPath(join(root), '/../secret.txt'), null);

    const server = await serveDirectory(root);
    try {
      const get = (path, init) => fetch(server.origin + path, { redirect: 'manual', ...init });
      const page = await get('/T01-home/');
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type'), /text\/html/);
      assert.equal(await page.text(), '<h1>Home</h1>');
      const redirect = await get('/T01-home?x=1');
      assert.equal(redirect.status, 301);
      assert.equal(redirect.headers.get('location'), '/T01-home/?x=1');
      assert.match((await get('/site.css')).headers.get('content-type'), /text\/css/);
      assert.equal((await get('/missing/')).status, 404);
      assert.equal((await get('/%2e%2e/%2e%2e/etc/passwd')).status, 404);
      assert.equal((await get('/escape/secret.txt')).status, 404);
      assert.equal((await get('/', { method: 'POST' })).status, 405);
      assert.equal((await get('/')).status, 404, 'a directory without index.html is not listed');
    } finally { await server.close(); }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
