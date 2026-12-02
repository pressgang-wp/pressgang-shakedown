/**
 * Opt-in presets for a site's own third parties: services the site chose to
 * embed, unlike the development tooling in lib/injections.mjs, which is
 * always blocked. A project turns a preset on in `injections.presets` when it
 * has decided that service is not what a run is testing.
 *
 * Each vendor lists the hosts its scripts load from (the host or any subdomain)
 * and, where its markup can be rendered without those scripts (a WordPress
 * plugin, a server-side include), selectors to hide. Blocking is preferred:
 * without the script there is nothing to hide. Lists cover common vendors, not
 * every one; `blockRequests` and `hideSelectors` fill the gaps per project.
 */

export const INJECTION_PRESETS = Object.freeze({
  consent: {
    label: 'cookie consent managers',
    vendors: [
      { name: 'OneTrust', hosts: ['cookielaw.org', 'onetrust.com', 'cookiepro.com'], selectors: ['#onetrust-consent-sdk'] },
      { name: 'Cookiebot', hosts: ['cookiebot.com'], selectors: ['#CybotCookiebotDialog'] },
      { name: 'CookieYes', hosts: ['cdn-cookieyes.com'], selectors: ['.cky-consent-container', '.cky-overlay', '.cky-btn-revisit-wrapper'] },
      { name: 'Civic Cookie Control', hosts: ['cc.cdn.civiccomputing.com'], selectors: ['#ccc'] },
      { name: 'Termly', hosts: ['app.termly.io'] },
      { name: 'Osano', hosts: ['cmp.osano.com'], selectors: ['.osano-cm-window'] },
      { name: 'iubenda', hosts: ['iubenda.com'], selectors: ['#iubenda-cs-banner'] },
      { name: 'Usercentrics', hosts: ['usercentrics.eu'], selectors: ['#usercentrics-root'] },
      { name: 'Quantcast Choice', hosts: ['cmp.quantcast.com'], selectors: ['.qc-cmp2-container'] },
      { name: 'Didomi', hosts: ['sdk.privacy-center.org'], selectors: ['#didomi-host'] },
      // WordPress plugins render their banner markup from the site itself.
      { name: 'Complianz', selectors: ['#cmplz-cookiebanner-container', '.cmplz-cookiebanner'] },
      { name: 'Cookie Notice', selectors: ['#cookie-notice'] },
      { name: 'CookieYes / GDPR Cookie Consent plugin', selectors: ['#cookie-law-info-bar', '#cliSettingsPopup'] },
      { name: 'Borlabs Cookie', selectors: ['#BorlabsCookieBox'] },
      { name: 'GDPR Cookie Compliance', selectors: ['#moove_gdpr_cookie_info_bar'] },
    ],
  },
  analytics: {
    label: 'analytics and tag managers',
    vendors: [
      { name: 'Google Tag Manager', hosts: ['googletagmanager.com'] },
      { name: 'Google Analytics', hosts: ['google-analytics.com', 'analytics.google.com', 'stats.g.doubleclick.net'] },
      { name: 'Hotjar', hosts: ['hotjar.com', 'hotjar.io'] },
      { name: 'Microsoft Clarity', hosts: ['clarity.ms'] },
      { name: 'Meta Pixel', hosts: ['connect.facebook.net'] },
      { name: 'LinkedIn Insight', hosts: ['snap.licdn.com', 'px.ads.linkedin.com'] },
      { name: 'HubSpot tracking', hosts: ['js.hs-scripts.com', 'js.hs-analytics.net', 'js.hs-banner.com'] },
      { name: 'Matomo', hosts: ['matomo.cloud'], paths: ['/matomo.js', '/piwik.js'] },
      { name: 'Cloudflare Web Analytics', hosts: ['static.cloudflareinsights.com'] },
      { name: 'Plausible', hosts: ['plausible.io'] },
      { name: 'Fathom', hosts: ['cdn.usefathom.com'] },
      { name: 'Microsoft Advertising', hosts: ['bat.bing.com'] },
      { name: 'X (Twitter) ads', hosts: ['static.ads-twitter.com'] },
      { name: 'TikTok Pixel', hosts: ['analytics.tiktok.com'] },
    ],
  },
  chat: {
    label: 'chat and support widgets',
    vendors: [
      { name: 'Intercom', hosts: ['widget.intercom.io', 'js.intercomcdn.com'], selectors: ['#intercom-container', '.intercom-lightweight-app'] },
      { name: 'HubSpot chat', hosts: ['js.usemessages.com'], selectors: ['#hubspot-messages-iframe-container'] },
      { name: 'Drift', hosts: ['js.driftt.com'] },
      { name: 'Tawk.to', hosts: ['embed.tawk.to'] },
      { name: 'Zendesk', hosts: ['static.zdassets.com'] },
      { name: 'Crisp', hosts: ['client.crisp.chat'], selectors: ['.crisp-client'] },
      { name: 'LiveChat', hosts: ['cdn.livechatinc.com'], selectors: ['#chat-widget-container'] },
      { name: 'Tidio', hosts: ['code.tidio.co'], selectors: ['#tidio-chat'] },
      // Hidden, not blocked: blocking reCAPTCHA would change how forms render.
      { name: 'reCAPTCHA badge', selectors: ['.grecaptcha-badge'] },
    ],
  },
  overlays: {
    label: 'accessibility overlays',
    warning: 'Accessibility overlays rewrite the page and can hide or create accessibility findings; results without them describe the site as built.',
    vendors: [
      { name: 'UserWay', hosts: ['userway.org'] },
      { name: 'accessiBe', hosts: ['acsbapp.com', 'acsbap.com'] },
      { name: 'EqualWeb', hosts: ['equalweb.com'] },
      { name: 'AudioEye', hosts: ['audioeye.com'] },
    ],
  },
});

export const PRESET_NAMES = Object.freeze(Object.keys(INJECTION_PRESETS));

/**
 * The vendor whose scripts a URL loads, among the given presets.
 *
 * @param {URL} url
 * @param {string[]} presets
 * @returns {{preset: string, vendor: string}|undefined}
 */
export function presetVendorFor(url, presets) {
  for (const preset of presets) {
    for (const vendor of INJECTION_PRESETS[preset].vendors) {
      const host = (vendor.hosts ?? []).some(h => url.hostname === h || url.hostname.endsWith(`.${h}`));
      const path = (vendor.paths ?? []).some(p => url.pathname.endsWith(p));
      if (host || path) return { preset, vendor: vendor.name };
    }
  }
  return undefined;
}

/**
 * Selectors the given presets hide.
 *
 * @param {string[]} presets
 * @returns {string[]}
 */
export function presetSelectors(presets) {
  return presets.flatMap(preset => INJECTION_PRESETS[preset].vendors.flatMap(vendor => vendor.selectors ?? []));
}
