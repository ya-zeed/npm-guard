/**
 * Tries an update for real, in a throwaway folder, and reports what changes in the dependency tree and
 * which vulnerabilities disappear or appear. Your project is not touched.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import semver from 'semver';
import { loadGraph, vulnerabilitiesIn } from './analyze.js';
import { parseLockfile } from './lockfiles/index.js';
import { npm, withTemp, writeManifests } from './npm-runner.js';
import { getPackuments } from './registry.js';
import { compatible, inRange } from './util.js';
import { config } from './config.js';

/** @param keep called with the throwaway folder once the update went through, before it is deleted */
export async function simulate(project, { updates = [], refresh = [] }, keep) {
  const { graph, text } = await loadGraph(project);
  const isNpm = graph.manager === 'npm';
  return withTemp(async (dir) => {
    const dropped = await writeManifests(dir, project);
    let base = graph;
    if (isNpm) {
      const lock = text || await fs.readFile(path.join(project.dir, project.lockfile), 'utf8');
      await fs.writeFile(path.join(dir, 'package-lock.json'), lock);
      // Old lockfiles are rewritten by npm anyway; dropped specs change the tree. Normalise first so the diff shows only the update.
      if (dropped.length || JSON.parse(lock).lockfileVersion < 2) {
        await npm(['install', '--force'], dir);
        base = await readTree(dir, project);
      }
    } else {
      // Other managers: hand npm every installed version as a yarn.lock so it starts from the same tree.
      await fs.writeFile(path.join(dir, 'yarn.lock'), await asYarnLock(graph));
      await npm(['install', '--legacy-peer-deps'], dir);
      await fs.rm(path.join(dir, 'yarn.lock'));
      base = await readTree(dir, project);
    }

    // npm can refuse a valid update because of the old versions in the lockfile, and it stops at the first
    // pair that disagrees. With --force it carries on; what really disagrees is reported from the result.
    let forced = false;
    const crash = (e) => /Cannot read propert/.test(e.message);
    const run = async (args) => {
      const files = ['package-lock.json', 'package.json', ...project.workspaces.map((w) => path.join(w.path, 'package.json'))].map((f) => path.join(dir, f));
      const before = await Promise.all(files.map((f) => fs.readFile(f)));
      const reset = async () => { for (const [i, f] of files.entries()) await fs.writeFile(f, before[i]); };
      try { return await npm(args, dir); } catch (e) { if (e.code !== 'ERESOLVE' && !crash(e)) throw e; }
      forced = true;
      await reset();
      try { return await npm([...args, '--force'], dir); } catch (e) { if (!crash(e)) throw e; }
      // npm 10 can crash while weighing peers. Skip that once, then let a normal install put them in place.
      await reset();
      await npm([...args, '--legacy-peer-deps'], dir);
      return npm(['install', '--force'], dir).catch((e) => { if (!crash(e) && e.code !== 'ERESOLVE') throw e; });
    };
    try {
      const byFolder = new Map();
      for (const u of updates) for (const w of u.workspaces) (byFolder.get(w.path) || byFolder.set(w.path, []).get(w.path)).push(`${u.name}@${u.pkg !== u.name ? `npm:${u.pkg}@` : ''}${u.target}`);
      for (const [folder, specs] of byFolder) await run(['install', ...specs, ...(folder === '.' ? [] : ['-w', folder])]);
      if (refresh.length) await run(['update', ...refresh]);
    } catch (e) {
      return { ok: false, code: e.code, message: e.message, exact: isNpm, dropped };
    }

    await keep?.({ dir, dropped, npm });
    const after = await readTree(dir, project);
    const [dbA, dbB] = [await vulnerabilitiesIn(base), await vulnerabilitiesIn(after)];
    const A = hits(base, dbA), B = hits(after, dbB);
    const diff = diffTrees(base, after);
    const known = peerConflicts(base);
    return {
      ok: true, exact: isNpm, forced, dropped, ...diff,
      checked: dbA.sources.npm.ok && dbB.sources.npm.ok,
      conflicts: [...peerConflicts(after)].filter(([k]) => !known.has(k)).map(([, v]) => v),
      before: A.size, after: B.size,
      fixed: [...A].filter(([k]) => !B.has(k)).map(([, v]) => v),
      introduced: [...B].filter(([k]) => !A.has(k)).map(([, v]) => v),
      remaining: [...B].filter(([k]) => A.has(k)).map(([, v]) => v),
    };
  });
}

