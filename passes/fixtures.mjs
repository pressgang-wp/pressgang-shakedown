/**
 * Shared browser setup for the passes (lib/injections.mjs): tooling
 * injections and the project's `injections` policy are blocked, each block
 * recorded as a `blocked-injection` annotation for the Trial Report, and the
 * policy's hidden selectors are hidden on every page.
 */
import { test as base } from '@playwright/test';
import { blockInjections, hideElements } from '../lib/injections.mjs';
import { loadMatrix } from '../lib/matrix-store.mjs';

export { expect } from '@playwright/test';

let policy;
function injections() {
  policy ??= loadMatrix().injections ?? {};
  return policy;
}

export const test = base.extend({
  context: async ({ context }, use, testInfo) => {
    const blocked = [];
    await blockInjections(context, blocked, injections());
    await hideElements(context, injections().hideSelectors ?? []);
    await use(context);
    for (const entry of blocked) testInfo.annotations.push({ type: 'blocked-injection', description: entry });
  },
});
