/** yarn.lock: classic (v1, custom format) and berry (v2+, YAML). */
import YAML from 'yaml';
import { addNode, edgesOf, newGraph, sourceOf } from './shared.js';

const nameOf = (pattern) => pattern.slice(0, pattern.indexOf('@', 1));
const unquote = (s) => (s.startsWith('"') ? JSON.parse(s) : s);

export function parseYarnV1Entries(text) {
  const entries = [];
  let cur, section;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (indent === 0) {
      const patterns = line.replace(/:$/, '').match(/"[^"]+"|[^,\s]+/g).map(unquote);
      entries.push((cur = { patterns, dependencies: {}, optionalDependencies: {} }));
      section = null;
    } else if (indent === 2 && line.endsWith(':')) {
      section = cur[line.slice(0, -1)] ??= {};
    } else {
      const [, k, v] = /^("[^"]+"|\S+)\s+(.*)$/.exec(line) || [];
      if (!k) continue;
      (indent === 2 ? cur : section)[unquote(k)] = unquote(v);
    }
  }
  return entries;
}

export function parseYarn(text, pkg, workspaces) {
  return /^__metadata:/m.test(text) ? parseBerry(text, [{ path: '.', pkg }, ...workspaces]) : parseV1(text, pkg, workspaces);
}

function parseV1(text, pkg, workspaces) {
  const graph = newGraph('yarn');
  const byPattern = new Map();
  const entries = parseYarnV1Entries(text);
  for (const e of entries) for (const p of e.patterns) byPattern.set(p, e.patterns[0]);
  const resolve = (name, spec) => byPattern.get(`${name}@${spec}`) ?? null;
  for (const e of entries) {
    const first = e.patterns[0];
    const alias = /@npm:(@?[^@]+)(@|$)/.exec(first);
    addNode(graph, first, {
      name: alias ? alias[1] : nameOf(first), version: e.version, resolved: e.resolved, integrity: e.integrity,
      source: sourceOf(e.resolved), deps: edgesOf(e, resolve),
    });
  }
  for (const w of [{ path: '.', pkg }, ...workspaces]) {
    graph.roots.push({ path: w.path, name: w.pkg.name || w.path, deps: edgesOf(w.pkg, resolve, { dev: true }) });
  }
  return graph;
}

function parseBerry(text, workspaces) {
  const graph = newGraph('yarn-berry');
  const lock = YAML.parse(text, { maxAliasCount: 0 });
  delete lock.__metadata;
  const byDescriptor = new Map();
  for (const [key] of Object.entries(lock)) for (const d of key.split(/,\s*/)) byDescriptor.set(d, key);
  const resolve = (name, spec) =>
    byDescriptor.get(`${name}@${spec}`) ?? byDescriptor.get(`${name}@npm:${spec}`) ??
    [...byDescriptor].find(([d]) => d.startsWith(`${name}@patch:`) || d.startsWith(`${name}@workspace:`))?.[1] ?? null;
  const clean = (deps) => Object.fromEntries(Object.entries(deps || {}).map(([n, s]) => [n, String(s).replace(/^npm:(?!@?[a-z].*@)/i, '')]));
  for (const [key, e] of Object.entries(lock)) {
    const resolution = String(e.resolution || key);
    const name = nameOf(resolution);
    const ref = resolution.slice(name.length + 1);
    const deps = { dependencies: clean(e.dependencies), peerDependencies: clean(e.peerDependencies) };
    if (ref.startsWith('workspace:')) {
      const dir = ref.slice(10);
      const manifest = workspaces.find((w) => w.path === dir)?.pkg;
      graph.roots.push({ path: dir, name, deps: edgesOf(manifest || deps, resolve, { dev: true }) });
      continue;
    }
    const source = ref.startsWith('npm:') || ref.startsWith('patch:') ? 'registry' : sourceOf(ref) === 'registry' ? 'private' : sourceOf(ref);
    addNode(graph, key, { name, version: String(e.version), resolved: resolution, integrity: e.checksum, source, deps: edgesOf(deps, resolve) });
  }
  graph.roots.sort((a, b) => (a.path === '.' ? -1 : b.path === '.' ? 1 : a.path.localeCompare(b.path)));
  return graph;
}
