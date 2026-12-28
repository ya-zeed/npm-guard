export const newGraph = (manager) => ({ manager, nodes: new Map(), roots: [] });

export function addNode(graph, id, node) {
  graph.nodes.set(id, { id, deps: [], source: 'registry', ...node });
}

/** Where a package comes from. Only `registry` packages are ever looked up online. */
export function sourceOf(resolved) {
  if (!resolved) return 'registry';
  if (/^(git[+:]|github:|ssh:)|\.git(#|$)|codeload\.github\.com/.test(resolved)) return 'git';
  if (/^(file:|link:|portal:|\.{0,2}\/)/.test(resolved)) return 'file';
  if (/^https?:/.test(resolved)) {
    const host = new URL(resolved).host;
    return ['registry.npmjs.org', 'registry.yarnpkg.com', 'registry.npmmirror.com'].includes(host) ? 'registry' : 'private';
  }
  return 'registry';
}

export function edgesOf(p, resolve, { dev = false } = {}) {
  const edges = new Map();
  const add = (deps, kind) => {
    for (const [name, spec] of Object.entries(deps || {})) edges.set(name, { name, spec: String(spec), kind, to: resolve(name, String(spec)) });
  };
  add(p.peerDependencies, 'peer');
  if (dev) add(p.devDependencies, 'dev');
  add(p.dependencies, 'prod');
  add(p.optionalDependencies, 'optional');
  return [...edges.values()];
}
