/**
 * Sandbox engine: a throwaway WordPress with an isolated SQLite database —
 * WP's answer to Laravel's in-memory RefreshDatabase testing.
 *
 * Assembly (all in a temp dir, deleted after the run):
 *  - WordPress core, themes, plugins and mu-plugins are SYMLINKED read-only
 *    from the real project — the sandbox runs your actual code;
 *  - wp-config.php, the uploads dir, and the SQLite database are the
 *    sandbox's own — the real site's MySQL and uploads are never touched;
 *  - the SQLite Database Integration plugin (cached under ~/.cache) provides
 *    the db.php drop-in;
 *  - `wp core install` creates a fresh site, the project's child theme is
 *    activated, permalinks set, and `wp server` serves it on a local port.
 *
 * Nothing persists: fixtures, uploads, options — all evaporate with the
 * temp dir. This is the only shakedown engine allowed to write to a
 * database, because the database is disposable by construction.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir, homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The SQLite drop-in is PINNED, and its archive verified against a known digest.
 *
 * `latest-stable` meant two machines could assemble sandboxes on two different
 * database layers, and an upstream release could change rendering — or break
 * boot outright — with no change on our side. That is precisely the ambient
 * variation the determinism rule exists to exclude, and it sat underneath every
 * visual baseline. Bump both constants together, deliberately, as with
 * `muster-ref` in the CI workflow.
 */
const SQLITE_PLUGIN_VERSION = '2.2.23';
const SQLITE_PLUGIN_SHA256 = '44be096a14ebcea424b5e4bf764436ec85fb067f74ab47822c4c5346df21591e';

export const DEFAULT_FIXTURE_EPOCH = '2026-01-01T09:00:00+00:00';

const ABSOLUTE_EPOCH_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Exit status for an interrupted run — the conventional 128 + signal number. */
const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143 };

/**
 * A cached drop-in counts as usable only when both files `assemble()` goes on to
 * read are present. The old cache asked merely whether a directory existed.
 *
 * @param {string} pluginDir
 * @returns {boolean}
 */
function sqlitePluginUsable(pluginDir) {
  return existsSync(join(pluginDir, 'db.copy')) && existsSync(join(pluginDir, 'load.php'));
}

/**
 * Fetch (once) and cache the pinned SQLite Database Integration plugin.
 *
 * @returns {string} Path to the cached plugin directory.
 */
function ensureSqlitePlugin() {
  const cache = join(homedir(), '.cache', 'pressgang-shakedown');
  // Keyed by version, so changing the pin invalidates the cache by
  // construction rather than being masked by a stale directory.
  const versioned = join(cache, `sqlite-${SQLITE_PLUGIN_VERSION}`);
  const pluginDir = join(versioned, 'sqlite-database-integration');

  if (sqlitePluginUsable(pluginDir)) {
    return pluginDir;
  }

  // Stage into a sibling directory and rename into place, so a truncated
  // download or an interrupted unzip can never BECOME the cache. The old code
  // extracted straight into the cache and gated on the directory existing, so a
  // failed unzip left a half-extracted plugin that every later run then trusted
  // — unrecoverable without deleting ~/.cache by hand.
  rmSync(versioned, { recursive: true, force: true });
  mkdirSync(cache, { recursive: true });
  const staging = mkdtempSync(join(cache, 'staging-'));

  try {
    const zip = join(staging, 'sqlite.zip');
    // --fail so an HTTP error is an error rather than an HTML page saved as a zip.
    execFileSync('curl', ['-sSL', '--fail', '-o', zip,
      `https://downloads.wordpress.org/plugin/sqlite-database-integration.${SQLITE_PLUGIN_VERSION}.zip`]);

    const digest = createHash('sha256').update(readFileSync(zip)).digest('hex');
    if (digest !== SQLITE_PLUGIN_SHA256) {
      throw new Error(
        `SQLite drop-in ${SQLITE_PLUGIN_VERSION} failed checksum verification.\n` +
        `  expected ${SQLITE_PLUGIN_SHA256}\n  got      ${digest}\n` +
        '  Refusing to build a sandbox on an unverified database layer.'
      );
    }

    execFileSync('unzip', ['-oq', zip, '-d', staging]);
    rmSync(zip);

    if (!sqlitePluginUsable(join(staging, 'sqlite-database-integration'))) {
      throw new Error(`SQLite archive ${SQLITE_PLUGIN_VERSION} did not contain the expected drop-in files.`);
    }

    renameSync(staging, versioned);
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });

    // A concurrent run may have populated the cache while this one was staging;
    // its copy is verified by the same path, so it is just as good.
    if (sqlitePluginUsable(pluginDir)) {
      return pluginDir;
    }

    throw err;
  }

  return pluginDir;
}

