/**
 * Works out the smallest change that removes the vulnerabilities reachable from a direct dependency.
 *
 * `residual(name, version)` = the vulnerabilities you would still have after installing that version with
 * every nested package at the version npm would pick today (the newest one its parent allows). If that is
 * empty for the installed version, refreshing the lockfile is enough; otherwise the direct dependency
 * itself has to move.
 */
import semver from 'semver';
import { WEIGHT, compatible, diffType, inRange } from './util.js';
import { versionsOf } from './registry.js';

export class FixFinder {
  /** @param {Set<string>} suspects names that are vulnerable or can lead to a vulnerable package */
  constructor(packs, db, suspects, peerOnly = new Set()) {
    Object.assign(this, { packs, db, suspects, peerOnly, memo: new Map(), picks: new Map() });
  }

  residual(name, version) {
    const key = `${name}@${version}`;
    if (!this.memo.has(key)) {
      const out = new Map();
      for (const n of this.resolve(name, version)) for (const a of this.db.match(n.name, n.version)) out.set(`${n.name}|${a.id}`, a.severity);
      this.memo.set(key, out);
    }
    return this.memo.get(key);
  }

  /** Every suspect package a fresh install of name@version would contain, with the range that asked for it. */
  resolve(name, version) {
    const seen = new Map([[`${name}@${version}`, { name, version, spec: null }]]);
    const queue = [...seen.values()];
    for (let i = 0; i < queue.length; i++) {
      const m = this.packs.get(queue[i].name)?.versions[queue[i].version];
      // Peers count only when nothing but a peer requirement pulls them in.
      const peers = Object.fromEntries(Object.entries(m?.peer || {}).filter(([n]) => this.peerOnly.has(n)));
      for (let [dep, spec] of Object.entries({ ...peers, ...m?.optional, ...m?.deps })) {
        const alias = /^npm:(@?[^@]+)@(.+)$/.exec(spec);
        if (alias) [, dep, spec] = alias;
        const v = this.suspects.has(dep) && this.pick(dep, spec);
        if (!v || seen.has(`${dep}@${v}`)) continue;
        const n = { name: dep, version: v, spec };
        seen.set(`${dep}@${v}`, n);
        queue.push(n);
      }
    }
    return queue;
  }

  /** The version npm installs for a range: `latest` when it fits, else the newest that is not deprecated. */
  pick(name, spec) {
    const key = `${name}@${spec}`;
    if (!this.picks.has(key)) {
      const pack = this.packs.get(name);
      const fits = pack ? versionsOf(pack).filter((v) => semver.satisfies(v, spec, { loose: true })) : [];
      this.picks.set(key, fits.includes(pack?.latest) ? pack.latest : fits.find((v) => !pack.versions[v].deprecated) || fits[0] || null);
    }
    return this.picks.get(key);
  }

  /**
   * Nested packages that stay at an old, vulnerable version after moving to name@version, because the
   * lockfile keeps whatever still fits. They need an explicit refresh as well.
   */
  leftovers(name, version, installedVersions) {
    const out = new Set();
    for (const n of this.resolve(name, version)) {
      if (!n.spec) continue;
      for (const v of installedVersions.get(n.name) || []) {
        if (v !== n.version && semver.satisfies(v, n.spec, { loose: true }) && weight(this.residual(n.name, v)) + this.db.match(n.name, v).length > weight(this.residual(n.name, n.version))) out.add(n.name);
      }
    }
    return [...out];
  }

  /**
   * @param installed Map of `name|advisory` -> severity actually present below this dependency
   * @returns {{ steps: object[], remains: string[] }} each step strictly improves on the one before
   */
  plan(name, version, installed, minAgeDays) {
    const steps = [];
    let left = installed;
    const take = (kind, target, residual) => {
      const after = new Map(residual);
      if (weight(after) >= weight(left)) return;
      steps.push({ kind, target, resolves: [...left.keys()].filter((k) => !after.has(k)), remains: [...after.keys()] });
      left = after;
    };
    if (!installed.size) return { steps, remains: [] };
    take('refresh', null, this.residual(name, version));
    if (left.size) {
      const options = this.candidates(name, version, minAgeDays).map((v) => ({ v, r: this.residual(name, v) }));
      const pick = (list) => list.reduce((a, b) => (!a || weight(b.r) < weight(a.r) ? b : a), null);
      const same = pick(options.filter((o) => compatible(version, o.v)));
      if (same) take(diffType(version, same.v), same.v, same.r);
      if (left.size) {
        // Closest major that helps the most, at its newest release.
        const majors = options.filter((o) => !compatible(version, o.v));
        const lowest = Math.min(...majors.map((o) => weight(o.r)));
        const good = majors.filter((o) => weight(o.r) === lowest);
        const nearest = good.at(-1);
        const any = nearest && good.find((o) => compatible(nearest.v, o.v));
        if (any) take('major', any.v, any.r);
      }
    }
    return { steps, remains: [...left.keys()] };
  }

