/**
 * Runs npm in a throwaway folder to resolve dependency trees. Only manifests and lockfiles are copied
 * there; nothing is installed, no package code runs and the project itself is never written to.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config } from './config.js';

const FLAGS = ['--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier', '--loglevel=error'];
const REMOTE = /^(git[+:]|github:|gitlab:|bitbucket:|https?:|file:|link:|portal:|patch:|ssh:|\.{0,2}\/|~\/|[\w.-]+\/[\w.-]+(#|$))/;
const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

export function npm(args, cwd, timeout = 240_000) {
  // The environment is rebuilt so tokens never reach the child process.
  const env = { PATH: process.env.PATH, HOME: cwd, npm_config_cache: path.join(config.dataDir, 'npm-cache'), npm_config_registry: config.registry };
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy', 'NODE_EXTRA_CA_CERTS']) if (process.env[k]) env[k] = process.env[k];
  return new Promise((resolve, reject) => {
    execFile('npm', [...args, ...FLAGS], { cwd, env, timeout, maxBuffer: 16e6 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const text = String(stderr || err.message).split('\n').filter((l) => !/A complete log of this run|^npm error\s*$|\.log$/.test(l))
        .map((l) => l.replace(/^npm (error|ERR!) ?/, '')).join('\n').trim();
      reject(Object.assign(new Error(text.slice(0, 4000) || 'npm failed'), { code: err.killed ? 'TIMEOUT' : /code (\w+)/.exec(text)?.[1] || 'NPM_ERROR' }));
    });
  });
}

export async function withTemp(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'npm-guard-'));
  try { return await fn(dir); } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

/** Copy a manifest without scripts and without anything npm would have to fetch from outside the registry. */
export function safeManifest(pkg, localNames = new Set()) {
  const out = { name: pkg.name, version: pkg.version || '0.0.0', private: true, engines: undefined, overrides: pkg.overrides, workspaces: pkg.workspaces, peerDependenciesMeta: pkg.peerDependenciesMeta };
  const dropped = [];
  for (const s of SECTIONS) {
    if (!pkg[s]) continue;
    out[s] = {};
    for (const [name, raw] of Object.entries(pkg[s])) {
      const spec = String(raw);
      if (localNames.has(name)) out[s][name] = '*';
      else if (REMOTE.test(spec) || /^(workspace|catalog):/.test(spec)) dropped.push(name);
      else out[s][name] = spec;
    }
  }
  return { manifest: JSON.parse(JSON.stringify(out)), dropped };
}

export async function writeManifests(dir, project, edit = (m) => m) {
  const locals = new Set(project.workspaces.map((w) => w.pkg.name).filter(Boolean));
  const dropped = [];
  for (const w of [{ path: '.', pkg: project.pkg }, ...project.workspaces]) {
    const safe = safeManifest(w.pkg, locals);
    dropped.push(...safe.dropped);
    if (w.path === '.' && project.workspaces.length) safe.manifest.workspaces = project.workspaces.map((x) => x.path);
    else delete safe.manifest.workspaces;
    const folder = path.join(dir, w.path);
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'package.json'), JSON.stringify(edit(safe.manifest, w.path), null, 2));
  }
  return dropped;
}
