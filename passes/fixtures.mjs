/**
 * Shared browser setup for the passes (lib/injections.mjs): development-tool
 * and preview-host injections are blocked, each block recorded as a
 * `blocked-injection` annotation for the Trial Report, and elements named in
 * `injections.hideSelectors` are hidden on every page.
 */
import { test as base } from '@playwright/test';
import { blockInjections, hideElements } from '../lib/injections.mjs';
import { loadMatrix } from '../lib/matrix-store.mjs';

export { expect } from '@playwright/test';

let hidden;
function hideSelectors() {
  hidden ??= loadMatrix().injections?.hideSelectors ?? [];
  return hidden;
}

export const test = base.extend({
  context: async ({ context }, use, testInfo) => {
    const blocked = [];
    await blockInjections(context, blocked);
    await hideElements(context, hideSelectors());
    await use(context);
    for (const entry of blocked) testInfo.annotations.push({ type: 'blocked-injection', description: entry });
  },
});
