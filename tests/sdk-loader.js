import { createRequire, findPackageJSON } from 'node:module';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const packages = ['@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-llm-pi-ai', '@earendil-works/pi-ai'];
export let sdkRequire;
for (const anchor of [
  new URL('../package.json', import.meta.url),
  ...(process.env.DSH_SDK_ROOT ? [join(process.env.DSH_SDK_ROOT, 'package.json')] : []),
  '/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json',
  '/usr/lib/node_modules/@deepseek-ai/dsh/package.json',
]) {
  const candidate = createRequire(anchor);
  try {
    for (const name of packages) findPackageJSON(name, pathToFileURL(candidate.resolve('./package.json')).href);
    sdkRequire = candidate;
    break;
  } catch (error) {
    if (!['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND'].includes(error.code)) throw error;
  }
}
export const sdkSkip = sdkRequire ? false : 'Install dsh or set DSH_SDK_ROOT for the real-SDK integration.';
export async function sdkImport(name) {
  try { return await import(pathToFileURL(sdkRequire.resolve(name)).href); }
  catch (error) {
    if (error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
    const root = name.startsWith('@') ? name.split('/').slice(0, 2).join('/') : name.split('/')[0];
    const path = findPackageJSON(root, pathToFileURL(sdkRequire.resolve('./package.json')).href);
    const pkg = JSON.parse(readFileSync(path, 'utf8'));
    const subpath = name === root ? '.' : './' + name.slice(root.length + 1);
    const exact = pkg.exports[subpath];
    const wildcard = Object.entries(pkg.exports).find(([key]) => key.includes('*') && subpath.startsWith(key.split('*')[0]));
    const entry = exact ?? wildcard?.[1];
    const target = typeof entry === 'string' ? entry : entry?.import ?? entry?.default;
    if (!target) throw error;
    const resolved = wildcard && !exact ? target.replace('*', subpath.slice(wildcard[0].split('*')[0].length)) : target;
    return import(new URL(resolved, pathToFileURL(path)).href);
  }
}

/** Link workspace source to real installed SDK exports. No protocol or host SDK stubs. */
export async function loadWorkspace(url) {
  const modules = new Map();
  async function load(current) {
    if (modules.has(current.href)) return modules.get(current.href);
    const module = new vm.SourceTextModule(await readFile(current, 'utf8'), {
      identifier: current.href,
      initializeImportMeta(meta) { meta.url = current.href; },
    });
    modules.set(current.href, module);
    await module.link(async (specifier, parent) => {
      if (specifier.startsWith('.')) return load(new URL(specifier, parent.identifier));
      if (modules.has(specifier)) return modules.get(specifier);
      const exports = specifier.startsWith('node:') ? await import(specifier) : await sdkImport(specifier);
      const external = new vm.SyntheticModule(Object.keys(exports), function () {
        for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
      });
      modules.set(specifier, external);
      await external.link(() => {});
      return external;
    });
    return module;
  }
  const module = await load(url);
  await module.evaluate();
  return module.namespace;
}
