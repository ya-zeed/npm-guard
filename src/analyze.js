import fs from 'node:fs/promises';
import path from 'node:path';
import semver from 'semver';
import { config } from './config.js';
import { parseLockfile } from './lockfiles/index.js';
import { getPackuments, versionsOf } from './registry.js';
import { AdvisoryDb } from './advisories.js';
import { FixFinder, ageDays, impactOf, weight } from './fixes.js';
import { Aligner } from './align.js';
import { angularSteps, overrideSnippet, refreshCommands, removeCommands, updateCommands } from './commands.js';
import { npm, withTemp, writeManifests } from './npm-runner.js';
import { scanUsage } from './usage.js';
import { SEVERITIES, WEIGHT, compatible, diffType, writeJson } from './util.js';

/** Raise this when the report's shape changes: older saved reports are then scanned again instead of shown. */
export const SCHEMA = 5;

export async function loadGraph(project) {
  const read = (f) => fs.readFile(path.join(project.dir, f), 'utf8');
  if (project.lockfile) return { graph: parseLockfile(project.lockfile, await read(project.lockfile), project.pkg, project.workspaces), estimated: false };
  // No lockfile: ask npm what it would install today. Reused so that a scan and its simulations agree.
  const file = path.join(config.dataDir, 'resolved', `${project.id}-${project.hash.slice(0, 16)}.json`);
  let text = await fs.readFile(file, 'utf8').then(JSON.parse).catch(() => null);
  if (!text) {
    text = await withTemp(async (dir) => {
      await writeManifests(dir, project);
      await npm(['install'], dir);
      return fs.readFile(path.join(dir, 'package-lock.json'), 'utf8');
    });
    await writeJson(file, text);
  }
  return { graph: parseLockfile('package-lock.json', text, project.pkg, project.workspaces), estimated: true, text };
}

/** Group direct dependencies by installed copy; one row can serve several workspaces. */
export function directsOf(graph) {
  const rows = new Map();
  const unresolved = [];
  for (const root of graph.roots) {
    for (const d of root.deps) {
      const node = d.to && graph.nodes.get(d.to);
      if (!node) {
        if (!/^(workspace|link|file|portal):/.test(d.spec) && !graph.roots.some((r) => r.name === d.name)) unresolved.push({ name: d.name, spec: d.spec, workspace: root.path, optional: d.kind === 'optional' || d.kind === 'peer' });
        continue;
      }
      const key = `${d.name}@${node.version}`;
      const row = rows.get(key) || rows.set(key, { key, name: d.name, pkg: node.name, version: node.version, node, workspaces: [] }).get(key);
      row.workspaces.push({ path: root.path, name: root.name, kind: d.kind, spec: d.spec, exact: /^(npm:.+@)?\d+\.\d+\.\d+/.test(d.spec) });
    }
  }
  return { rows: [...rows.values()], unresolved };
}

/** Names and versions that may be looked up online. Private, git and local packages stay private. */
const publicVersions = (graph) => {
  const out = new Map();
  for (const n of graph.nodes.values()) {
    if (n.source !== 'registry' || !semver.valid(n.version)) continue;
    (out.get(n.name) || out.set(n.name, new Set()).get(n.name)).add(n.version);
  }
  return out;
};

export async function vulnerabilitiesIn(graph, { osv = true } = {}) {
  const db = new AdvisoryDb();
  const wanted = publicVersions(graph);
  await db.loadNpm(wanted);
  if (osv) await db.loadOsv(wanted);
  return db;
}

