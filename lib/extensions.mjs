/**
 * Shakedown extensions: project or organisation conventions kept out of core.
 *
 * `shakedown.config.json` names them in `extensions`, as paths relative to the
 * config file or as package names resolved from it. Each is an ES module whose
 * default export declares a name, the extension API version it was written
 * for, and the hooks it implements. API version 1 has two, both optional:
 *
 *   references(context) → { name: referenceDefinition, … }
 *   injections(context) → { presets?, blockRequests?, hideSelectors? }
 *
 * `references` contributes regression references in the same shape as
 * `regression.references` (directory paths must be absolute), for regression
 * runs. `injections` contributes team defaults to the `injections` policy
 * (lib/injections.mjs), for every run; they add to the project's own. Anything this
 * version doesn't recognise fails closed, so an extension can't silently do
 * nothing. ("extensions" rather than "plugins": `sandbox.plugins` already
 * names WordPress plugins.)
 */
import { createRequire } from 'node:module';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { normaliseInjections } from './injections.mjs';

export const EXTENSION_API_VERSION = 1;
const HOOKS = ['references', 'injections'];
const KEYS = ['name', 'apiVersion', ...HOOKS];

/**
 * Import and validate the configured extensions.
 *
 * @param {unknown} specs `config.extensions`.
 * @param {{configDir: string}} context
 * @returns {Promise<{name: string, spec: string, extension: object}[]>}
 */
export async function loadExtensions(specs = [], { configDir }) {
  if (!Array.isArray(specs) || specs.some(s => typeof s !== 'string' || !s.trim())) throw new Error('extensions must be an array of module paths or package names');
  const loaded = [];
  for (const spec of specs) {
    let module;
    try { module = await import(moduleURL(spec, configDir)); } catch (error) { throw new Error(`Extension "${spec}" could not be loaded: ${error.message.split('\n')[0]}`); }
    const extension = validateExtension(module.default, spec);
    if (loaded.some(l => l.name === extension.name)) throw new Error(`Two extensions are named "${extension.name}"`);
    loaded.push({ name: extension.name, spec, extension });
  }
  return loaded;
}

/**
 * Check an extension's default export against this API version.
 *
 * @param {unknown} extension
 * @param {string} spec For error messages.
 * @returns {object}
 */
export function validateExtension(extension, spec) {
  if (!extension || typeof extension !== 'object' || Array.isArray(extension)) throw new Error(`Extension "${spec}" must default-export an object`);
  if (typeof extension.name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(extension.name)) throw new Error(`Extension "${spec}" needs a lower-case name`);
  if (extension.apiVersion !== EXTENSION_API_VERSION) throw new Error(`Extension "${extension.name}" targets API version ${extension.apiVersion}; this Shakedown supports ${EXTENSION_API_VERSION}`);
  const unknown = Object.keys(extension).filter(key => !KEYS.includes(key));
  if (unknown.length) throw new Error(`Extension "${extension.name}" has unknown key(s): ${unknown.join(', ')}. Expected: ${KEYS.join(', ')}`);
  for (const hook of HOOKS) {
    if (extension[hook] !== undefined && typeof extension[hook] !== 'function') throw new Error(`Extension "${extension.name}" ${hook} must be a function`);
  }
  return extension;
}

/**
 * Collect regression references from extensions. Two extensions contributing
 * the same name is an error; a clash with configuration is caught later by
 * regressionOptions.
 *
 * @param {{name: string, extension: object}[]} extensions
 * @param {object} context Passed to each hook: configDir, workspace, sitePath, baseUrl, config.
 * @returns {Promise<{references: Object<string, object>, contributed: {extension: string, references: string[]}[]}>}
 */
export async function extensionReferences(extensions, context) {
  const references = {};
  const contributed = [];
  for (const { name, extension } of extensions) {
    if (!extension.references) continue;
    const result = await extension.references(Object.freeze({ ...context }));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error(`Extension "${name}" references() must return an object of named references`);
    for (const [key, value] of Object.entries(result)) {
      if (Object.hasOwn(references, key)) throw new Error(`Extensions both contribute a reference named "${key}"`);
      if (value && typeof value === 'object' && typeof value.directory === 'string' && !isAbsolute(value.directory)) {
        throw new Error(`Extension "${name}" reference "${key}" must give an absolute directory`);
      }
      references[key] = value;
    }
    contributed.push({ extension: name, references: Object.keys(result) });
  }
  return { references, contributed };
}

/**
 * Collect injection policy defaults from extensions. Each is validated as an
 * `injections` block, so a mistake names the extension it came from.
 *
 * @param {{name: string, extension: object}[]} extensions
 * @param {object} context Passed to each hook: configDir, workspace, sitePath, baseUrl, config.
 * @returns {Promise<{extension: string, injections: object}[]>}
 */
export async function extensionInjections(extensions, context) {
  const contributed = [];
  for (const { name, extension } of extensions) {
    if (!extension.injections) continue;
    const result = await extension.injections(Object.freeze({ ...context }));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error(`Extension "${name}" injections() must return an injections object`);
    try { normaliseInjections(result); } catch (error) { throw new Error(`Extension "${name}" injections(): ${error.message}`); }
    contributed.push({ extension: name, injections: result });
  }
  return contributed;
}

function moduleURL(spec, configDir) {
  if (spec.startsWith('.') || isAbsolute(spec)) return pathToFileURL(resolve(configDir, spec)).href;
  // Packages resolve from the project, not from Shakedown's own install.
  try { return pathToFileURL(createRequire(join(configDir, 'shakedown.config.json')).resolve(spec)).href; } catch { return spec; }
}
