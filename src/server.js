import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { config } from './config.js';
import { addProjects, browse, hostPath, pickedProjects, removeProject } from './library.js';
import { SCHEMA, analyze, loadGraph } from './analyze.js';
import { simulate } from './simulate.js';
import { diffOf, finishRun, override, readRun, restorePoint, saveRun, savePoint, startRun, undoRun } from './fix.js';
import { applyUpdate, hideApplied, lastApplied, undoApplied } from './apply.js';
import { FixFinder, impactOf } from './fixes.js';
import { Aligner } from './align.js';
import { AdvisoryDb } from './advisories.js';
import { getPackument, getPackuments } from './registry.js';
import { angularSteps, refreshCommands, updateCommands, isSafeName, isSafeVersion } from './commands.js';
import { whatsNew } from './changelog.js';
import { inRange, writeJson } from './util.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const HEADERS = {
  'content-security-policy': "default-src 'self'; connect-src 'self' http://localhost:* http://127.0.0.1:*; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin',
};

class ApiError extends Error { constructor(status, code, detail) { super(code); Object.assign(this, { status, code, detail }); } }

const jobs = new Map(); // project id -> { state, progress, error }
let projects = [];

async function refreshProjects() {
  projects = await pickedProjects();
  return projects;
}
async function projectById(id) {
  // The folder is re-read so that edits made since the last look are picked up.
  const p = (await refreshProjects()).find((x) => x.id === id);
  if (!p) throw new ApiError(404, 'project-not-found');
  if (p.error) throw new ApiError(422, p.error, p.detail);
  return p;
}
const reportFile = (id) => path.join(config.dataDir, 'reports', `${id}.json`);
const readReport = (id) => fs.readFile(reportFile(id), 'utf8').then(JSON.parse).then((r) => (r.schema === SCHEMA ? r : null)).catch(() => null);

// A few at a time: adding a folder can bring in dozens of projects at once.
const MAX_SCANS = 3;
let scanning = 0;
const waiting = [];

async function runScan(project) {
  const job = { state: 'running', progress: { step: 'tree' } };
  jobs.set(project.id, job);
  if (scanning >= MAX_SCANS) await new Promise((go) => waiting.push(go)); else scanning++;
  try {
    const report = await analyze(project, (p) => { job.progress = p; });
    await writeJson(reportFile(project.id), report);
    job.state = 'done';
  } catch (e) {
    console.error(`scan failed: ${project.path}:`, e);
    Object.assign(job, { state: 'failed', error: { code: e.code || 'scan-failed', detail: e.message } });
  } finally {
    // Hand the slot straight to the next one in line.
    const next = waiting.shift();
    if (next) next(); else scanning--;
  }
}

// Simulations are heavy; run them one after another.
let queue = Promise.resolve();
const serial = (fn) => { const run = queue.then(fn); queue = run.catch(() => {}); return run; };