export async function analyze(project, progress = () => {}) {
  progress({ step: 'tree' });
  const { graph, estimated } = await loadGraph(project);
  const { rows, unresolved } = directsOf(graph);
  const wanted = publicVersions(graph);
  const directNames = new Set(rows.filter((r) => r.node.source === 'registry').map((r) => r.pkg));

  progress({ step: 'advisories' });
  const db = await vulnerabilitiesIn(graph);

  progress({ step: 'registry', done: 0, total: wanted.size });
  const { packs, failed } = await getPackuments(new Set(wanted.keys()), directNames, (done, total) => progress({ step: 'registry', done, total }));

  progress({ step: 'fixes' });
  const nodes = [...graph.nodes.values()];
  const isVulnerable = (n) => n.source === 'registry' && db.match(n.name, n.version).length > 0;
  const suspects = ancestorsOf(graph, nodes.filter(isVulnerable));

  // Recommended versions must be clean too, so newer releases of everything involved are checked as well.
  const newer = new Map();
  for (const name of new Set([...directNames, ...suspects])) {
    const pack = packs.get(name);
    if (!pack || !wanted.has(name)) continue;
    const min = semver.sort([...wanted.get(name)])[0];
    newer.set(name, versionsOf(pack).filter((v) => !semver.prerelease(v) && semver.gte(v, min)).slice(0, 400));
  }
  await db.loadNpm(newer);

  const reach = reachability(graph, rows);
  const finder = new FixFinder(packs, db, suspects, reach.peerOnly);
  const usage = await scanUsage(project.dir, [project.pkg, ...project.workspaces.map((w) => w.pkg)], new Set(rows.map((r) => r.name)));

  const vulns = collectVulns(graph, db, reach);
  await db.describe(vulns.map((v) => v.adv));
  const vulnRows = vulns.map(({ adv, ...v }) => ({
    ...pick(adv, ['id', 'cve', 'name', 'title', 'severity', 'range', 'cwe', 'cvss', 'url', 'details', 'published', 'malware', 'source']), ...v,
    patched: packs.has(adv.name) ? patchedVersions(packs.get(adv.name), db, adv, v.versions) : null,
  }));
  vulnRows.sort((a, b) => WEIGHT[b.severity] - WEIGHT[a.severity] || Number(b.prod) - Number(a.prod) || a.name.localeCompare(b.name));

  const targetOf = new Map(); // package key -> (version) => what moving there means
  const packages = rows.map((row) => describeDirect({ row, graph, packs, db, finder, reach, usage, project, targetOf }));
  packages.sort((a, b) => b.risk - a.risk || a.name.localeCompare(b.name));
  const plan = buildPlan({ graph, targetOf, packages, vulns: vulnRows, packs, db, finder, reach, installed: wanted });

  const alerts = findAlerts({ graph, packs, failed, packages, unresolved, project, estimated, reach });
  const unchecked = nodes.filter((n) => n.source !== 'registry' || !semver.valid(n.version) || failed.some((f) => f.name === n.name && f.status === 404)).length;
  const registryErrors = failed.filter((f) => f.status !== 404);
  const count = (list) => Object.fromEntries(SEVERITIES.map((s) => [s, list.filter((v) => v.severity === s).length]));
  const severity = count(vulnRows);
  const prodSeverity = count(vulnRows.filter((v) => v.prod));
  const complete = db.sources.npm.ok;

  return {
    schema: SCHEMA, id: project.id, hash: project.hash, scannedAt: new Date().toISOString(),
    project: { name: project.name, path: project.path, manager: graph.manager, lockfile: project.lockfile, estimated, node: project.node, workspaces: project.workspaces.map((w) => w.path) },
    sources: { ...db.sources, registry: { ok: !registryErrors.length, failed: registryErrors.map((f) => f.name) } },
    totals: { direct: packages.length, all: nodes.length, prod: nodes.filter((n) => n.prod).length, unchecked, outdated: packages.filter((p) => p.diff !== 'none').length },
    severity, prodSeverity,
    verdict: vulnRows.some((v) => v.malware) || prodSeverity.critical || prodSeverity.high ? 'danger' : vulnRows.length ? 'warn' : complete ? 'ok' : 'incomplete',
    vulns: vulnRows, packages, plan, alerts,
    usageScan: { files: usage.scanned, truncated: usage.truncated },
    tree: [...new Map(nodes.map((n) => [`${n.name}@${n.version}`, { name: n.name, version: n.version, prod: n.prod, source: n.source, direct: reach.directIds.has(n.id), via: (reach.via.get(n.id) || []).slice(0, 8), vulns: isVulnerable(n) ? db.match(n.name, n.version).length : 0 }])).values()]
      .sort((a, b) => b.vulns - a.vulns || a.name.localeCompare(b.name)),
  };
}

const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k] ?? null]));