  /** Stable, not deprecated, not newer than `latest`, old enough. Newest first. */
  candidates(name, version, minAgeDays = 0) {
    const pack = this.packs.get(name);
    if (!pack) return [];
    const stable = versionsOf(pack).filter((v) =>
      semver.gt(v, version) && !semver.prerelease(v) && !pack.versions[v].deprecated && !(pack.latest && semver.valid(pack.latest) && semver.gt(v, pack.latest)));
    const aged = stable.filter((v) => ageDays(pack, v) >= minAgeDays);
    // A fresh release is still offered when nothing older removes the problem.
    const fresh = stable.filter((v) => !aged.includes(v));
    const cleanAged = aged.some((v) => !this.residual(name, v).size);
    return cleanAged || !fresh.length ? aged : stable;
  }
}

export const weight = (m) => [...m.values()].reduce((s, sev) => s + (WEIGHT[sev] || 1), 0);

export function ageDays(pack, version) {
  const t = pack?.time?.[version];
  return t ? (Date.now() - Date.parse(t)) / 86400_000 : Infinity;
}

/** What the version you move to demands, and who in the tree would disagree with it. */
export function impactOf(graph, packs, name, from, to, projectNode) {
  const pack = packs.get(name);
  const target = pack?.versions[to] || {};
  const current = pack?.versions[from] || {};
  const directs = new Set(graph.roots.flatMap((r) => r.deps.map((d) => d.name)));

  const blockedBy = [];
  const seen = new Set();
  for (const n of graph.nodes.values()) {
    const range = packs.get(n.name)?.versions[n.version]?.peer?.[name];
    if (!range || seen.has(`${n.name}@${n.version}`) || inRange(to, range) || !inRange(from, range)) continue;
    seen.add(`${n.name}@${n.version}`);
    const p = packs.get(n.name);
    const ok = versionsOf(p).filter((v) => !semver.prerelease(v) && semver.gt(v, n.version) && (!p.versions[v].peer?.[name] || inRange(to, p.versions[v].peer[name])));
    blockedBy.push({ name: n.name, version: n.version, range, direct: directs.has(n.name), compatibleFrom: ok.at(-1) || null, compatibleLatest: ok[0] || null });
  }

  const needs = [];
  for (const [peer, range] of Object.entries(target.peer || {})) {
    const have = [...graph.nodes.values()].filter((n) => n.name === peer).map((n) => n.version);
    const optional = !!target.peerMeta?.[peer]?.optional;
    if (have.length ? !have.some((v) => inRange(v, range)) : !optional) needs.push({ name: peer, range, installed: have[0] || null });
  }

  let node = null;
  if (target.node && target.node !== '*') {
    const min = projectNode && semver.validRange(projectNode) ? semver.minVersion(projectNode)?.version : null;
    node = { requires: target.node, before: current.node || null, project: projectNode || null, ok: min ? inRange(min, target.node) : null };
  }

  const dependents = [];
  for (const n of graph.nodes.values()) {
    for (const d of n.deps) {
      const t = d.to && graph.nodes.get(d.to);
      if (t?.name === name && t.version === from && d.kind !== 'peer') dependents.push(`${n.name}@${n.version}`);
    }
  }

  const before = { ...current.deps };
  const after = { ...target.deps };
  const deps = {
    added: Object.keys(after).filter((k) => !(k in before)).map((k) => `${k}@${after[k]}`),
    removed: Object.keys(before).filter((k) => !(k in after)),
    changed: Object.keys(after).filter((k) => k in before && before[k] !== after[k]).map((k) => ({ name: k, from: before[k], to: after[k] })),
  };
  return { from, to, diff: diffType(from, to), node, blockedBy, needs, dependents: [...new Set(dependents)], deps, newInstallScript: !!target.scripts && !current.scripts };
}