/**
 * Symlink an entry from the real project into the sandbox.
 */
function link(from, to) {
  if (existsSync(from) && !existsSync(to)) {
    symlinkSync(from, to);
  }
}

/**
 * Assemble the sandbox filesystem: linked code, owned state.
 *
 * Plugins are strictly allowlisted. The sandbox's job is testing the theme's
 * rendering, not the site's plugin stack — security/caching/SEO plugins add
 * nondeterministic noise (we caught one force-HTTPS-redirecting while
 * nominally inactive). What isn't allowlisted isn't even symlinked in.
 *
 * The temp tree is created by the CALLER and handed in, so ownership is never
 * ambiguous: whatever created it can always destroy it. This function used to
 * mkdtemp its own, which meant a throw partway through (a failed plugin
 * download, an unreadable site path) stranded a directory the caller had never
 * been told about and so could never collect.
 *
 * @param {string} tmp Empty temp directory to assemble into.
 * @param {string} sitePath Real project's WordPress root (contains wp-config.php).
 * @param {array<string>} pluginAllowlist Plugin directory names to make available.
 * @returns {{docroot: string, root: string, subdir: string|null}}
 */
function assemble(tmp, sitePath, pluginAllowlist = [], pathMap = {}) {
  // Subdirectory installs (core in /wp under a parent docroot, as Herd/Valet
  // "wp in subfolder" setups use): mirror the real layout so root-relative
  // asset URLs (/assets/…) resolve. The parent's entries are linked in and
  // the core assembly lands under the same subdirectory name.
  const parent = dirname(sitePath);
  const parentIndex = join(parent, 'index.php');
  const subdir = existsSync(parentIndex) && readFileSync(parentIndex, 'utf8').includes('wp-blog-header')
    ? basename(sitePath)
    : null;

  let docroot = tmp;
  let root = tmp;

  if (subdir) {
    for (const entry of readdirSync(parent)) {
      if (entry === basename(sitePath) || entry.startsWith('.')) {
        continue;
      }
      const from = join(parent, entry);
      if (entry.endsWith('.php')) {
        cpSync(from, join(tmp, entry));
      } else {
        link(from, join(tmp, entry));
      }
    }

    root = join(tmp, subdir);
    mkdirSync(root);
  }

  // Site-specific docroot mappings the real web server provides via rewrites
  // (e.g. BHP serves /assets from patterns/public/assets). Configured per
  // target: sandbox.map = { "assets": "patterns/public/assets" }, paths
  // relative to the real docroot.
  const realDocroot = subdir ? parent : sitePath;
  for (const [urlPath, realRelative] of Object.entries(pathMap)) {
    link(join(realDocroot, realRelative), join(docroot, urlPath));
  }

  // Core: directories are linked read-only, but root-level PHP entry files
  // (index.php, wp-load.php, wp-settings.php…) are COPIED. PHP resolves
  // __DIR__ through symlinks to the real path, so a symlinked wp-load.php
  // sets ABSPATH to the real install and loads the REAL wp-config.php —
  // real database, real plugin stack. Copying keeps ABSPATH inside the
  // sandbox; this is the isolation boundary, not an optimisation.
  for (const entry of readdirSync(sitePath)) {
    if (entry === 'wp-config.php' || entry === 'wp-content' || entry.startsWith('.')) {
      continue;
    }

    const from = join(sitePath, entry);

    if (entry.endsWith('.php')) {
      cpSync(from, join(root, entry));
    } else {
      link(from, join(root, entry));
    }
  }

  // wp-content: own directory; code linked, state owned.
  const content = join(root, 'wp-content');
  mkdirSync(join(content, 'uploads'), { recursive: true });
  mkdirSync(join(root, 'database'));

  for (const dir of ['themes', 'languages']) {
    link(join(sitePath, 'wp-content', dir), join(content, dir));
  }

  // mu-plugins: a real directory with entries linked individually, so the
  // sandbox can add its own helpers without touching the project's dir.
  mkdirSync(join(content, 'mu-plugins'), { recursive: true });
  const realMuPlugins = join(sitePath, 'wp-content', 'mu-plugins');
  if (existsSync(realMuPlugins)) {
    for (const entry of readdirSync(realMuPlugins)) {
      if (!entry.startsWith('.')) {
        link(join(realMuPlugins, entry), join(content, 'mu-plugins', entry));
      }
    }
  }

  // Plugins: allowlist only.
  mkdirSync(join(content, 'plugins'), { recursive: true });
  const realPlugins = join(sitePath, 'wp-content', 'plugins');
  for (const plugin of pluginAllowlist) {
    const from = join(realPlugins, plugin);
    if (existsSync(from)) {
      link(from, join(content, 'plugins', plugin));
    } else {
      console.warn(`⚠ sandbox: allowlisted plugin "${plugin}" not found in ${realPlugins}`);
    }
  }

  // Observer: exposes template/controller/PHP-issue headers per request for
  // the oracle assertions in pass 00. Sandbox-only, like all mu additions.
  cpSync(
    join(dirname(dirname(fileURLToPath(import.meta.url))), 'php', 'observer.php'),
    join(content, 'mu-plugins', 'ab-shakedown-observer.php')
  );

  // Isolation witness: answers /?shakedown_whoami=1 with the paths this
  // WordPress is actually running from, so boot can PROVE the sandbox is
  // decoupled before any test traffic flows.
  writeFileSync(join(content, 'mu-plugins', 'aa-shakedown-sandbox.php'), `<?php
/**
 * Shakedown sandbox witness (sandbox-only; never installed on real sites).
 */
if ( isset( $_GET['shakedown_whoami'] ) ) {
\theader( 'Content-Type: application/json' );
\techo json_encode( [
\t\t'abspath' => ABSPATH,
\t\t'content_dir' => WP_CONTENT_DIR,
\t\t'sqlite' => defined( 'DB_DIR' ) ? DB_DIR : null,
\t] );
\texit;
}
`);

  // SQLite integration: plugin dir + the db.php drop-in built from its template.
  const sqlite = ensureSqlitePlugin();
  cpSync(sqlite, join(content, 'plugins', 'sqlite-database-integration'), { recursive: true });

  const dropIn = readFileSync(join(sqlite, 'db.copy'), 'utf8')
    .replaceAll('{SQLITE_IMPLEMENTATION_FOLDER_PATH}', join(content, 'plugins', 'sqlite-database-integration'))
    .replaceAll('{SQLITE_MAIN_FILE}', join(content, 'plugins', 'sqlite-database-integration', 'load.php'));
  writeFileSync(join(content, 'db.php'), dropIn);

  return { docroot, root, subdir };
}

