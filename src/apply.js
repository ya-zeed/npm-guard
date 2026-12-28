/**
 * Writes an update into the project: version ranges in package.json, and the matching package-lock.json.
 * Those are the only files it ever touches. Everything is tried in a throwaway folder first, a copy of each
 * file is kept, and node_modules is left alone: packages with native code must be installed by the user's
 * own system, not by this container.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { simulate } from './simulate.js';
import { refreshCommands } from './commands.js';
import { inRange, sha, writeJson } from './util.js';

const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const NPM_LOCKS = ['package-lock.json', 'npm-shrinkwrap.json'];
export const INSTALL = { npm: 'npm install', pnpm: 'pnpm install', yarn: 'yarn install', 'yarn-berry': 'yarn install', bun: 'bun install' };
const KEEP = 20;
const fail = (status, code, detail) => Object.assign(new Error(code), { status, code, detail });

/** The range to write for a new version, in the style of the old one. Null when the version is kept elsewhere. */
export function newSpec(old, target, peer = false) {
  if (/^(workspace|catalog|file|link|portal|patch|git[+:]|https?):/.test(old)) return null;
  const [, alias = '', range] = /^(npm:@?[^@]+@)?(.*)$/s.exec(old);
  if (peer) return inRange(target, range) ? old : `${alias}${range} || ^${target}`;
  if (/^=?v?\d+\.\d+\.\d+[\w.+-]*$/.test(range)) return alias + target;
  const style = /^([~^])\s*\d[\w.+-]*$/.exec(range)?.[1];
  if (style) return alias + style + target;
  return inRange(target, range) ? old : `${alias}^${target}`;
}

/** Replace string values in JSON text and leave every other character as it was. `edits`: [[section, name], value] */
export function editJson(text, edits) {
  const want = new Map(edits.map(([where, value]) => [JSON.stringify(where), value]));
  const cuts = [];
  const stack = []; // one entry per open object or array: { key }
  const token = /"(?:[^"\\]|\\.)*"|[{}[\],:]/g;
  let key = null, afterColon = false;
  for (let m; (m = token.exec(text));) {
    const t = m[0];
    if (t === '{' || t === '[') { stack.push({ key, array: t === '[' }); key = null; afterColon = false; }
    else if (t === '}' || t === ']') { stack.pop(); key = null; afterColon = false; }
    else if (t === ',') { key = null; afterColon = false; }
    else if (t === ':') afterColon = true;
    else if (!afterColon) { if (!stack.at(-1)?.array) key = JSON.parse(t); }
    else {
      const id = JSON.stringify([...stack.slice(1).map((s) => s.key), key]);
      if (want.has(id)) cuts.push([m.index, m.index + t.length, JSON.stringify(want.get(id))]);
    }
  }
  return cuts.reverse().reduce((s, [a, b, v]) => s.slice(0, a) + v + s.slice(b), text);
}

