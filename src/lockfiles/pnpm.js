/** pnpm-lock.yaml, lockfileVersion 5 through 9. */
import YAML from 'yaml';
import { addNode, newGraph, sourceOf } from './shared.js';

export function parsePnpm(text) {
  const lock = YAML.parse(text, { maxAliasCount: 0 });
  const graph = newGraph('pnpm');
  const packages = lock.packages || {};
  const snapshots = lock.snapshots || packages;

  // "/foo/1.0.0_peer", "/foo@1.0.0(peer@2)", "foo@1.0.0(peer@2)" -> { name, version }
  const parseId = (id) => {
    const bare = id.replace(/^\//, '').replace(/\(.*$/, '');
    const at = /^(@[^/]+\/[^/@]+|[^/@]+)@(.+)$/.exec(bare) || /^(@[^/]+\/[^/]+|[^/]+)\/([^/_]+)/.exec(bare);
    return at ? { name: at[1], version: at[2] } : { name: bare, version: null };
  };
  const find = (name, ref) => {
    ref = String(ref);
    if (/^(link|file|workspace):/.test(ref)) return null;
    return [ref, `${name}@${ref}`, `/${name}@${ref}`, `/${name}/${ref}`].find((k) => k in snapshots) ?? null;
  };

  for (const [id, snap] of Object.entries(snapshots)) {
    const meta = packages[id] || packages[id.replace(/\(.*$/, '')] || {};
    const parsed = parseId(id);
    const version = meta.version || parsed.version;
    const from = meta.resolution?.tarball || (/^(https?|git|file)/.test(version || '') ? version : null) || (meta.resolution?.type === 'git' ? 'git:' : null);
    const deps = [];
    for (const [kind, set] of [['prod', snap.dependencies], ['optional', snap.optionalDependencies]]) {
      // pnpm does not keep the requested range of nested dependencies; it is filled in from the registry.
      for (const [name, ref] of Object.entries(set || {})) deps.push({ name, spec: null, kind, to: find(name, ref) });
    }
    addNode(graph, id, {
      name: meta.name || parsed.name, version, integrity: meta.resolution?.integrity, resolved: from,
      source: sourceOf(from), installScript: !!meta.requiresBuild, deprecated: meta.deprecated, deps,
    });
  }

  const importers = lock.importers || { '.': lock };
  for (const [dir, imp] of Object.entries(importers)) {
    const deps = [];
    for (const [kind, field] of [['prod', 'dependencies'], ['dev', 'devDependencies'], ['optional', 'optionalDependencies']]) {
      for (const [name, d] of Object.entries(imp[field] || {})) {
        const ref = typeof d === 'object' ? d.version : d;
        let spec = typeof d === 'object' ? d.specifier : imp.specifiers?.[name];
        if (/^catalog:/.test(spec || '')) spec = lock.catalogs?.[spec.slice(8) || 'default']?.[name]?.specifier || spec;
        deps.push({ name, spec: String(spec ?? '*'), kind, to: find(name, ref) });
      }
    }
    graph.roots.push({ path: dir, name: dir, deps });
  }
  return graph;
}