/**
 * Write the sandbox's own wp-config.php.
 */
function writeConfig(root, url, subdir = null) {
  const siteUrl = subdir ? `${url}/${subdir}` : url;
  writeFileSync(join(root, 'wp-config.php'), `<?php
// Shakedown sandbox — disposable. The real site's configuration is never read.
define( 'DB_NAME', 'shakedown' );
define( 'DB_USER', '' );
define( 'DB_PASSWORD', '' );
define( 'DB_HOST', '' );
define( 'DB_DIR', __DIR__ . '/database' );
define( 'DB_FILE', '.ht.sqlite' );
define( 'WP_CONTENT_DIR', __DIR__ . '/wp-content' );
define( 'WP_CONTENT_URL', '${siteUrl}/wp-content' );
define( 'WP_HOME', '${url}' );
define( 'WP_SITEURL', '${siteUrl}' );
define( 'WP_DEBUG', true );
define( 'WP_DEBUG_LOG', __DIR__ . '/debug.log' );
define( 'WP_DEBUG_DISPLAY', false );
define( 'WP_ENVIRONMENT_TYPE', 'local' );
define( 'DISABLE_WP_CRON', true );
define( 'AUTH_KEY', 'shakedown' );
define( 'SECURE_AUTH_KEY', 'shakedown' );
define( 'LOGGED_IN_KEY', 'shakedown' );
define( 'NONCE_KEY', 'shakedown' );
define( 'AUTH_SALT', 'shakedown' );
define( 'SECURE_AUTH_SALT', 'shakedown' );
define( 'LOGGED_IN_SALT', 'shakedown' );
define( 'NONCE_SALT', 'shakedown' );
$table_prefix = 'wp_';
if ( ! defined( 'ABSPATH' ) ) {
\tdefine( 'ABSPATH', __DIR__ . '/' );
}
require_once ABSPATH . 'wp-settings.php';
`);
}

