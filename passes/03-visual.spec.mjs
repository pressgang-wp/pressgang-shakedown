import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { browsableRoutes } from '../lib/matrix.mjs';
import { loadMatrix } from '../lib/matrix-store.mjs';
import { settlePage } from '../lib/regression-browser.mjs';
import { normaliseVisual, snapshotName, visualPolicyFor } from '../lib/visual.mjs';

/**
 * Pass 03 — visual regression.
 *
 * Full-page screenshots of every 200 route, at each configured viewport,
 * against baselines committed in the workspace (`tests/__screenshots__/`,
 * per-platform). Viewports, masks and thresholds come from the `visual` policy
 * (lib/visual.mjs), carried in the matrix and disclosed in the Trial Report.
 * Deterministic
 * fixtures (seeded values, pinned dates) are what make these stable —
 * a diff should mean the THEME changed, not the content.
 *
 * Baselines are only ever written on purpose. `playwright.config.mjs` pins
 * `updateSnapshots: 'none'`, so a route with no baseline FAILS rather than
 * quietly acquiring one from whatever happened to render — Playwright's
 * default ('missing') would mint it, fail once, then pass on the retry,
 * which in attached mode bakes that day's live content into the theme's
 * committed baselines. Writing requires `--update-snapshots`, which the CLI
 * permits only in sandbox mode.
 *
 * First run: no baselines exist at all — the pass skips with a pointer to
 * `shakedown sandbox --update-snapshots`, so a theme that hasn't adopted the
 * visual pass isn't red for a decision it hasn't made. Once ANY baseline
 * exists the pass is live, and a route missing its own baseline is a real
 * failure: either it is a new route needing a deliberate baseline, or a
 * committed one has gone missing.
 *
 * `<time>` and `<iframe>` elements are always masked: third-party embeds
 * render live content, and sample content created by WP core
 * install carries the install date.
 */
const matrix = loadMatrix();
const workspace = process.env.SHAKEDOWN_WORKSPACE ?? process.cwd();
const hasBaselines = existsSync(join(workspace, 'tests', '__screenshots__'));
// Matrices written before the visual policy existed carry none: use the defaults.
const visual = matrix.visual ?? normaliseVisual();

for (const route of browsableRoutes(matrix)) {
  const policy = visualPolicyFor(visual, route.url);

  for (const viewport of visual.viewports) {
    test(`03 ${route.kind} ${route.url} @${viewport.name}`, async ({ page }) => {
      // 'none' is the configured default, so this reads as "no baselines at all,
      // and nobody asked us to create any". Passing --update-snapshots overrides
      // it, which is what lets the very first baseline run get past this skip.
      test.skip(!hasBaselines && test.info().config.updateSnapshots === 'none',
        'No visual baselines yet — create them with: shakedown sandbox --update-snapshots');

      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto(route.url, { waitUntil: 'load' });
      // Fonts settle when they can; a stalled third-party font can't hold the run.
      await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 1500))]));
      // Scroll through once so lazy images load before the full-page capture,
      // then return to the top (shared with regression captures).
      await settlePage(page);

      await expect(page).toHaveScreenshot(snapshotName(route, viewport.name), {
        fullPage: true,
        animations: 'disabled',
        mask: policy.mask.map(selector => page.locator(selector)),
        maxDiffPixelRatio: policy.maxDiffPixelRatio,
      });
    });
  }
}