const routes = {
  'GET /api/projects': async () => {
    await refreshProjects();
    return {
      root: hostPath('.'),
      projects: await Promise.all(projects.map(async (p) => {
        const r = await readReport(p.id);
        const job = jobs.get(p.id);
        return {
          id: p.id, name: p.name, path: p.path, error: p.error, lockfile: p.lockfile, directCount: p.directCount, workspaces: p.workspaces?.length || 0,
          scanning: job?.state === 'running',
          last: r && { scannedAt: r.scannedAt, verdict: r.verdict, severity: r.severity, outdated: r.totals.outdated, all: r.totals.all, changed: r.hash !== p.hash },
        };
      })),
    };
  },
  'POST /api/projects': async (_p, _q, body) => addProjects(body.path),
  'POST /api/projects/:id/remove': async ({ id }) => { await removeProject(id); return { ok: true }; },
  'GET /api/folders': async (_p, query) => browse(query.get('path') || '.'),
  'POST /api/projects/:id/scan': async ({ id }) => {
    const project = await projectById(id);
    if (jobs.get(id)?.state !== 'running') runScan(project);
    return { state: 'running' };
  },
  'GET /api/projects/:id/scan': async ({ id }) => jobs.get(id) || { state: 'idle' },
  'GET /api/projects/:id/report': async ({ id }) => {
    const project = await projectById(id);
    const report = await readReport(id);
    if (!report) throw new ApiError(404, 'no-report');
    return { ...report, host: hostPath(project.path), changed: report.hash !== project.hash, applied: await lastApplied(project) };
  },
  // Impact and release notes of moving one direct dependency to any version.
  'GET /api/projects/:id/update': async ({ id }, query) => {
    const project = await projectById(id);
    const report = await readReport(id);
    const p = report?.packages.find((x) => x.key === query.get('key'));
    const to = query.get('to');
    if (!p || p.source !== 'registry') throw new ApiError(404, 'package-not-found');
    const pack = await getPackument(p.pkg, true);
    if (!semver.valid(to) || !pack.versions[to]) throw new ApiError(400, 'bad-version');
    const { graph } = await loadGraph(project);
    const { packs } = await getPackuments(new Set([...graph.nodes.values()].filter((n) => n.source === 'registry').map((n) => n.name)), new Set(report.packages.map((x) => x.pkg)));
    packs.set(p.pkg, pack);
    const impact = impactOf(graph, packs, p.pkg, p.installed, to, project.node);
    // Linked packages have to move in the same command. The plan already knows the group for its own version.
    const groups = [...report.plan.major.groups, ...report.plan.minor.groups, ...report.plan.routineMinor.groups, ...report.plan.routineMajor.groups];
    const group = groups.find((g) => g.items.some((i) => i.key === p.key && i.to === to));
    let moves = group?.items;
    if (!moves) {
      const aligner = new Aligner({ packages: report.packages, packs, finder: new FixFinder(packs, new AdvisoryDb(), new Set()), minAgeDays: config.minReleaseAgeDays });
      const state = aligner.byKey.has(p.key) && aligner.settle(new Map(aligner.start).set(p.key, to), { fixed: new Set([p.key]) });
      moves = report.packages.filter((x) => x.key === p.key || (state && state.has(x.key) && state.get(x.key) !== x.installed))
        .map((x) => ({ key: x.key, name: x.name, from: x.installed, to: x.key === p.key ? to : state.get(x.key) }));
    }
    const together = moves.filter((i) => i.key !== p.key).map(({ key, name, from, to: next }) => ({ key, name, from, to: next }));
    const moving = new Map(together.map((x) => [x.name, x.to]));
    impact.blockedBy = impact.blockedBy.filter((b) => !(b.direct && moving.has(b.name)));
    impact.needs = impact.needs.filter((n) => !(moving.has(n.name) && inRange(moving.get(n.name), n.range)));
    const rows = new Map(report.packages.map((x) => [x.key, x]));
    return {
      impact, together,
      also: [...new Set(moves.flatMap((i) => i.also || []))],
      commands: group?.commands || updateCommands(graph.manager, moves.map((i) => ({ name: i.name, pkg: rows.get(i.key).pkg, target: i.to, workspaces: rows.get(i.key).workspaces })), { linked: moves.length > 1 }),
      guide: angularSteps(graph.manager, moves),
      versions: Object.keys(pack.versions).filter((v) => semver.gt(v, p.installed) && !semver.prerelease(v)).sort(semver.rcompare).slice(0, 150),
      news: await whatsNew(pack, p.installed, to),
    };
  },
  'POST /api/projects/:id/simulate': async ({ id }, _q, body) => {
    const { project, updates, refresh } = await updateRequest(id, body);
    return serial(() => simulate(project, { updates, refresh }));
  },
  // The only routes that write to the user's files.
  'POST /api/projects/:id/apply': async ({ id }, _q, body) => {
    const { project, report, updates, refresh } = await updateRequest(id, body);
    return serial(() => applyUpdate(project, { updates, refresh, manager: report.project.manager, force: body.force === true, quiet: body.quiet === true }));
  },
  'POST /api/projects/:id/undo': async ({ id }, _q, body) => {
    const project = await projectById(id);
    return serial(() => undoApplied(project, body.force === true));
  },
  // The repair is driven from the page, which talks to opencode on the user's computer. Here are the parts
  // that need the files: save points, the way back, and what changed.
  'GET /api/projects/:id/fix': async ({ id }) => ({ run: await readRun(id) }),
  'POST /api/projects/:id/fix/start': async ({ id }, _q, body) => { const p = await projectById(id); return serial(() => startRun(p, body)); },
  'POST /api/projects/:id/fix/save': async ({ id }, _q, body) => saveRun(id, body.run),
  'POST /api/projects/:id/fix/point': async ({ id }) => { const p = await projectById(id); return serial(() => savePoint(p)); },
  'POST /api/projects/:id/fix/restore': async ({ id }, _q, body) => { const p = await projectById(id); return serial(() => restorePoint(p, body.point)); },
  'POST /api/projects/:id/fix/override': async ({ id }, _q, body) => {
    const project = await projectById(id);
    const report = await readReport(id);
    if (!report) throw new ApiError(404, 'no-report');
    return serial(() => override(project, report.plan.unfixable.override, Array.isArray(body.names) ? body.names : null));
  },
  'POST /api/projects/:id/fix/finish': async ({ id }) => { const p = await projectById(id); return serial(() => finishRun(p)); },
  'POST /api/projects/:id/fix/undo': async ({ id }, _q, body) => { const p = await projectById(id); return serial(() => undoRun(p, body.force === true)); },
  'GET /api/projects/:id/fix/scripts': async ({ id }) => { const p = await projectById(id); const all = [p.pkg, ...p.workspaces.map((w) => w.pkg)]; return { scripts: all.map((x) => x.scripts || {}), angular: all.map((x) => x.dependencies?.['@angular/core']).find(Boolean) || null }; },
  'GET /api/projects/:id/fix/diff': async ({ id }) => { const p = await projectById(id); return { files: await serial(() => diffOf(p)) }; },
  'POST /api/projects/:id/applied/hide': async ({ id }) => { await hideApplied(id); return { ok: true }; },
};

