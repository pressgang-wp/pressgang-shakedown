import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from '@playwright/test';
import { blockInjections, hideElements, normaliseInjections, countInjections } from '../../lib/injections.mjs';
import { accessibilityFindings, watchIntegrity } from '../../lib/health.mjs';

const PAGE = `<!doctype html><html lang="en"><head><title>Injections fixture</title>
<script src="https://cdn.cookielaw.org/scripttemplates/otSDKStub.js"></script>
<script src="https://www.googletagmanager.com/gtm.js?id=GTM-TEST"></script>
<script src="https://widget.intercom.io/widget/test"></script>
<script type="module" src="/herd-studio/loader.js"></script>
</head><body><main><h1>Fixture</h1>
<div id="cmplz-cookiebanner-container"><button aria-label="Consent">Accept all</button></div>
</main></body></html>`;

test('presets block chosen vendors in a real browser and hide their markup from axe', async () => {
  const seen = [];
  const server = createServer((req, res) => { seen.push(req.url); res.setHeader('content-type', 'text/html'); res.end(PAGE); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    const policy = normaliseInjections({ presets: ['consent', 'analytics'] });
    const context = await browser.newContext();
    // Everything not blocked by the policy is refused too, so nothing reaches the network.
    await context.route(url => !url.href.startsWith(origin), route => route.abort('blockedbyclient'));
    const blocked = [];
    await blockInjections(context, blocked, policy);
    await hideElements(context, policy.hideSelectors);
    const page = await context.newPage();
    const integrity = watchIntegrity(page, origin, {}, policy);
    await page.goto(origin + '/', { waitUntil: 'load' });

    assert.deepEqual(countInjections(blocked), { 'OneTrust (consent)': 1, 'Google Tag Manager (analytics)': 1, 'Herd Studio': 1 });
    assert.ok(!blocked.some(entry => entry.includes('intercom')), 'chat preset was not chosen');
    assert.ok(!seen.includes('/herd-studio/loader.js'), 'blocked same-origin tooling never reaches the server');
    assert.equal(await page.locator('#cmplz-cookiebanner-container').isVisible(), false, 'consent plugin markup is hidden');
    const findings = await accessibilityFindings(page, {}, { exclude: policy.hideSelectors });
    assert.ok(!findings.some(f => f.id === 'label-content-name-mismatch'), 'hidden banner is excluded from axe');
    assert.deepEqual(integrity.filter(f => f.includes('herd-studio')), [], 'our own blocks are not integrity findings');
    await context.close();
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
