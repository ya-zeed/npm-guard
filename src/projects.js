import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { sha } from './util.js';
import { LOCKFILES } from './lockfiles/index.js';

export const SKIP_DIRS = new Set(['node_modules', 'bower_components', 'dist', 'build', 'out', 'coverage', 'vendor', 'target', '.git', '.next', '.nuxt', '.output', '.svelte-kit', '.turbo', '.cache', '.yarn', '.pnpm-store', '.vercel', '.angular', '.expo']);

export const readJson = async (file) => JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));

const MAX_DIRS = 20_000;

/** Find every package.json under a folder that is a project of its own (workspace members belong to their root). */
export async function findProjects(start = config.projectsDir) {
  const root = config.projectsDir;
  const found = [];
  let seen = 0;
  const walk = async (dir, depth, workspaceDirs) => {
    if (++seen > MAX_DIRS) throw Object.assign(new Error('too-many-folders'), { status: 400, code: 'too-many-folders' });
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    const names = new Set(entries.filter((e) => e.isFile()).map((e) => e.name));
    if (names.has('package.json') && !workspaceDirs.has(dir)) {
      const project = await describe(root, dir, names);
      found.push(project);
      for (const w of project.workspaces || []) workspaceDirs.add(path.join(dir, w.path));
    }
    if (depth <= 0) return;
    // Symlinks are not followed, so nothing outside the mounted folder is ever read.
    await Promise.all(entries.filter((e) => e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.'))
      .map((e) => walk(path.join(dir, e.name), depth - 1, workspaceDirs)));
  };
  await walk(start, config.maxDepth, new Set());
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

/** One known project folder, even when it has been moved or deleted since. */
export async function describeDir(dir) {
  const root = config.projectsDir;
  const names = await fs.readdir(dir).then((n) => new Set(n), () => new Set());
  if (names.has('package.json')) return describe(root, dir, names);
  const rel = path.relative(root, dir) || '.';
  return { id: sha(rel).slice(0, 12), path: rel, dir, name: path.basename(dir), error: 'project-missing' };
}

async function describe(root, dir, names) {
  const rel = path.relative(root, dir) || '.';
  const base = { id: sha(rel).slice(0, 12), path: rel, dir, name: path.basename(dir) };
  let pkg;
  try { pkg = await readJson(path.join(dir, 'package.json')); } catch (e) { return { ...base, error: 'bad-package-json', detail: e.message }; }
  if (!pkg || typeof pkg !== 'object') return { ...base, error: 'bad-package-json' };
  let lockfile = LOCKFILES.find((f) => names.has(f)) || null;
  // package.json can say which manager is in charge when several lockfiles are lying around.
  const wanted = { npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock', bun: 'bun.lock' }[String(pkg.packageManager || '').split('@')[0]];
  if (wanted && names.has(wanted)) lockfile = wanted;
  const hash = sha(JSON.stringify(pkg) + (lockfile ? await fs.readFile(path.join(dir, lockfile), 'utf8').catch(() => '') : ''));
  return {
    ...base, name: pkg.name || base.name, pkg, lockfile, hash,
    otherLockfiles: LOCKFILES.filter((f) => f !== lockfile && names.has(f)),
    binaryBunLock: !lockfile && names.has('bun.lockb'),
    workspaces: await workspacesOf(dir, pkg, names),
    directCount: Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies }).length,
    node: await nodeVersionOf(dir, pkg, names),
  };
}

async function workspacesOf(dir, pkg, names) {
  let patterns = Array.isArray(pkg.workspaces) ? pkg.workspaces : pkg.workspaces?.packages || [];
  if (names.has('pnpm-workspace.yaml')) {
    const YAML = (await import('yaml')).default;
    try { patterns = YAML.parse(await fs.readFile(path.join(dir, 'pnpm-workspace.yaml'), 'utf8'))?.packages || patterns; } catch { /* keep package.json's list */ }
  }
  const out = new Map();
  for (const p of patterns.filter((x) => typeof x === 'string' && !x.startsWith('!') && !x.split('/').includes('..'))) {
    for await (const file of fs.glob(`${p.replace(/^\.\//, '').replace(/\/$/, '')}/package.json`, { cwd: dir, exclude: (f) => SKIP_DIRS.has(path.basename(typeof f === 'string' ? f : f.name)) })) {
      const rel = path.dirname(file).split(path.sep).join('/');
      if (rel === '.') continue;
      try { out.set(rel, { path: rel, pkg: await readJson(path.join(dir, file)) }); } catch { /* unreadable member */ }
    }
  }
  return [...out.values()];
}

/** The Node version the project says it runs on. */
async function nodeVersionOf(dir, pkg, names) {
  for (const f of ['.nvmrc', '.node-version']) {
    if (!names.has(f)) continue;
    const v = (await fs.readFile(path.join(dir, f), 'utf8').catch(() => '')).trim().replace(/^v/, '');
    if (/^\d+(\.\d+)*$/.test(v)) return v;
  }
  return pkg.volta?.node || pkg.engines?.node || null;
}
