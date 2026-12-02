/**
 * Shared browser setup for the passes: development-tool and preview-host
 * injections are blocked (lib/injections.mjs), and each block is recorded as a
 * `blocked-injection` annotation so the Trial Report can disclose it.
 */
import { test as base } from '@playwright/test';
import { blockInjections } from '../lib/injections.mjs';

export { expect } from '@playwright/test';

export const test = base.extend({
  context: async ({ context }, use, testInfo) => {
    const blocked = [];
    await blockInjections(context, blocked);
    await use(context);
    for (const entry of blocked) testInfo.annotations.push({ type: 'blocked-injection', description: entry });
  },
});