/** Names of the given nodes and of everything that depends on them. */
function ancestorsOf(graph, start) {
  const parents = new Map();
  for (const n of graph.nodes.values()) for (const d of n.deps) if (d.to) (parents.get(d.to) || parents.set(d.to, []).get(d.to)).push(n);
  const seen = new Set(start.map((n) => n.id));
  const queue = [...start];
  while (queue.length) for (const p of parents.get(queue.pop().id) || []) if (!seen.has(p.id)) { seen.add(p.id); queue.push(p); }
  return new Set([...seen].map((id) => graph.nodes.get(id).name));
}

/** For every installed package: which direct dependencies bring it in, and the shortest chain from each. */
function reachability(graph, rows) {
  const reached = new Set();
  const walk = (start, peers) => {
    const prev = new Map(start.map((id) => [id, null]));
    const queue = [...start];
    for (let i = 0; i < queue.length; i++) {
      for (const d of graph.nodes.get(queue[i]).deps) {
        if (!d.to || prev.has(d.to) || (d.kind === 'peer' && !peers(d.to))) continue;
        prev.set(d.to, queue[i]);
        queue.push(d.to);
      }
    }
    return prev;
  };
  const directIds = new Set(rows.map((r) => r.node.id));
  for (const id of walk([...directIds], () => false).keys()) reached.add(id);
  const onlyPeer = (id) => !reached.has(id);
  const peerOnly = new Set([...graph.nodes.values()].filter((n) => !reached.has(n.id)).map((n) => n.name));

  const via = new Map();
  const subtree = new Map();
  for (const row of rows) {
    const prev = walk([row.node.id], onlyPeer);
    subtree.set(row.key, prev);
    for (const id of prev.keys()) (via.get(id) || via.set(id, []).get(id)).push(row.key);
  }
  const chain = (key, id) => {
    const out = [];
    for (let cur = id; cur; cur = subtree.get(key).get(cur)) { const n = graph.nodes.get(cur); out.unshift(`${n.name}@${n.version}`); }
    return out;
  };
  return { via, subtree, chain, directIds, peerOnly };
}

function collectVulns(graph, db, reach) {
  const out = new Map();
  for (const n of graph.nodes.values()) {
    if (n.source !== 'registry') continue;
    for (const adv of db.match(n.name, n.version)) {
      const key = `${n.name}|${adv.id}`;
      const v = out.get(key) || out.set(key, { key, adv, versions: new Set(), prod: false, chains: new Map() }).get(key);
      v.versions.add(n.version);
      v.prod ||= n.prod;
      for (const d of reach.via.get(n.id) || []) if (!v.chains.has(d)) v.chains.set(d, reach.chain(d, n.id));
    }
  }
  return [...out.values()].map((v) => {
    const chains = [...v.chains.values()].sort((a, b) => a.length - b.length);
    return { key: v.key, adv: v.adv, versions: semver.sort([...v.versions]), prod: v.prod, direct: chains.some((c) => c.length === 1), directs: [...v.chains.keys()], chains: chains.slice(0, 6), chainCount: chains.length };
  });
}

/** For each installed version, the closest newer release this advisory does not affect. */
function patchedVersions(pack, db, adv, versions) {
  const hit = (v) => db.match(adv.name, v).some((a) => a.id === adv.id);
  const out = versions.map((from) => versionsOf(pack).filter((v) => semver.gt(v, from) && !semver.prerelease(v) && !hit(v)).at(-1)).filter(Boolean);
  return [...new Set(out)];
}