/** Check what the page asks for against the saved report, so only known packages and real versions get through. */
async function updateRequest(id, body) {
  const project = await projectById(id);
  const report = await readReport(id);
  if (!report) throw new ApiError(404, 'no-report');
  if (report.hash !== project.hash) throw new ApiError(409, 'project-changed');
  const updates = (Array.isArray(body.updates) ? body.updates : []).map(({ key, to }) => {
    const p = report.packages.find((x) => x.key === key);
    if (!p || !isSafeName(p.name) || !isSafeName(p.pkg) || !isSafeVersion(to)) throw new ApiError(400, 'bad-update');
    return { name: p.name, pkg: p.pkg, target: to, workspaces: p.workspaces };
  });
  const refresh = (Array.isArray(body.refresh) ? body.refresh : []).filter(isSafeName);
  if (!updates.length && !refresh.length) throw new ApiError(400, 'bad-update');
  return { project, report, updates, refresh };
}

const compiled = Object.entries(routes).map(([k, fn]) => {
  const [method, pattern] = k.split(' ');
  return { method, fn, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[a-f0-9]{12})')}$`) };
});

/** Reject requests from other sites (CSRF) and names that merely resolve to this machine (DNS rebinding). */
function guard(req, isApi) {
  const host = (req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) throw new ApiError(403, 'bad-host');
  // The page itself holds no data and may be opened from a link anywhere; only the data behind it is private.
  if (!isApi) return;
  const site = req.headers['sec-fetch-site'];
  if (site && !['same-origin', 'none'].includes(site)) throw new ApiError(403, 'cross-site');
  if (req.method === 'POST' && !(req.headers['content-type'] || '').startsWith('application/json')) throw new ApiError(415, 'json-only');
}

async function readBody(req) {
  let size = 0;
  const parts = [];
  for await (const c of req) {
    if ((size += c.length) > 500_000) throw new ApiError(413, 'too-large');
    parts.push(c);
  }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(parts)) || {}; } catch { throw new ApiError(400, 'bad-json'); }
}

async function serveStatic(pathname, res) {
  const file = path.join(PUBLIC, path.normalize(pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(PUBLIC + path.sep)) throw new ApiError(404, 'not-found');
  const data = await fs.readFile(file).catch(() => { throw new ApiError(404, 'not-found'); });
  res.writeHead(200, { ...HEADERS, 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': file.includes('fonts') ? 'max-age=604800' : 'no-cache' });
  res.end(data);
}

export const server = http.createServer(async (req, res) => {
  const json = (status, body) => { res.writeHead(status, { ...HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/health') return json(200, { ok: true });
    const isApi = url.pathname.startsWith('/api/');
    guard(req, isApi);
    if (!isApi) return await serveStatic(decodeURIComponent(url.pathname), res);
    for (const r of compiled) {
      const m = r.method === req.method && r.re.exec(url.pathname);
      if (m) return json(200, await r.fn(m.groups || {}, url.searchParams, req.method === 'POST' ? await readBody(req) : {}));
    }
    throw new ApiError(404, 'not-found');
  } catch (e) {
    // Expected failures carry a status; anything else is a bug.
    const known = e.status && e.code;
    if (!known) console.error(e);
    json(known ? e.status : 500, { error: e.code || 'internal', detail: e.detail || (known ? null : e.message) });
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.requestTimeout = 0;
  // A long analysis must not make idle browser connections expire the moment they are used again.
  server.keepAliveTimeout = 60_000;
  server.listen(config.port, config.host, () => console.log(`npm-guard is ready: http://localhost:${config.port}  (folder: ${hostPath('.')})`));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(0));
}
