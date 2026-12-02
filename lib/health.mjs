/** Shared candidate correctness checks used by the derived passes and regression. */
import AxeBuilder from '@axe-core/playwright';
import { ERROR_SIGNATURES, controllerHeaderName, decodePhpSample } from './php-health.mjs';
import { suppressed } from './suppress.mjs';
import { injectionFor } from './injections.mjs';

export function availabilityFindings(route, response, body, ignore = {}, observerRequired = false) {
  const failures = [];
  const status = response.status;
  if (route.expect === 404) {
    if (![301, 302, 303, 307, 308, 404].includes(status)) failures.push(`unknown URL should 404 or redirect away, got ${status}`);
    return failures;
  }
  if (status !== route.expect) failures.push(`expected HTTP ${route.expect}, got ${status}`);
  for (const signature of ERROR_SIGNATURES) {
    if (body.includes(signature) && !suppressed(ignore.errorSignatures, `${signature} on ${route.url}`)) failures.push(`PHP/Twig: ${signature}`);
  }
  if (route.expect === 200 && route.html !== false && !/<title>[^<]+<\/title>/i.test(body)) failures.push('missing <title>');
  const headers = response.headers ?? {};
  if (observerRequired && headers['x-shakedown-php-issues'] === undefined) failures.push('observer did not answer');
  if (route.template && headers['x-shakedown-template'] && route.template !== headers['x-shakedown-template']) failures.push(`template oracle: expected ${route.template}, got ${headers['x-shakedown-template']}`);
  if (route.controller && headers['x-shakedown-controller'] && controllerHeaderName(route.controller) !== headers['x-shakedown-controller']) failures.push(`controller oracle: expected ${controllerHeaderName(route.controller)}, got ${headers['x-shakedown-controller']}`);
  if (headers['x-shakedown-php-issues'] !== undefined && Number(headers['x-shakedown-php-issues']) !== 0) failures.push(`PHP issues: ${headers['x-shakedown-php-issues']} ${decodePhpSample(headers['x-shakedown-php-sample'])}`);
  return failures;
}
export function watchIntegrity(page, baseUrl, ignore = {}, injections = {}) {
  const findings = [];
  const own = url => new URL(url).origin === new URL(baseUrl).origin;
  page.on('pageerror', error => findings.push(`JS exception: ${error.message}`));
  // Injections are blocked on purpose (lib/injections.mjs); the resulting
  // load errors are ours, not the site's.
  page.on('console', msg => {
    if (msg.type() === 'error' && !injectionFor(msg.location()?.url ?? '', injections) && !suppressed(ignore.consoleErrors, msg.text())) findings.push(`console: ${msg.text()}`);
  });
  page.on('response', res => {
    if (res.status() >= 400 && own(res.url()) && !suppressed(ignore.requests, res.url())) findings.push(`request: ${res.status()} ${res.url()}`);
  });
  page.on('requestfailed', req => {
    if (own(req.url()) && !injectionFor(req.url(), injections) && !suppressed(ignore.requests, req.url())) findings.push(`request: ${req.failure()?.errorText} ${req.url()}`);
  });
  return findings;
}
export async function brokenImages(page, { includeLazy = false } = {}) {
  return page.evaluate(includeLazy => Array.from(document.images)
    .filter(img => (img.loading !== 'lazy' || (includeLazy && img.getBoundingClientRect().width > 0)) && img.complete && img.naturalWidth === 0 && !!img.src)
    .map(img => `broken image: ${img.currentSrc || img.src}`), includeLazy);
}
export async function accessibilityFindings(page, ignore = {}, { exclude = [] } = {}) {
  const axe = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('iframe');
  // Elements hidden by injections.hideSelectors are the project's stated exclusions.
  for (const selector of exclude) axe.exclude(selector);
  if (ignore.a11yRules?.length) axe.disableRules(ignore.a11yRules);
  const { violations } = await axe.analyze();
  return violations.map(v => {
    const nodes = v.nodes.map(n => ({
      target: n.target, html: n.html, failureSummary: n.failureSummary,
      checks: Object.fromEntries(['any', 'all', 'none'].map(key => [key, n[key].map(c => ({
        id: c.id, impact: c.impact, message: c.message, data: c.data,
        relatedNodes: c.relatedNodes,
      }))])),
    }));
    // ignore.a11yElements sets aside one rule on matching elements; the rest of
    // the finding, and the rule elsewhere, still count.
    const ignored = nodes.filter(n => suppressed(ignore.a11yElements, `${v.id} on ${[n.target].flat(Infinity).join(' ')}`));
    const kept = nodes.filter(n => !ignored.includes(n));
    return {
      blocking: kept.length > 0 && ['serious', 'critical'].includes(v.impact),
      ...(kept.length ? {} : { suppressed: true }),
      message: `[${v.impact}] ${v.id} × ${kept.length}${ignored.length ? ` (${ignored.length} ignored by ignore.a11yElements)` : ''} — ${v.helpUrl}`,
      id: v.id, impact: v.impact, help: v.help, description: v.description,
      helpUrl: v.helpUrl, tags: v.tags,
      nodes: kept,
      ...(ignored.length ? { ignoredNodes: ignored.map(n => n.target) } : {}),
    };
  });
}
