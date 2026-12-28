/** The list of projects the user picked, and the folder browser they pick them from. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { SKIP_DIRS, describeDir, findProjects } from './projects.js';
import { writeJson } from './util.js';

const FILE = path.join(config.dataDir, 'projects.json');
const fail = (status, code, detail) => Object.assign(new Error(code), { status, code, detail });
const posix = (p) => p.split(path.sep).join('/');

let list = null; // paths relative to the mounted folder
async function load() {
  if (!list) {
    const saved = await fs.readFile(FILE, 'utf8').then(JSON.parse).catch(() => []);
    list = Array.isArray(saved) ? saved.filter((p) => typeof p === 'string') : [];
  }
  return list;
}

export async function pickedProjects() {
  const all = await Promise.all((await load()).map((rel) => describeDir(path.join(config.projectsDir, rel))));
  return all.sort((a, b) => a.path.localeCompare(b.path));
}

/** The path as it is on the user's computer, not inside the container. */
export function hostPath(rel) {
  const { hostRoot } = config;
  if (!hostRoot) return rel === '.' ? '/' : `/${rel}`;
  return rel === '.' ? hostRoot : `${hostRoot.replace(/\/$/, '')}/${rel}`;
}

const tilde = (p) => (config.hostHome && (p === config.hostHome || p.startsWith(`${config.hostHome}/`)) ? `~${p.slice(config.hostHome.length)}` : p);

/** Accepts what people paste: a full path on their computer, ~/code/app, quotes, or a path to package.json itself. */
export function toRelative(input) {
  let p = String(input ?? '').trim().replace(/^(['"])(.*)\1$/, '$2').replace(/\\/g, '/').replace(/\/package\.json$/, '');
  if (/^~(?=\/|$)/.test(p) && config.hostHome) p = config.hostHome + p.slice(1);
  if (/^([a-z]:)?\//i.test(p) && config.hostRoot) {
    // Windows drive letters and folder names are not case sensitive.
    const fold = (s) => (/^[a-z]:/i.test(s) ? s.toLowerCase() : s);
    const root = path.posix.normalize(config.hostRoot).replace(/\/$/, '');
    p = path.posix.normalize(p);
    if (fold(p) !== fold(root) && !fold(p).startsWith(`${fold(root)}/`)) throw fail(400, 'outside-root', root || '/');
    p = p.slice(root.length);
  }
  const rel = path.posix.normalize(p.replace(/^\/+/, '') || '.').replace(/\/$/, '');
  if (rel === '..' || rel.startsWith('../') || rel.includes('\0') || /^[a-z]:/i.test(rel)) throw fail(400, 'outside-root', hostPath('.'));
  return rel;
}

/** Turn a path into a real folder inside the mounted one; a symlink must not lead out of it. */
async function folder(rel) {
  try {
    const root = await fs.realpath(config.projectsDir);
    const dir = await fs.realpath(path.join(root, rel));
    if (dir !== root && !dir.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) throw fail(400, 'outside-root', hostPath('.'));
    if (!(await fs.stat(dir)).isDirectory()) throw fail(404, 'folder-not-found', hostPath(rel));
    return { root, dir, rel: posix(path.relative(root, dir)) || '.' };
  } catch (e) {
    if (e.status) throw e;
    throw fail(e.code === 'EACCES' || e.code === 'EPERM' ? 403 : 404, e.code === 'EACCES' || e.code === 'EPERM' ? 'folder-no-access' : 'folder-not-found', hostPath(rel));
  }
}

const isProject = (dir) => fs.access(path.join(dir, 'package.json')).then(() => true, () => false);

export async function browse(input) {
  const { dir, rel } = await folder(toRelative(input));
  const added = new Set(await load());
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { throw fail(403, 'folder-no-access', hostPath(rel)); }
  // Hidden folders hold keys and settings, never projects, so they are not even listed.
  const names = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)).map((e) => e.name).sort((a, b) => a.localeCompare(b));
  const row = async (name, at, full) => ({ name, path: at, project: await isProject(full), added: added.has(at) });
  return {
    ...await row(path.basename(hostPath(rel)), rel, dir), full: hostPath(rel), short: tilde(hostPath(rel)),
    parent: rel === '.' ? null : path.posix.dirname(rel),
    folders: await Promise.all(names.map((n) => row(n, rel === '.' ? n : `${rel}/${n}`, path.join(dir, n)))),
  };
}

/** Add a project, or every project inside a folder. Returns the ones that match, new or not. */
export async function addProjects(input) {
  const { root, dir, rel } = await folder(toRelative(input));
  let found = [];
  // A workspace member has no lockfile of its own; its root is the project.
  for (let up = path.dirname(dir); up.length >= root.length && dir !== root; up = path.dirname(up)) {
    if (await isProject(up)) {
      const parent = await describeDir(path.join(config.projectsDir, path.relative(root, up)));
      if (parent.workspaces?.some((w) => path.join(up, w.path) === dir)) { found = [parent]; break; }
    }
    if (up === root) break;
  }
  if (!found.length) found = await findProjects(path.join(config.projectsDir, rel));
  if (!found.length) throw fail(404, 'no-projects-here', hostPath(rel));
  const current = await load();
  const fresh = found.filter((p) => !current.includes(posix(p.path)));
  list = [...current, ...fresh.map((p) => posix(p.path))];
  await writeJson(FILE, list);
  return { projects: found.map((p) => ({ id: p.id, name: p.name, path: p.path, error: p.error })), fresh: fresh.length };
}

/** Forget a project. Its files are never touched, and its report stays in case it is added again. */
export async function removeProject(id) {
  const gone = (await pickedProjects()).find((p) => p.id === id);
  if (!gone) throw fail(404, 'project-not-found');
  list = (await load()).filter((p) => p !== posix(gone.path));
  await writeJson(FILE, list);
}
