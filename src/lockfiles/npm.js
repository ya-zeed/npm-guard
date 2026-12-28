/** package-lock.json / npm-shrinkwrap.json, lockfileVersion 1, 2 and 3. */
import { addNode, edgesOf, newGraph, sourceOf } from './shared.js';

export function parseNpm(text, pkg) {
  const lock = JSON.parse(text);
  const packages = lock.packages || fromV1(lock, pkg);
  const graph = newGraph('npm');

  // Where a dependency requested at `from` resolves to: nearest node_modules going up.
  const resolve = (from, name) => {
    let base = from;
    for (;;) {
      const key = `${base ? `${base}/` : ''}node_modules/${name}`;
      if (packages[key]) return packages[key].link ? packages[key].resolved : key;
      if (!base) return null;
      const nm = base.lastIndexOf('node_modules/');
      base = nm > 0 ? base.slice(0, nm - 1) : nm === 0 ? '' : base.includes('/') ? base.slice(0, base.lastIndexOf('/')) : '';
    }
  };

  const isRoot = (key) => !/(^|\/)node_modules\//.test(key);
  for (const [key, p] of Object.entries(packages)) {
    if (p.link) continue;
    if (isRoot(key)) {
      graph.roots.push({
        path: key || '.', name: p.name || (key ? key.split('/').pop() : pkg.name) || '.',
        deps: edgesOf(p, (n) => resolve(key, n), { dev: true }),
      });
      continue;
    }
    const alias = key.slice(key.lastIndexOf('node_modules/') + 13);
    addNode(graph, key, {
      name: p.name || alias, version: p.version, source: sourceOf(p.resolved), resolved: p.resolved,
      integrity: p.integrity, installScript: !!p.hasInstallScript, deprecated: p.deprecated, bundled: !!p.inBundle,
      deps: edgesOf(p, (n) => resolve(key, n)),
    });
  }
  return graph;
}

/** v1 nests `dependencies`; flatten it to the v2 `packages` shape. */
function fromV1(lock, pkg) {
  const packages = { '': { ...pkg } };
  const walk = (deps, prefix) => {
    for (const [name, d] of Object.entries(deps || {})) {
      const key = `${prefix}node_modules/${name}`;
      const alias = /^npm:(.+)@([^@]+)$/.exec(d.version || '');
      const isUrl = !alias && /[:/]/.test(d.version || '');
      packages[key] = {
        name: alias ? alias[1] : undefined,
        version: alias ? alias[2] : isUrl ? undefined : d.version,
        resolved: d.resolved || (isUrl ? d.version : undefined),
        integrity: d.integrity, dependencies: d.requires || {}, inBundle: d.bundled,
      };
      walk(d.dependencies, `${key}/`);
    }
  };
  walk(lock.dependencies, '');
  return packages;
}
