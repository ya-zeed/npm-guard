import { parseNpm } from './npm.js';
import { parseYarn } from './yarn.js';
import { parsePnpm } from './pnpm.js';
import { parseBun } from './bun.js';

export const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock'];

/**
 * Turn any lockfile into one graph:
 *   nodes: Map id -> { name, version, source, deps: [{ name, spec, kind, to }] }
 *   roots: the project and its workspaces, with their direct dependencies
 */
export function parseLockfile(file, text, pkg, workspaces = []) {
  const graph =
    file === 'pnpm-lock.yaml' ? parsePnpm(text)
    : file === 'yarn.lock' ? parseYarn(text, pkg, workspaces)
    : file === 'bun.lock' ? parseBun(text)
    : parseNpm(text, pkg);
  // pnpm keys importers by folder only.
  for (const r of graph.roots) {
    if (r.path === '.') r.name = pkg.name || r.name;
    else r.name = workspaces.find((w) => w.path === r.path)?.pkg.name || r.name;
  }
  return finish(graph);
}

/** Drop dangling edges and mark what ships to production. */
export function finish(graph) {
  const drop = (e) => { if (e.to && !graph.nodes.has(e.to)) e.to = null; };
  for (const n of graph.nodes.values()) n.deps.forEach(drop);
  for (const r of graph.roots) r.deps.forEach(drop);
  const stack = graph.roots.flatMap((r) => r.deps.filter((d) => d.kind !== 'dev' && d.to).map((d) => d.to));
  while (stack.length) {
    const n = graph.nodes.get(stack.pop());
    if (n.prod) continue;
    n.prod = true;
    for (const d of n.deps) if (d.to) stack.push(d.to);
  }
  for (const n of graph.nodes.values()) n.prod = !!n.prod;
  return graph;
}
