import semver from 'semver';
import { config } from './config.js';
import { cached, http, pool } from './util.js';

const urlFor = (name) => `${config.registry}/${name.replace('/', '%2f')}`;

function repoOf(repository) {
  const url = typeof repository === 'string' ? repository : repository?.url || '';
  const m = /github(?:\.com)?[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[#/].*)?$/.exec(url) || /^([\w.-]+)\/([\w.-]+)$/.exec(url);
  return m ? { owner: m[1], repo: m[2], dir: repository?.directory || '' } : null;
}
const licenseOf = (l) => (typeof l === 'string' ? l : l?.type || (Array.isArray(l) ? l.map((x) => x.type || x).join(' OR ') : null));
const webUrl = (u) => (typeof u === 'string' && /^https?:\/\//.test(u) ? u : null);

/** Keep only what the report needs; full documents can be tens of megabytes. */
function trim(doc, full) {
  const versions = {};
  for (const [v, m] of Object.entries(doc.versions || {})) {
    versions[v] = {
      deps: m.dependencies, optional: m.optionalDependencies, peer: m.peerDependencies, peerMeta: m.peerDependenciesMeta,
      node: typeof m.engines === 'object' ? m.engines?.node : undefined, deprecated: m.deprecated || undefined,
      scripts: m.hasInstallScript || ['preinstall', 'install', 'postinstall'].some((s) => m.scripts?.[s]) || undefined,
    };
  }
  const out = { name: doc.name, latest: doc['dist-tags']?.latest, versions };
  if (full) {
    Object.assign(out, {
      time: doc.time, description: doc.description, license: licenseOf(doc.license),
      homepage: webUrl(doc.homepage), repo: repoOf(doc.repository),
    });
  }
  return out;
}

export function getPackument(name, full = false) {
  return cached(full ? 'pkg-full' : 'pkg', name, async () => {
    const headers = full ? {} : { accept: 'application/vnd.npm.install-v1+json' };
    return trim(await (await http(urlFor(name), { headers })).json(), full);
  });
}

/** Fetch many packuments. Failures come back in `failed`, never silently. */
export async function getPackuments(names, fullNames = new Set(), onProgress = () => {}) {
  const packs = new Map();
  const failed = [];
  let done = 0;
  await pool([...names], 20, async (name) => {
    try {
      packs.set(name, await getPackument(name, fullNames.has(name)));
    } catch (e) {
      failed.push({ name, status: e.status || null, error: e.message });
    }
    onProgress(++done, names.size);
  });
  return { packs, failed };
}

const sorted = new WeakMap();
/** Versions, newest first. */
export function versionsOf(pack) {
  if (!sorted.has(pack)) sorted.set(pack, Object.keys(pack.versions).filter((v) => semver.valid(v)).sort(semver.rcompare));
  return sorted.get(pack);
}