function describeDirect({ row, graph, packs, db, finder, reach, usage, project, targetOf }) {
  const pack = row.node.source === 'registry' ? packs.get(row.pkg) : null;
  const installed = new Map();
  for (const id of reach.subtree.get(row.key).keys()) {
    const n = graph.nodes.get(id);
    if (n.source === 'registry') for (const a of db.match(n.name, n.version)) installed.set(`${n.name}|${a.id}`, a.severity);
  }
  const fix = pack ? finder.plan(row.pkg, row.version, installed, config.minReleaseAgeDays) : { steps: [], remains: [...installed.keys()] };
  // Newer releases can bring problems of their own; say so instead of hiding it.
  const introducedBy = (keys) => [...keys].filter((k) => !installed.has(k)).map((k) => {
    const [name, id] = k.split('|');
    const a = db.byName.get(name)?.find((x) => x.id === id);
    return { name, id, title: a?.title, severity: a?.severity, url: a?.url };
  });
  for (const s of fix.steps) s.introduces = introducedBy(s.remains);
  const latest = pack?.latest || null;
  const own = [...installed.keys()].filter((k) => k.startsWith(`${row.pkg}|`));

  // What to move to when nothing is wrong: newest compatible release, then the newest major.
  const options = pack && semver.valid(row.version) ? finder.candidates(row.pkg, row.version, config.minReleaseAgeDays) : [];
  const cleanest = (list) => list.find((v) => !finder.residual(row.pkg, v).size) || list[0] || null;
  const safeUpdate = cleanest(options.filter((v) => diffType(row.version, v) !== 'major'));
  const majorUpdate = cleanest(options.filter((v) => diffType(row.version, v) === 'major'));
  const target = fix.steps.findLast((s) => s.target)?.target || safeUpdate || majorUpdate;
  const item = (to) => updateCommands(graph.manager, [{ name: row.name, pkg: row.pkg, target: to, workspaces: row.workspaces }]);
  const describe = (v) => ({ version: v, diff: diffType(row.version, v), date: pack.time?.[v]?.slice(0, 10) || null, ageDays: Math.floor(ageDays(pack, v)), commands: item(v), impact: impactOf(graph, packs, row.pkg, row.version, v, project.node), remains: [...finder.residual(row.pkg, v).keys()].filter((k) => installed.has(k)), introduces: introducedBy(finder.residual(row.pkg, v).keys()) });
  if (pack) targetOf.set(row.key, describe);
  const targets = [...new Set([...fix.steps.map((s) => s.target), safeUpdate, majorUpdate].filter(Boolean))]
    .map(describe)
    .sort((a, b) => semver.compare(a.version, b.version));

  return {
    key: row.key, name: row.name, pkg: row.pkg, installed: row.version, latest, source: row.node.source,
    workspaces: row.workspaces, prod: row.workspaces.some((w) => w.kind !== 'dev'),
    diff: latest && semver.valid(row.version) ? diffType(row.version, latest) : 'none',
    installedAt: pack?.time?.[row.version]?.slice(0, 10) || null, latestAt: latest ? pack.time?.[latest]?.slice(0, 10) || null : null,
    behind: latest && semver.valid(row.version) ? versionsOf(pack).filter((v) => !semver.prerelease(v) && semver.gt(v, row.version) && semver.lte(v, latest)).length : 0,
    description: pack?.description?.slice(0, 300) || null, license: pack?.license || null, homepage: pack?.homepage || null,
    repo: pack?.repo ? `https://github.com/${pack.repo.owner}/${pack.repo.repo}` : null,
    deprecated: pack?.versions[row.version]?.deprecated || row.node.deprecated || null,
    ownVulns: own, nestedVulns: [...installed.keys()].filter((k) => !own.includes(k)), risk: weight(installed),
    fix, recommended: target, targets,
    dependents: impactOf(graph, packs, row.pkg, row.version, row.version, null).dependents.slice(0, 40),
    usage: usage.byName.get(row.name) || null,
  };
}

/** Other majors that would also help, best first: the way out when the best one does not fit the rest. */
function otherMajors(finder, p, from, best) {
  const now = weight(finder.residual(p.pkg, from));
  const newest = new Map();
  for (const v of finder.candidates(p.pkg, p.installed, config.minReleaseAgeDays)) {
    if (compatible(from, v) || compatible(best, v) || compatible(v, best)) continue;
    const line = semver.major(v) || `0.${semver.minor(v)}`;
    if (!newest.has(line)) newest.set(line, { v, w: weight(finder.residual(p.pkg, v)) });
  }
  return [...newest.values()].filter((x) => x.w < now).sort((x, y) => x.w - y.w || semver.compare(x.v, y.v)).slice(0, 6).map((x) => x.v);
}