export const parse = (text) => JSON.parse(text.replace(/^\uFEFF/, ''));
/** Same indentation, line endings and final newline as the file had before. */
export function likeBefore(before, value) {
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const indent = /^[{[]\r?\n([ \t]+)/.exec(before.replace(/^\uFEFF/, ''))?.[1] ?? 2;
  return JSON.stringify(value, null, indent).replace(/\n/g, eol) + (/\n$/.test(before) ? eol : '');
}

/** The file as it is now. Links are refused: writing through one could end up outside the project. */
export async function readOwn(project, file) {
  const full = path.join(project.dir, file);
  const root = await fs.realpath(config.projectsDir);
  const real = await fs.realpath(full);
  if (!(await fs.lstat(full)).isFile() || !real.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) throw fail(422, 'not-a-plain-file', file);
  return fs.readFile(full, 'utf8');
}

export async function assertWritable(project, files) {
  try {
    for (const f of files) {
      await fs.access(path.join(project.dir, f), fs.constants.W_OK);
      await fs.access(path.dirname(path.join(project.dir, f)), fs.constants.W_OK);
    }
  } catch (e) { throw writeError(e); }
}
const writeError = (e) => (e.code === 'EROFS' ? fail(403, 'read-only') : ['EACCES', 'EPERM'].includes(e.code) ? fail(403, 'no-write-access') : e);

/** All files or none: if one cannot be written, those already written go back to what they were. */
export async function writeAll(project, changes) {
  const done = [];
  try {
    for (const c of changes) {
      const full = path.join(project.dir, c.file);
      if (await readOwn(project, c.file) !== c.before) throw fail(409, 'project-changed');
      const tmp = `${full}.npm-guard-${crypto.randomBytes(4).toString('hex')}`;
      try {
        await fs.writeFile(tmp, c.after, { mode: (await fs.stat(full)).mode, flag: 'wx' });
        await fs.rename(tmp, full);
      } catch (e) { await fs.rm(tmp, { force: true }).catch(() => {}); throw e; }
      done.push(c);
    }
  } catch (e) {
    for (const c of done) await fs.writeFile(path.join(project.dir, c.file), c.before);
    throw writeError(e);
  }
}

/* ---------- history, newest first ---------- */
const historyFile = (id) => path.join(config.dataDir, 'applied', `${id}.json`);
const history = (id) => fs.readFile(historyFile(id), 'utf8').then(JSON.parse).catch(() => []);
const MARKERS = ['.package-lock.json', '.modules.yaml', '.yarn-integrity', '.yarn-state.yml'];

export async function lastApplied(project) {
  const [last] = await history(project.id);
  if (!last || last.hidden) return null;
  const times = await Promise.all(MARKERS.map((f) => fs.stat(path.join(project.dir, 'node_modules', f)).then((s) => s.mtimeMs, () => 0)));
  const { files, ...rest } = last;
  return { ...rest, files: files.map((f) => f.file), installed: Math.max(...times) > Date.parse(last.at) };
}
export async function hideApplied(id) {
  const [last, ...rest] = await history(id);
  if (last) await writeJson(historyFile(id), [{ ...last, hidden: true }, ...rest]);
}

/** @param quiet part of a longer repair, which has its own way back: leave no card on the page */
export async function applyUpdate(project, { updates = [], refresh = [], manager, force = false, quiet = false }) {
  const isNpm = manager === 'npm';
  const manifests = new Map(); // file -> { before, edits }
  const manual = new Set();
  const open = async (folder) => {
    const file = path.posix.join(folder, 'package.json');
    if (!manifests.has(file)) manifests.set(file, { folder, before: await readOwn(project, file), edits: [] });
    return manifests.get(file);
  };
  for (const u of updates) {
    for (const folder of new Set(u.workspaces.map((w) => w.path))) {
      const m = await open(folder);
      const pkg = parse(m.before);
      for (const s of SECTIONS) {
        const old = pkg[s]?.[u.name];
        if (typeof old !== 'string') continue;
        const spec = newSpec(old, u.target, s === 'peerDependencies');
        if (spec === null) manual.add(u.name); else m.edits.push([[s, u.name], spec]);
      }
    }
  }
  const lockBefore = isNpm && NPM_LOCKS.includes(project.lockfile) ? await readOwn(project, project.lockfile) : null;
  let writeLock = Boolean(lockBefore) && parse(lockBefore).lockfileVersion >= 2;
  await assertWritable(project, [...manifests.keys(), ...(writeLock ? [project.lockfile] : [])]);

  let newLock = null, checked = true;
  const trial = await simulate(project, { updates, refresh }, async ({ dir, dropped, npm }) => {
    // Dependencies from git or a folder were left out of the trial, so its lockfile would lose them.
    if (dropped.length) writeLock = false;
    if (!writeLock) return;
    try { await npm(['install'], dir); } catch { checked = false; }
    newLock = parse(await fs.readFile(path.join(dir, 'package-lock.json'), 'utf8'));
  });
  if (!trial.ok) return { applied: false, trial };
  if (!force && (trial.conflicts.length || trial.after > trial.before)) return { applied: false, confirm: true, trial };

  const changes = [];
  for (const [file, m] of manifests) {
    const after = editJson(m.before, m.edits);
    const now = parse(after);
    for (const [[s, name], spec] of m.edits) if (now[s]?.[name] !== spec) throw fail(422, 'edit-failed', file);
    if (after !== m.before) changes.push({ file, before: m.before, after });
  }
  if (writeLock) {
    // The trial ran on simplified manifests; the project's own entries keep what they said.
    const old = parse(lockBefore);
    for (const [folder, entry] of Object.entries(old.packages)) if (folder === '' || (!folder.includes('node_modules/') && newLock.packages[folder])) newLock.packages[folder] = entry;
    for (const { folder, edits } of manifests.values()) {
      const entry = newLock.packages[folder === '.' ? '' : folder];
      for (const [[s, name], spec] of edits) if (entry?.[s]?.[name]) entry[s][name] = spec;
    }
    if (old.name) newLock.name = old.name;
    if (old.version) newLock.version = old.version; else delete newLock.version;
    const after = likeBefore(lockBefore, newLock);
    if (after !== lockBefore) changes.push({ file: project.lockfile, before: lockBefore, after });
  }
  if (!changes.length) throw fail(422, manual.size ? 'version-kept-elsewhere' : 'use-the-commands', [...manual].join(', ') || null);

  const at = new Date().toISOString();
  const backup = path.join('backups', project.id, at.replace(/[:.]/g, '-'));
  for (const c of changes) {
    const copy = path.join(config.dataDir, backup, c.file);
    await fs.mkdir(path.dirname(copy), { recursive: true });
    await fs.writeFile(copy, c.before);
  }
  await writeAll(project, changes);

  const install = INSTALL[manager] || INSTALL.npm;
  const record = {
    at, backup, before: trial.before, after: trial.after, exact: trial.exact, lock: writeLock, manual: [...manual],
    moved: updates.filter((u) => !manual.has(u.name)).map((u) => `${u.name}@${u.target}`),
    // Without a new lockfile the package manager has to work out the versions itself.
    next: writeLock ? [checked ? install : `${install} --force`] : [isNpm && trial.forced ? `${install} --force` : install, ...refreshCommands(manager, refresh, [])],
    files: changes.map((c) => ({ file: c.file, hash: sha(c.after) })),
  };
  if (!quiet) await writeJson(historyFile(project.id), [record, ...await history(project.id)].slice(0, KEEP));
  return { applied: true, trial, next: record.next };
}

/** Put the files back as they were before the last update. */
export async function undoApplied(project, force = false) {
  const [last, ...rest] = await history(project.id);
  if (!last) throw fail(404, 'nothing-to-undo');
  const changes = [];
  for (const f of last.files) {
    const before = await readOwn(project, f.file);
    if (!force && sha(before) !== f.hash) throw fail(409, 'edited-since', f.file);
    changes.push({ file: f.file, before, after: await fs.readFile(path.join(config.dataDir, last.backup, f.file), 'utf8') });
  }
  await assertWritable(project, last.files.map((f) => f.file));
  // Later edits are about to be replaced, so they are kept next to the backup.
  for (const c of changes) {
    const copy = path.join(config.dataDir, last.backup, 'undone', c.file);
    await fs.mkdir(path.dirname(copy), { recursive: true });
    await fs.writeFile(copy, c.before);
  }
  await writeAll(project, changes);
  await writeJson(historyFile(project.id), rest.map((r, i) => (i ? r : { ...r, hidden: true })));
  return { ok: true, next: last.next.slice(0, 1) };
}
