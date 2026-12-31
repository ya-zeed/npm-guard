/**
 * Save points for a project's own files, so that anything changed during a repair can be undone, git or not.
 * Contents are stored once per distinct file; a save point is a list of paths and hashes.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { sha, writeJson } from './util.js';

// Installed or generated: rebuilt by the package manager and the build, never part of a save point.
const NEVER = new Set(['node_modules', '.git', '.next', '.nuxt', '.angular', '.turbo', '.cache', '.svelte-kit', '.output', '.parcel-cache', '.pnpm-store', '.expo', '.vercel', '.gradle', '.idea', '.vs', '.nx', 'Pods', 'bower_components', 'coverage']);
const TOP_ONLY = new Set(['dist', 'build', 'out', 'target', 'www']); // real source folders can have these names further down
const MAX_FILE = 5_000_000, MAX_TOTAL = 1_500_000_000, MAX_FILES = 80_000;
const fail = (status, code, detail) => Object.assign(new Error(code), { status, code, detail });
const isSecret = (name) => /^\.env(\.|$)/.test(name) && !/\.(example|sample|template)$/.test(name);

const home = (id) => path.join(config.dataDir, 'fix', id);
const object = (id, hash) => path.join(home(id), 'objects', hash.slice(0, 2), hash);
const pointFile = (id, point) => path.join(home(id), 'points', `${point}.json`);

/** Every file of the project as { path: { hash, mode } }. `keep` receives the content of each. */
async function look(project, keep, measure = false) {
  const files = {};
  const skipped = [];
  let total = 0, n = 0;
  const tops = new Set([project.dir, ...project.workspaces.map((w) => path.join(project.dir, w.path))]);
  const walk = async (dir) => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (e) {
      if (dir === project.dir) throw e;
      skipped.push(`${path.relative(project.dir, dir)}/`);
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name), rel = path.relative(project.dir, full).split(path.sep).join('/');
      if (e.isDirectory()) {
        if (!NEVER.has(e.name) && !(tops.has(dir) && TOP_ONLY.has(e.name))) await walk(full);
      } else if (e.isFile() && !isSecret(e.name)) {
        // A file can disappear or be locked while a dev server or an editor is open; the rest still counts.
        let stat, data;
        try {
          stat = await fs.stat(full);
          if (stat.size > MAX_FILE) { skipped.push(rel); continue; }
          if (++n > MAX_FILES || (total += stat.size) > MAX_TOTAL) throw fail(422, 'too-large-to-save');
          if (!measure) data = await fs.readFile(full);
        } catch (e) {
          if (e.status) throw e;
          skipped.push(rel);
          continue;
        }
        if (measure) continue;
        const hash = sha(data);
        files[rel] = { hash, mode: stat.mode & 0o777 };
        await keep?.(hash, data);
      }
    }
  };
  try { await walk(project.dir); } catch (e) { throw e.status ? e : fail(403, 'folder-no-access', e.path); }
  return { files, skipped };
}

/** Fail before anything is thrown away when the project cannot be saved. */
export const canSave = (project) => look(project, null, true);

export async function save(project, point) {
  const id = project.id;
  const { files, skipped } = await look(project, async (hash, data) => {
    const file = object(id, hash);
    if (await fs.access(file).then(() => true, () => false)) return;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(`${file}.tmp`, data);
    await fs.rename(`${file}.tmp`, file);
  });
  await writeJson(pointFile(id, point), { files, skipped });
  return { files: Object.keys(files).length, skipped };
}
export const load = (id, point) => fs.readFile(pointFile(id, point), 'utf8').then(JSON.parse).catch(() => { throw fail(404, 'no-save-point'); });
export const content = (id, hash) => fs.readFile(object(id, hash));
export const forget = (id) => fs.rm(home(id), { recursive: true, force: true });

/** Paths that differ between two lists of files. */
export function compare(a, b) {
  const all = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  return all.filter((f) => a[f]?.hash !== b[f]?.hash).map((f) => ({ file: f, kind: !a[f] ? 'added' : !b[f] ? 'removed' : 'changed' }));
}
/** Files that could not be saved on one side say nothing about what changed: never report them, never delete them. */
function differ(from, to) {
  const unknown = [...from.skipped, ...to.skipped];
  return compare(from.files, to.files).filter(({ file }) => !unknown.some((u) => (u.endsWith('/') ? file.startsWith(u) : file === u)));
}
export const changedSince = async (project, point) => differ(await load(project.id, point), await look(project));