function buildPlan({ graph, targetOf, packages, vulns, packs, db, finder, reach, installed }) {
  const manager = graph.manager;
  const byKey = new Map(vulns.map((v) => [v.key, v]));
  const pkgOf = new Map(packages.map((p) => [p.key, p]));
  const refresh = { names: new Set(), directs: new Set() };
  for (const p of packages) {
    const s = p.fix.steps.find((x) => x.kind === 'refresh');
    if (!s) continue;
    refresh.directs.add(p.name);
    const fixed = new Set(s.resolves);
    for (const id of reach.subtree.get(p.key).keys()) {
      const n = graph.nodes.get(id);
      if (n.name === p.pkg || n.source !== 'registry') continue;
      if ([...finder.residual(n.name, n.version).keys()].some((k) => fixed.has(k))) refresh.names.add(n.name);
    }
  }

  // Each package was judged on its own so far. Now make the versions agree with each other: first inside
  // the current majors, then with majors, dragging along whatever has to move at the same time.
  const hostile = new Set(vulns.filter((v) => v.malware).map((v) => v.name));
  const aligner = new Aligner({ packages: packages.filter((p) => !hostile.has(p.pkg)), packs, finder, minAgeDays: config.minReleaseAgeDays });
  const goalsOf = (f) => packages.map((p) => ({ key: p.key, options: f(p) })).filter((g) => g.options.length);
  const isMinor = (s) => s.kind === 'patch' || s.kind === 'minor';
  const small = aligner.reach(aligner.start, goalsOf((p) => p.fix.steps.filter(isMinor).map((s) => s.target)), { minorOnly: true });
  const big = aligner.reach(small.state, goalsOf((p) => {
    const step = p.fix.steps.find((s) => s.kind === 'major');
    const missed = small.blocked.find((b) => b.key === p.key);
    return [...(step ? [step.target, ...otherMajors(finder, p, small.state.get(p.key), step.target)] : []), ...(missed ? [missed.to] : [])];
  }));
  const states = { refresh: aligner.start, minor: small.state, major: big.state };

  /** What is still wrong below a package at a given version, once nested packages are refreshed. */
  const leftAt = (p, version) => (version && version !== p.installed ? [...finder.residual(p.pkg, version).keys()] : p.fix.steps.find((s) => s.kind === 'refresh')?.remains || [...p.ownVulns, ...p.nestedVulns]);
  const moveItem = (key, to, before) => {
    const p = pkgOf.get(key);
    if (!p.targets.some((t) => t.version === to)) p.targets = [...p.targets, targetOf.get(key)(to)].sort((x, y) => semver.compare(x.version, y.version));
    const left = new Set(leftAt(p, to));
    return { key, name: p.name, from: p.installed, to, kind: diffType(p.installed, to), prod: p.prod, resolves: leftAt(p, before?.get(key)).filter((k) => !left.has(k)), introduces: p.targets.find((t) => t.version === to).introduces, also: finder.leftovers(p.pkg, to, installed) };
  };
  const byBenefit = (x, y) => y.resolves.length - x.resolves.length || x.name.localeCompare(y.name);
  const commandsFor = (list, options) => {
    const updates = updateCommands(manager, list.map((x) => { const p = pkgOf.get(x.key); return { name: p.name, pkg: p.pkg, target: x.to, workspaces: p.workspaces }; }), options);
    // yarn 1 re-resolves everything below an upgraded package on its own.
    const also = manager === 'yarn' ? [] : [...new Set(list.flatMap((x) => x.also || []))].sort();
    return [...updates, ...refreshCommands(manager, also, [])];
  };
  /** One stage of the plan: every group in it can be applied without the others. */
  const stage = (from, to) => aligner.groups(from, to).map((keys) => {
    const items = aligner.complete(keys, to).map((k) => moveItem(k, to.get(k), from)).sort(byBenefit);
    return { items, resolves: [...new Set(items.flatMap((i) => i.resolves))], commands: commandsFor(items, { linked: items.length > 1 }), guide: angularSteps(manager, items) };
  }).sort((x, y) => y.resolves.length - x.resolves.length || x.items[0].name.localeCompare(y.items[0].name));
  const flat = (groups) => [...new Map(groups.flatMap((g) => g.items).map((i) => [i.key, i])).values()];
  /** Safe updates go into as few commands as possible; only linked packages with mixed pinning need their own. */
  const batch = (groups) => {
    const styles = (g) => new Set(g.items.flatMap((i) => pkgOf.get(i.key).workspaces.map((w) => w.exact))).size;
    const own = groups.filter((g) => g.items.length > 1 && styles(g) > 1);
    const rest = groups.filter((g) => !own.includes(g));
    return [...own.flatMap((g) => g.commands), ...(rest.length ? commandsFor(flat(rest), { force: rest.some((g) => g.items.length > 1) }) : [])];
  };
  const minorGroups = stage(states.refresh, states.minor), majorGroups = stage(states.minor, states.major);
  const minor = flat(minorGroups), major = flat(majorGroups);
  const named = (list) => list.map((b) => ({ ...b, name: pkgOf.get(b.key).name, from: pkgOf.get(b.key).installed }));
  const blocked = named(big.blocked);

  // What each stage really clears: a vulnerability is gone only once no direct dependency brings it in any more.
  const known = vulns.filter((v) => v.directs.length).map((v) => v.key);
  const cleared = {};
  let open = new Set(known);
  for (const [name, state] of Object.entries(states)) {
    const left = new Set(packages.flatMap((p) => leftAt(p, state.get(p.key))));
    cleared[name] = [...open].filter((k) => !left.has(k));
    open = new Set([...open].filter((k) => left.has(k)));
  }
  for (const p of packages) p.fix.remains = leftAt(p, states.major.get(p.key));

  // A problem is solved only when every direct dependency that brings it in has an answer.
  const stuck = new Set(packages.flatMap((p) => p.fix.remains));
  for (const v of vulns) if (!v.directs.length) stuck.add(v.key);
  const pins = new Map();
  const unfixable = [...stuck].map((k) => {
    const v = byKey.get(k);
    if (!v) return null;
    const pack = packs.get(v.name);
    const nested = v.chains.some((c) => c.length > 1);
    let pin = null;
    if (nested && !v.direct && pack) {
      // Per installed version, stay as close to it as possible.
      for (const from of v.versions) {
        const clean = versionsOf(pack).filter((x) => semver.gt(x, from) && !semver.prerelease(x) && !db.match(v.name, x).length);
        const near = clean.filter((x) => semver.satisfies(x, `^${from}`))[0] || clean.at(-1);
        if (near) { pin = near; pins.set(v.name, [...(pins.get(v.name) || []), { from, target: near }]); }
      }
    }
    return { key: k, name: v.name, id: v.id, severity: v.severity, directs: packages.filter((p) => p.fix.remains.includes(k)).map((p) => p.key), override: pin };
  }).filter(Boolean);
  const pinList = [...pins].flatMap(([name, list]) => {
    const uniq = [...new Map(list.map((x) => [x.from, x])).values()];
    return new Set(uniq.map((x) => x.target)).size > 1 ? uniq.map((x) => ({ key: `${name}@${x.from}`, target: x.target })) : [{ key: name, target: uniq[0].target }];
  });

  // Malware is never updated in place: the package goes, whatever newer releases exist.
  const remove = [...hostile].map((name) => {
    const own = packages.filter((p) => p.pkg === name);
    const via = [...new Set(vulns.filter((v) => v.name === name).flatMap((v) => v.directs))].filter((k) => !own.some((p) => p.key === k));
    return {
      name, resolves: vulns.filter((v) => v.name === name).map((v) => v.key), commands: own.flatMap((p) => removeCommands(manager, p.name, p.workspaces)),
      via, viaCommands: via.flatMap((k) => { const p = pkgOf.get(k); return p ? removeCommands(manager, p.name, p.workspaces) : []; }),
    };
  });

  // Newer releases that have nothing to do with vulnerabilities, kept apart from the plan above. A small security
  // fix does not hide that a new major is out, so majors are looked for in every package.
  const moved = new Set([...minor, ...major].map((x) => x.key));
  const newest = (kind) => goalsOf((p) => (kind === 'minor' && moved.has(p.key) ? [] : p.targets.filter((t) => (kind === 'major') === (t.diff === 'major')).map((t) => t.version).reverse().slice(0, 1)));
  const easy = aligner.reach(states.major, newest('minor'), { minorOnly: true, fixed: moved });
  const hard = aligner.reach(states.major, newest('major'));
  const routineMinor = stage(states.major, easy.state), routineMajor = stage(states.major, hard.state);

  // The version to show as "recommended" is the one the plan ends up with, not what suits the package alone.
  for (const p of packages) {
    if (!aligner.byKey.has(p.key)) continue;
    const at = [states.major, easy.state, hard.state].map((s) => s.get(p.key)).find((v) => v !== p.installed) || null;
    p.recommended = at;
    if (at && !p.targets.some((t) => t.version === at)) p.targets = [...p.targets, targetOf.get(p.key)(at)].sort((x, y) => semver.compare(x.version, y.version));
  }
  return {
    remove,
    refresh: { names: [...refresh.names].sort(), resolves: cleared.refresh, commands: refreshCommands(manager, [...refresh.names].sort(), refresh.directs) },
    minor: { items: minor, groups: minorGroups, resolves: cleared.minor, commands: batch(minorGroups) },
    major: { items: major, groups: majorGroups, resolves: cleared.major },
    blocked,
    unfixable: { items: unfixable.filter((i) => !remove.some((x) => x.name === i.name && !x.via.length)), override: pinList.length ? overrideSnippet(manager, pinList) : null },
    routineMinor: { items: flat(routineMinor), groups: routineMinor, commands: batch(routineMinor) },
    routineMajor: { items: flat(routineMajor), groups: routineMajor, blocked: named(hard.blocked) },
  };
}

