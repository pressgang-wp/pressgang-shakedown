import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MAX_DIFF_PIXEL_RATIO, describeVisual, normaliseVisual, snapshotName, visualPolicyFor } from '../../lib/visual.mjs';

test('the default policy is desktop only, the strict threshold and no masks', () => {
  const visual = normaliseVisual();
  assert.deepEqual(visual.viewports, [{ name: 'desktop', width: 1280, height: 900 }]);
  assert.equal(visual.maxDiffPixelRatio, DEFAULT_MAX_DIFF_PIXEL_RATIO);
  assert.deepEqual(visualPolicyFor(visual, 'https://site.test/'), { mask: ['time', 'iframe'], maxDiffPixelRatio: 0.001 });
});

test('viewports mix presets and custom sizes, in the order given', () => {
  const visual = normaliseVisual({ viewports: ['mobile', { name: 'wide', width: 1536, height: 960 }, 'desktop'] });
  assert.deepEqual(visual.viewports.map(v => [v.name, v.width]), [['mobile', 390], ['wide', 1536], ['desktop', 1280]]);
});

test('route policies match exact path and query, adding masks and replacing the threshold', () => {
  const visual = normaliseVisual({
    mask: ['.carousel'],
    maxDiffPixelRatio: 0.002,
    routes: { '/about/': { mask: ['.map'], maxDiffPixelRatio: 0.01 }, '/?s=term': { mask: ['.count'] } },
  });
  assert.deepEqual(visualPolicyFor(visual, 'https://site.test/about/'), { mask: ['time', 'iframe', '.carousel', '.map'], maxDiffPixelRatio: 0.01 });
  assert.deepEqual(visualPolicyFor(visual, 'https://site.test/?s=term'), { mask: ['time', 'iframe', '.carousel', '.count'], maxDiffPixelRatio: 0.002 });
  assert.deepEqual(visualPolicyFor(visual, 'https://site.test/about/team/'), { mask: ['time', 'iframe', '.carousel'], maxDiffPixelRatio: 0.002 });
});

test('mistyped or invalid policy fails loudly', () => {
  assert.throws(() => normaliseVisual({ masks: ['.x'] }), /Unknown visual key\(s\): masks/);
  assert.throws(() => normaliseVisual({ routes: { '/x/': { threshold: 1 } } }), /Unknown visual.routes\["\/x\/"\] key/);
  assert.throws(() => normaliseVisual({ routes: { 'about': {} } }), /beginning "\/"/);
  assert.throws(() => normaliseVisual({ viewports: ['phablet'] }), /Viewports must be unique known names/);
  assert.throws(() => normaliseVisual({ viewports: ['desktop', 'desktop'] }), /unique/);
  assert.throws(() => normaliseVisual({ viewports: [{ name: 'wide', width: 1536 }] }), /integer width and height/);
  assert.throws(() => normaliseVisual({ maxDiffPixelRatio: 2 }), /from 0 to 1/);
  assert.throws(() => normaliseVisual({ mask: '.x' }), /array of CSS selectors/);
});

test('snapshot names include the query and viewport, so routes cannot collide', () => {
  assert.equal(snapshotName({ kind: 'home', url: 'https://site.test/' }, 'desktop'), 'home--home--desktop.png');
  assert.equal(snapshotName({ kind: 'search', url: 'https://site.test/?s=test' }, 'mobile'), 'search--home--s-test--mobile.png');
  assert.equal(snapshotName({ kind: 'template:grid-page', url: 'https://site.test/about/grid-page/' }, 'tablet'), 'template-grid-page--about-grid-page--tablet.png');
  assert.notEqual(
    snapshotName({ kind: 'archive:post', url: 'https://site.test/news/?paged=2' }, 'desktop'),
    snapshotName({ kind: 'archive:post', url: 'https://site.test/news/' }, 'desktop'),
  );
});

test('the policy is described for disclosure', () => {
  const lines = describeVisual(normaliseVisual({ mask: ['.carousel'], routes: { '/about/': { maxDiffPixelRatio: 0.01 } } }));
  assert.deepEqual(lines, ['viewports desktop 1280×900', 'maxDiffPixelRatio 0.001', 'masked everywhere: .carousel', '/about/: maxDiffPixelRatio 0.01']);
});