/** Follow no link on the way to a file: a folder may have been swapped for one since the save point. */
async function plainParent(project, rel) {
  let dir = project.dir;
  for (const part of path.dirname(rel).split('/').filter((x) => x !== '.')) {
    dir = path.join(dir, part);
    const s = await fs.lstat(dir).catch(() => null);
    if (!s) await fs.mkdir(dir);
    else if (!s.isDirectory()) throw fail(422, 'not-a-plain-file', rel);
  }
}

/** Put the files back as they were. What is there now is saved first under `backup`, so nothing is ever lost. */
export async function restore(project, point, backup) {
  const saved = await load(project.id, point), want = saved.files;
  await save(project, backup);
  const changes = differ(await load(project.id, backup), saved);
  for (const { file, kind } of changes) {
    if (file.split('/').includes('..')) throw fail(400, 'bad-path');
    const full = path.join(project.dir, file);
    await plainParent(project, file);
    if (kind === 'removed') { await fs.rm(full); continue; }
    const tmp = `${full}.npm-guard-tmp`;
    await fs.writeFile(tmp, await content(project.id, want[file].hash), { mode: want[file].mode });
    await fs.rename(tmp, full);
  }
  return changes;
}

/* ---------- differences, for reading ---------- */
/** Line diff with a little context: [{ at, lines: [[' ' | '+' | '-', text]] }]. */
export function lineDiff(before, after, context = 3) {
  const a = before.split('\n'), b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const n = endA - start, m = endB - start;
  const ops = a.slice(0, start).map((t) => [' ', t]);
  if (n * m > 4_000_000) ops.push(...a.slice(start, endA).map((t) => ['-', t]), ...b.slice(start, endB).map((t) => ['+', t]));
  else {
    const w = m + 1, lcs = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i * w + j] = a[start + i] === b[start + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) { ops.push([' ', a[start + i]]); i++; j++; }
      else if (i < n && (j >= m || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) ops.push(['-', a[start + i++]]);
      else ops.push(['+', b[start + j++]]);
    }
  }
  ops.push(...a.slice(endA).map((t) => [' ', t]));
  const hunks = [];
  let line = 1, open = null, quiet = 0;
  for (const [k, op] of ops.entries()) {
    if (op[0] !== ' ') {
      if (!open) {
        const from = Math.max(0, k - context);
        const lead = ops.slice(from, k).filter((o) => o[0] === ' ');
        open = { at: line - lead.length, lines: lead };
        hunks.push(open);
      }
      open.lines.push(op);
      quiet = 0;
    } else if (open) {
      open.lines.push(op);
      if (++quiet > context * 2) { open.lines.splice(-(quiet - context)); open = null; quiet = 0; }
    }
    if (op[0] !== '-') line++;
  }
  if (open && quiet > context) open.lines.splice(-(quiet - context));
  return hunks;
}

const LOCKS = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/;
export async function differences(project, point) {
  const from = (await load(project.id, point)).files;
  const out = [];
  for (const c of (await changedSince(project, point)).slice(0, 400)) {
    const row = { ...c, lock: LOCKS.test(c.file) };
    const before = from[c.file] ? await content(project.id, from[c.file].hash) : Buffer.alloc(0);
    const after = c.kind === 'removed' ? Buffer.alloc(0) : await fs.readFile(path.join(project.dir, c.file)).catch(() => Buffer.alloc(0));
    if (!row.lock && !before.includes(0) && !after.includes(0) && before.length + after.length < 600_000) {
      row.hunks = lineDiff(before.toString(), after.toString());
      row.plus = row.hunks.reduce((s, h) => s + h.lines.filter((l) => l[0] === '+').length, 0);
      row.minus = row.hunks.reduce((s, h) => s + h.lines.filter((l) => l[0] === '-').length, 0);
      if (row.plus + row.minus > 1500) row.hunks = null;
    }
    out.push(row);
  }
  return out;
}