function findAlerts({ graph, packs, failed, packages, unresolved, project, estimated, reach }) {
  const alerts = [];
  const add = (type, items) => { if (items.length) alerts.push({ type, items }); };
  const uniq = (list) => [...new Map(list.map((x) => [`${x.name}@${x.version}`, x])).values()].sort((a, b) => Number(b.direct) - Number(a.direct) || a.name.localeCompare(b.name));
  const nodes = [...graph.nodes.values()].map((n) => ({ n, pack: n.source === 'registry' ? packs.get(n.name) : null, base: { name: n.name, version: n.version, direct: reach.directIds.has(n.id), prod: n.prod, via: (reach.via.get(n.id) || []).slice(0, 4) } }));

  if (estimated) alerts.push({ type: 'no-lockfile', items: [] });
  if (project.binaryBunLock) alerts.push({ type: 'bun-binary', items: [] });
  if (project.otherLockfiles.length) alerts.push({ type: 'many-lockfiles', items: project.otherLockfiles.map((f) => ({ name: f })) });
  add('removed-version', uniq(nodes.filter(({ n, pack }) => pack && !pack.versions[n.version]).map((x) => x.base)));
  add('young', uniq(nodes.filter(({ n, pack }) => pack && ageDays(pack, n.version) < 7).map((x) => ({ ...x.base, note: `${Math.floor(ageDays(x.pack, x.n.version))}` }))));
  add('unusual-source', uniq(nodes.filter(({ n }) => n.source !== 'registry').map((x) => ({ ...x.base, note: `${x.n.source}: ${redact(x.n.resolved)}` }))));
  add('not-found', uniq(nodes.filter(({ n }) => failed.some((f) => f.name === n.name && f.status === 404)).map((x) => x.base)));
  add('install-scripts', uniq(nodes.filter(({ n, pack }) => n.installScript || pack?.versions[n.version]?.scripts).map((x) => x.base)));
  add('deprecated', uniq(nodes.map((x) => ({ ...x.base, note: x.pack?.versions[x.n.version]?.deprecated || x.n.deprecated })).filter((x) => x.note).map((x) => ({ ...x, note: String(x.note) }))));
  add('stale', packages.filter((p) => p.latestAt && Date.now() - Date.parse(p.latestAt) > 2 * 365 * 86400_000).map((p) => ({ name: p.name, version: p.installed, direct: true, prod: p.prod, via: [], note: p.latestAt })));
  add('unused', packages.filter((p) => p.usage && !p.usage.count && !p.usage.configs.length && !p.usage.scripts.length && !/^@types\//.test(p.name) && !p.dependents.length).map((p) => ({ name: p.name, version: p.installed, direct: true, prod: p.prod, via: [] })));
  add('missing', unresolved.filter((u) => !u.optional).map((u) => ({ name: u.name, version: u.spec, direct: true, via: [] })));
  return alerts;
}
const redact = (u) => String(u || '').replace(/\/\/[^/@]+@/, '//').slice(0, 200);