const readTree = async (dir, project) => parseLockfile('package-lock.json', await fs.readFile(path.join(dir, 'package-lock.json'), 'utf8'), project.pkg, project.workspaces);

function hits(graph, db) {
  const out = new Map();
  for (const n of graph.nodes.values()) {
    if (n.source !== 'registry') continue;
    for (const a of db.match(n.name, n.version)) out.set(`${n.name}|${a.id}`, { name: n.name, version: n.version, id: a.id, title: a.title, severity: a.severity, prod: n.prod });
  }
  return out;
}

/** npm often installs mismatched peers with only a warning, so they are checked here. */
function peerConflicts(graph) {
  const out = new Map();
  for (const n of graph.nodes.values()) {
    for (const d of n.deps) {
      const have = d.kind === 'peer' && d.to && graph.nodes.get(d.to);
      if (have && semver.valid(have.version) && semver.validRange(d.spec) && !inRange(have.version, d.spec)) out.set(`${n.name}|${d.name}|${have.version}`, { by: `${n.name}@${n.version}`, needs: `${d.name} ${d.spec}`, have: have.version });
    }
  }
  return out;
}

export function diffTrees(a, b) {
  const versions = (g) => {
    const m = new Map();
    for (const n of g.nodes.values()) (m.get(n.name) || m.set(n.name, new Set()).get(n.name)).add(n.version);
    return m;
  };
  const A = versions(a), B = versions(b);
  const out = { added: [], removed: [], changed: [] };
  const list = (s) => [...s].filter(Boolean).sort((x, y) => (semver.valid(x) && semver.valid(y) ? semver.compare(x, y) : 0));
  for (const [name, v] of B) {
    if (!A.has(name)) { out.added.push({ name, versions: list(v) }); continue; }
    const from = list(A.get(name)), to = list(v);
    if (from.join() === to.join()) continue;
    const major = to.some((t) => semver.valid(t) && !from.some((f) => semver.valid(f) && (f === t || compatible(f, t) || semver.gt(f, t))));
    out.changed.push({ name, from, to, major });
  }
  for (const [name, v] of A) if (!B.has(name)) out.removed.push({ name, versions: list(v) });
  for (const k of ['added', 'removed', 'changed']) out[k].sort((x, y) => Number(y.major || 0) - Number(x.major || 0) || x.name.localeCompare(y.name));
  return out;
}

async function asYarnLock(graph) {
  const nodes = [...graph.nodes.values()].filter((n) => n.source === 'registry' && semver.valid(n.version));
  // pnpm lockfiles do not record nested ranges, so take them from the registry.
  const { packs } = await getPackuments(new Set(nodes.map((n) => n.name)));
  const specs = new Map();
  const note = (name, spec, to) => {
    const n = to && graph.nodes.get(to);
    if (n && spec && !specs.has(`${name}@${spec}`)) specs.set(`${name}@${spec}`, n);
  };
  for (const r of graph.roots) for (const d of r.deps) note(d.name, d.spec, d.to);
  for (const n of nodes) {
    const m = packs.get(n.name)?.versions[n.version];
    for (const d of n.deps) note(d.name, d.spec ?? { ...m?.optional, ...m?.deps }[d.name], d.to);
  }
  const q = JSON.stringify;
  return `# yarn lockfile v1\n\n${[...specs].filter(([, n]) => n.source === 'registry' && semver.valid(n.version)).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, n]) => `${q(key)}:\n  version ${q(n.version)}\n  resolved ${q(`${config.registry}/${n.name}/-/${n.name.split('/').pop()}-${n.version}.tgz`)}\n`).join('\n')}`;
}
