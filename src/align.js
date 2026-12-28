/**
 * Packages such as @angular/* or react + react-dom + next demand matching versions of each other (peer
 * dependencies), so an update has to move the whole group. This finds versions that satisfy everyone.
 *
 * A state maps each direct dependency to a version. Goals are the versions we want for security; whenever
 * one package's peer range rejects another package's version, one of the two is raised until nobody
 * objects. Versions only go up, so the search ends; when it runs into a wall the goal is reported as
 * blocked, together with the package that stands in the way.
 */
import semver from 'semver';
import { compatible, inRange } from './util.js';
import { versionsOf } from './registry.js';
import { weight } from './fixes.js';

const BUDGET = 600;

/** Must share a major with the other package, although neither says so in its manifest. */
const SAME_MAJOR = {
  '@angular/cli': '@angular/core', '@angular/cdk': '@angular/core', '@angular/material': '@angular/core', 'angular-eslint': '@angular/cli',
  '@types/react': 'react', '@types/react-dom': 'react-dom', 'eslint-config-next': 'next',
};

export class Aligner {
  /** @param packages rows with { key, name, pkg, installed, source, workspaces } */
  constructor({ packages, packs, finder, minAgeDays = 0 }) {
    Object.assign(this, { packs, finder, minAgeDays, deep: true, memo: new Map(), names: new Map() });
    this.rows = packages.filter((p) => p.source === 'registry' && semver.valid(p.installed) && packs.has(p.pkg));
    this.byKey = new Map(this.rows.map((p) => [p.key, p]));
    this.start = new Map(this.rows.map((p) => [p.key, p.installed]));
    // Who could ever object to whom: a peer name asked for by any release, installed in the same workspace.
    const together = (a, b) => a.workspaces.some((x) => b.workspaces.some((y) => x.path === y.path || x.path === '.' || y.path === '.'));
    this.pairs = [];
    for (const x of this.rows) {
      const deps = new Set(Object.values(packs.get(x.pkg).versions).flatMap((v) => Object.keys(v.deps || {})));
      const peers = new Set([SAME_MAJOR[x.name], ...this.peerNames(x.pkg), ...[...deps].flatMap((d) => [...this.peerNames(d)])]);
      for (const y of this.rows) if (x !== y && peers.has(y.name) && together(x, y)) this.pairs.push([x, y]);
    }
    // A mismatch the project already lives with must not block an update.
    this.tolerated = new Set(this.violations(this.start).map(({ x, y }) => `${x.key} ${y.key}`));
  }

  peerNames(pkg) {
    if (!this.names.has(pkg)) this.names.set(pkg, new Set(Object.values(this.packs.get(pkg)?.versions || {}).flatMap((v) => Object.keys(v.peer || {}))));
    return this.names.get(pkg);
  }

  /** What x at a version, and the packages it brings with it (eslint plugins inside a shared config), demand of y. */
  ranges(x, version, y) {
    const id = `${x.key} ${version} ${y.name} ${this.deep}`;
    if (!this.memo.has(id)) {
      const m = this.packs.get(x.pkg).versions[version] || {};
      const out = [m.peer?.[y.name]];
      if (SAME_MAJOR[x.name] === y.name) out.push(`^${semver.major(version)}.0.0-0`);
      // A package that depends on y directly gives its helpers their own copy.
      if (this.deep && !m.deps?.[y.name]) {
        for (const [dep, spec] of Object.entries(m.deps || {})) {
          if (this.peerNames(dep).has(y.name)) out.push(this.packs.get(dep).versions[this.finder.pick(dep, spec)]?.peer?.[y.name]);
        }
      }
      this.memo.set(id, [...new Set(out.filter(Boolean))]);
    }
    return this.memo.get(id);
  }

  objection(x, vx, y, vy) { return this.ranges(x, vx, y).find((r) => !inRange(vy, r)); }

  violations(state) {
    const out = [];
    for (const [x, y] of this.pairs) {
      if (this.tolerated?.has(`${x.key} ${y.key}`)) continue;
      const range = this.objection(x, state.get(x.key), y, state.get(y.key));
      if (range) out.push({ x, y, range });
    }
    return out;
  }

  /** Releases a package may move up to, for one purpose; a few good ones rather than hundreds. */
  options(row, from, accept, { minorOnly, fixed }) {
    if (fixed?.has(row.key)) return [];
    const { finder } = this;
    const fits = (v) => semver.gt(v, from) && (!minorOnly || compatible(row.installed, v)) && accept(v);
    let list = finder.candidates(row.pkg, row.installed, this.minAgeDays).filter(fits);
    // Nothing old enough fits: a fresh release is still better than a broken group.
    // So is a release line its authors have retired (eslint 9).
    const { versions } = this.packs.get(row.pkg);
    if (!list.length) {
      const any = versionsOf(this.packs.get(row.pkg)).filter((v) => !semver.prerelease(v) && fits(v));
      list = any.filter((v) => !versions[v].deprecated);
      if (!list.length) list = any;
    }
    const newest = new Map(); // one per minor line
    for (const v of list) { const line = `${semver.major(v)}.${semver.minor(v)}`; if (!newest.has(line)) newest.set(line, v); }
    const now = weight(finder.residual(row.pkg, from));
    const worse = (v) => Number(weight(finder.residual(row.pkg, v)) > now);
    const line = (v) => (semver.major(v) ? semver.major(v) * 1000 : semver.minor(v));
    // Do not add vulnerabilities, stay on the closest major, take its newest release.
    return [...newest.values()].sort((a, b) => worse(a) - worse(b) || line(a) - line(b) || semver.rcompare(a, b)).slice(0, 12);
  }

