/** bun.lock (the text format). */
import YAML from 'yaml';
import { addNode, edgesOf, newGraph, sourceOf } from './shared.js';

export function parseBun(text) {
  // JSON with trailing commas is valid YAML flow syntax.
  const lock = YAML.parse(text, { maxAliasCount: 0 });
  const graph = newGraph('bun');
  const packages = lock.packages || {};
  const split = (key) => key.match(/@[^/]+\/[^/]+|[^/]+/g);
  const resolve = (key, name) => {
    const parts = key ? split(key) : [];
    for (let i = parts.length; i >= 0; i--) {
      const k = [...parts.slice(0, i), name].join('/');
      if (packages[k]) return k;
    }
    return null;
  };
  for (const [key, entry] of Object.entries(packages)) {
    const [id] = entry;
    const at = id.indexOf('@', 1);
    const version = id.slice(at + 1);
    if (version.startsWith('workspace:')) continue;
    const meta = entry.find((x) => x && typeof x === 'object') || {};
    const remote = /^(git|github|https?|file)[:+]/.test(version) ? version : null;
    addNode(graph, key, {
      name: id.slice(0, at), version, resolved: remote, source: sourceOf(remote),
      integrity: entry.find((x) => /^sha\d+-/.test(x)), deps: edgesOf(meta, (n) => resolve(key, n)),
    });
  }
  for (const [dir, w] of Object.entries(lock.workspaces || {})) {
    const byName = w.name && packages[w.name] ? w.name : '';
    graph.roots.push({ path: dir || '.', name: w.name || dir || '.', deps: edgesOf(w, (n) => resolve(byName, n), { dev: true }) });
  }
  // Edges to workspace packages have no node of their own.
  const fix = (e) => { if (e.to && !graph.nodes.has(e.to)) e.to = null; };
  for (const n of graph.nodes.values()) n.deps.forEach(fix);
  for (const r of graph.roots) r.deps.forEach(fix);
  return graph;
}