/**
 * Run WP-CLI against the sandbox.
 */
function wp(root, args) {
  return execFileSync('wp', [...args, `--path=${root}`], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
}

/**
 * Boot a sandbox for a target: assemble, install, activate, serve.
 *
 * @param {{sitePath: string}} target Resolved shakedown target (real project).
 * @param {{port?: number, theme?: string}} options
 * @returns {{baseUrl: string, root: string, stop: () => void}}
 */
export async function bootSandbox(target, options = {}) {
  // An OS-assigned ephemeral port: fixed defaults collide with stale
  // servers from crashed runs, which then answer for a deleted sandbox.
  const port = options.port ?? (await freePort());
  const url = `http://127.0.0.1:${port}`;

  const allowlist = options.plugins ?? target.sandbox?.plugins ?? [];

  // Created before anything that can throw, so every failure path below has a
  // directory to clean up. Boot acquires two things — this tree and, later, a
  // server process — and any throw in between used to leak both.
  const tmp = mkdtempSync(join(tmpdir(), 'shakedown-sandbox-'));
  let server = null;
  let onSignal = null;

  /**
   * Release everything boot has acquired. Idempotent, so it serves as the
   * failure path, the returned stop(), and the signal handler's cleanup.
   */
  const destroy = () => {
    if (onSignal) {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
      onSignal = null;
    }

    if (server?.pid) {
      // A NEGATIVE pid signals the process group. `wp server` launches `php -S`
      // as its own child, so killing `wp` alone leaves the built-in server
      // running and still holding the port — which then answers for a sandbox
      // that has been deleted. detached:true below is what makes the group
      // addressable; without it this whole cleanup is cosmetic.
      try {
        process.kill(-server.pid, 'SIGTERM');
      } catch {
        server.kill(); // already dead, or never got a group of its own
      }
      server = null;
    }

    // Only ever the temp tree — never the real site, whatever the isolation
    // witness may have reported.
    rmSync(tmp, { recursive: true, force: true });
  };

  // A signal bypasses try/finally entirely: measured, Ctrl-C during a run left
  // both the temp tree and the detached server behind — precisely what destroy()
  // exists to prevent, and the likeliest way a developer hits it (aborting a
  // slow suite, or a stalled download during boot). Handled here rather than in
  // the CLI because boot itself takes seconds and this is where the resources
  // are owned; destroy() deregisters, so repeated boots never stack listeners.
  onSignal = (signal) => {
    destroy();
    // Set the status explicitly instead of re-raising: re-raising raced with the
    // normal exit path and reported SUCCESS for an interrupted run.
    process.exit(SIGNAL_EXIT[signal] ?? 1);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    const { docroot, root, subdir } = assemble(tmp, target.sitePath, allowlist, target.sandbox?.map ?? {});
    writeConfig(root, url, subdir);

    wp(root, [
      'core', 'install',
      `--url=${url}`,
      '--title=Shakedown Sandbox',
      '--admin_user=shakedown',
      '--admin_password=shakedown',
      '--admin_email=sandbox@shakedown.test',
      '--skip-email',
    ]);

    const theme = options.theme ?? detectChildTheme(target.sitePath);
    if (theme) {
      wp(root, ['theme', 'activate', theme]);
    }

    for (const plugin of allowlist) {
      if (existsSync(join(root, 'wp-content', 'plugins', plugin))) {
        wp(root, ['plugin', 'activate', plugin]);
      }
    }

    // Clear WordPress's install defaults (Hello world!, Sample Page, the seeded
    // comment) so the sandbox starts from a deterministic empty state — only
    // seeded fixtures exist, and no version-dependent defaults leak into feeds,
    // archives, or menus.
    wp(root, ['site', 'empty', '--yes']);

    wp(root, ['rewrite', 'structure', '/%postname%/', '--hard']);

    server = spawn('wp', ['server', `--host=127.0.0.1`, `--port=${port}`, `--docroot=${docroot}`, `--path=${root}`], {
      stdio: 'ignore',
      // Its own process group, so destroy() can signal `wp` AND the `php -S` it
      // launches. See destroy() above.
      detached: true,
      // The observer reads ignore.phpIssues from the environment (getenv works
      // under `php -S`; $_SERVER does not). It filters at the source because the
      // headers only carry a count plus a few samples — see php/observer.php.
      env: { ...process.env, SHAKEDOWN_IGNORE_PHP: JSON.stringify(target.ignore?.phpIssues ?? []) },
    });

    waitForServer(url);
    assertIsolated(url, docroot);

    return { baseUrl: url, root, theme, stop: destroy };
  } catch (err) {
    // Anything from an unreadable site path to a failed `wp core install` to a
    // server that never answered: release both resources before rethrowing, so
    // a run that fails to boot leaves nothing behind. Repeated failures used to
    // pile up orphaned servers holding ports and temp trees nobody collected.
    destroy();
    throw err;
  }
}

/**
 * Reject a seed or epoch that would let fixtures vary between runs.
 *
 * @param {unknown} seed
 * @param {unknown} epoch
 */
function assertDeterministicInputs(seed, epoch) {
  if (!Number.isInteger(seed)) {
    throw new TypeError('Muster fixture seed must be an integer.');
  }
  if (
    typeof epoch !== 'string' ||
    !ABSOLUTE_EPOCH_PATTERN.test(epoch) ||
    Number.isNaN(Date.parse(epoch))
  ) {
    throw new TypeError('Muster fixture epoch must be a timezone-qualified ISO 8601 datetime.');
  }
}

/**
 * Convention-first baseline seeding: run the theme's OWN Muster seeders
 * (anything under its `muster/` directory) via `wp capstan seed`, so a theme that
 * ships fixtures gets its real content — menus assigned to locations, terms,
 * pages, relationships — exactly as `wp capstan seed` produces on a dev site.
 * The ACF state fixtures (see {@link seedAcfStates}) then layer on top.
 *
 * This is a deliberate no-op — returning false so the caller falls back to
 * deriving everything from acf-json — when the theme ships no Muster classes
 * or Capstan isn't installed to discover them. Out of the box, a theme with no
 * fixtures still gets a fully derived suite; a theme with fixtures gets its own.
 *
 * The same seed and epoch as the ACF state fixtures are passed through, so the
 * theme's own content and the derived states share one fixture clock. Without
 * `--epoch`, a theme Muster with no pinned `defaultEpoch()` would date its
 * content from the machine clock and drift under every visual baseline.
 *
 * @param {{root: string, theme: string|null}} sandbox
 * @param {{seed?: number, epoch?: string}} options Deterministic random and time inputs.
 * @returns {boolean} True when theme seeders ran; false when none were applied.
 */
export function seedThemeMuster(sandbox, { seed = 42, epoch = DEFAULT_FIXTURE_EPOCH } = {}) {
  assertDeterministicInputs(seed, epoch);

  // Seeders live in a top-level `muster/` directory (mapped under autoload-dev).
  const musterDir = join(sandbox.root, 'wp-content', 'themes', sandbox.theme ?? '', 'muster');

  if (!sandbox.theme || !existsSync(musterDir)) {
    return false;
  }

  try {
    // `wp capstan seed` is Capstan's discovery-and-run of the theme's Muster
    // subclasses; probe for it so a missing Capstan degrades to the fallback
    // rather than throwing.
    execFileSync('wp', ['cli', 'has-command', 'capstan seed', `--path=${sandbox.root}`], { stdio: 'ignore' });
  } catch {
    return false;
  }

  execFileSync(
    'wp',
    ['capstan', 'seed', `--seed=${seed}`, `--epoch=${epoch}`, `--path=${sandbox.root}`],
    { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 }
  );

  return true;
}

/**
 * Seed ACF state fixtures (populated + minimal per field group) inside a
 * booted sandbox, via Muster. Only ever called for sandboxes — the isolation
 * witness has already proven the database is throwaway before seeding runs.
 *
 * @param {{root: string, theme: string|null}} sandbox
 * @param {string} musterAutoload Path to Muster's vendor/autoload.php.
 * @param {{seed?: number, epoch?: string}} options Deterministic random and time inputs.
 * @returns {array<{url: string, kind: string, expect: number}>} State routes.
 */
export function seedAcfStates(
  sandbox,
  musterAutoload,
  { seed = 42, epoch = DEFAULT_FIXTURE_EPOCH } = {}
) {
  assertDeterministicInputs(seed, epoch);

  const acfJsonDir = join(sandbox.root, 'wp-content', 'themes', sandbox.theme ?? '', 'acf-json');

  if (!sandbox.theme || !existsSync(acfJsonDir)) {
    return [];
  }

  const script = join(dirname(dirname(new URL(import.meta.url).pathname)), 'bin', 'seed-states.php');
  const out = execFileSync(
    'wp',
    ['eval-file', script, musterAutoload, acfJsonDir, String(seed), epoch, `--path=${sandbox.root}`],
    { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 }
  );

  const start = out.indexOf('{');
  if (start === -1) {
    throw new Error(`seed-states produced no JSON:\n${out.trim().slice(0, 500)}`);
  }

  return JSON.parse(out.slice(start)).routes;
}

/**
 * Run a theme's per-journey seeding scripts before the browser passes.
 *
 * Any `tests/e2e/*.setup.php` is executed in the sandbox with the Muster
 * autoload, seed, and epoch as arguments — so a feature test can arrange a
 * precise, deterministic scenario (typically by seeding a Recipe under a
 * distinct `named()` batch) that its paired `*.spec.mjs` journey then asserts
 * on. A no-op when the theme ships no setups or Muster is absent.
 *
 * @param {{root: string}} sandbox
 * @param {string|null} musterAutoload Path to Muster's vendor/autoload.php.
 * @param {string} workspace Directory whose tests/e2e/ holds the setups.
 * @param {{seed?: number, epoch?: string}} options
 * @returns {number} How many setups ran.
 */
export function seedJourneySetups(sandbox, musterAutoload, workspace, { seed = 42, epoch = DEFAULT_FIXTURE_EPOCH } = {}) {
  const dir = join(workspace, 'tests', 'e2e');

  if (!musterAutoload || !existsSync(dir)) {
    return 0;
  }

  const setups = readdirSync(dir).filter((f) => f.endsWith('.setup.php')).sort();

  for (const file of setups) {
    execFileSync(
      'wp',
      ['eval-file', join(dir, file), musterAutoload, String(seed), epoch, `--path=${sandbox.root}`],
      { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 }
    );
  }

  return setups.length;
}

/**
 * Prove the served WordPress runs from the sandbox before any test traffic:
 * ABSPATH and WP_CONTENT_DIR must point into the temp dir and the database
 * must be the sandbox SQLite. A sandbox that can reach the real site's
 * config/database must never be tested against.
 *
 * Throwing is all this does now — bootSandbox's catch tears the sandbox down,
 * so the "kill everything" half no longer lives in two places (and no longer
 * needs the server handle passed in just to destroy it).
 *
 * @param {string} url
 * @param {string} root
 */
function assertIsolated(url, root) {
  let who = {};

  try {
    who = JSON.parse(execFileSync('curl', ['-s', `${url}/?shakedown_whoami=1`], { encoding: 'utf8' }));
  } catch {
    // fall through to the failure below
  }

  // PHP reports realpaths; on macOS the temp dir arrives via the /var →
  // /private/var symlink, so compare against the resolved root.
  const real = realpathSync(root);
  const inside = (p) => typeof p === 'string' && (p.startsWith(root) || p.startsWith(real));

  // All THREE, as the design rule has always claimed. abspath was collected by
  // the witness and then never asserted, which left the headline guarantee
  // ("core/config resolved inside the sandbox") resting on content_dir alone —
  // and ABSPATH is the one that decides which wp-config.php gets loaded.
  if (!inside(who.abspath) || !inside(who.content_dir) || !inside(who.sqlite)) {
    throw new Error(
      `sandbox isolation check FAILED (got ${JSON.stringify(who)}) — refusing to run tests against a non-isolated WordPress.`
    );
  }
}

/**
 * Ask the OS for a free ephemeral port.
 *
 * @returns {Promise<number>}
 */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

/**
 * The project's child theme: the theme directory whose style.css declares a
 * Template (parent), preferring one matching a known PressGang parent.
 *
 * @param {string} sitePath
 * @returns {string|null}
 */
function detectChildTheme(sitePath) {
  const themes = join(sitePath, 'wp-content', 'themes');
  if (!existsSync(themes)) return null;

  for (const dir of readdirSync(themes)) {
    const css = join(themes, dir, 'style.css');
    if (existsSync(css) && /^[\s*]*Template:\s*pressgang/m.test(readFileSync(css, 'utf8'))) {
      return dir;
    }
  }

  return null;
}

/**
 * Poll until the sandbox answers (or fail after ~15s).
 */
function waitForServer(url, attempts = 30) {
  for (let i = 0; i < attempts; i++) {
    try {
      execFileSync('curl', ['-s', '-o', '/dev/null', '--max-time', '2', url]);
      return;
    } catch {
      execFileSync('sleep', ['0.5']);
    }
  }

  throw new Error(`Sandbox did not answer at ${url}`);
}