  waysOut({ x, y }, state, limits) {
    const vx = state.get(x.key), vy = state.get(y.key);
    const raiseY = this.options(y, vy, (v) => !this.objection(x, vx, y, v), limits).map((v) => [y.key, v]);
    const raiseX = this.options(x, vx, (v) => !this.objection(x, v, y, vy), limits).map((v) => [x.key, v]);
    // The side that fell behind is the natural one to move.
    return [...raiseY, ...raiseX];
  }

  /** Raise packages until nobody objects. Returns the new state, or null with `this.blame` set. */
  settle(state, limits = {}) {
    let left = BUDGET;
    const blame = new Map();
    const seen = new Set();
    const go = (s) => {
      const id = [...s.values()].join();
      if (left-- <= 0 || seen.has(id)) return null;
      seen.add(id);
      let best = null;
      for (const v of this.violations(s)) {
        const ways = this.waysOut(v, s, limits);
        if (!best || ways.length < best.ways.length) best = { v, ways };
        if (!ways.length) {
          const k = `${v.x.key} ${v.y.key}`;
          const b = blame.get(k) || blame.set(k, { n: 0, by: { key: v.x.key, name: v.x.name, version: s.get(v.x.key), needs: v.y.name, range: v.range, have: s.get(v.y.key) } }).get(k);
          b.n++;
          return null;
        }
      }
      if (!best) return s;
      for (const [key, version] of best.ways) {
        const done = go(new Map(s).set(key, version));
        if (done) return done;
      }
      return null;
    };
    const done = go(state);
    this.blame = done ? null : [...blame.values()].sort((a, b) => b.n - a.n)[0]?.by || null;
    return done;
  }

  /**
   * Reach as many goals as possible.
   * @param goals [{ key, options: [version, ...] }] most important first, best version first
   * @returns {{ state: Map, blocked: object[] }}
   */
  reach(start, goals, limits) {
    const raise = (state, key, v) => (semver.gt(v, state.get(key)) ? new Map(state).set(key, v) : state);
    const known = goals.filter((g) => this.byKey.has(g.key) && g.options.length);
    const all = this.settle(known.reduce((s, g) => raise(s, g.key, g.options[0]), start), limits);
    if (all) return { state: all, blocked: [] };
    let state = start;
    const blocked = [];
    for (const g of known) {
      let done = null, why = null;
      // Second round: accept that a helper package complains, which npm only warns about.
      for (const deep of [true, false]) {
        this.deep = deep;
        for (const v of g.options) {
          done = this.settle(raise(state, g.key, v), limits);
          if (done) break;
          why = this.blame || why;
        }
        this.deep = true;
        if (done) break;
      }
      if (done) for (const { x, y } of this.violations(done)) this.tolerated.add(`${x.key} ${y.key}`);
      if (done) state = done; else blocked.push({ key: g.key, to: g.options[0], by: why });
    }
    return { state, blocked };
  }

  /** Split the moves between two states into groups that can each be applied on their own. */
  groups(from, to) {
    const moved = [...to.keys()].filter((k) => to.get(k) !== from.get(k));
    const parent = new Map(moved.map((k) => [k, k]));
    const root = (k) => (parent.get(k) === k ? k : root(parent.get(k)));
    for (const [x, y] of this.pairs) {
      if (!parent.has(x.key) || !parent.has(y.key) || this.tolerated.has(`${x.key} ${y.key}`)) continue;
      if (this.objection(x, to.get(x.key), y, from.get(y.key)) || this.objection(x, from.get(x.key), y, to.get(y.key))) parent.set(root(x.key), root(y.key));
    }
    return [...Map.groupBy(moved, root).values()];
  }

  /** A group may also lean on smaller moves planned earlier; add those so it works on its own. */
  complete(keys, final) {
    const state = new Map(this.start);
    for (const k of keys) state.set(k, final.get(k));
    for (;;) {
      const next = this.violations(state).flatMap(({ x, y }) => [x.key, y.key]).find((k) => state.get(k) !== final.get(k));
      if (!next) break;
      state.set(next, final.get(next));
    }
    return [...state.keys()].filter((k) => state.get(k) !== this.start.get(k));
  }
}
