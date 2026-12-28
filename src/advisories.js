/**
 * Known vulnerabilities, from two independent sources:
 *  - the npm advisory endpoint, the same one `npm audit` uses (required)
 *  - OSV.dev, which adds confirmed malicious packages and full descriptions (optional)
 */
import { config } from './config.js';
import { cached, http, inRange, pool } from './util.js';

const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const post = (url, body) => http(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
const ghsa = (url) => /GHSA(-[\w]{4}){3}/i.exec(url || '')?.[0] || null;

export class AdvisoryDb {
  constructor() {
    this.byName = new Map();
    this.sources = { npm: { ok: true }, osv: { ok: true } };
  }

  add(name, adv) {
    const list = this.byName.get(name) || this.byName.set(name, []).get(name);
    const same = list.find((a) => a.id === adv.id);
    if (!same) list.push({ name, ...adv });
  }

  match(name, version) {
    return (this.byName.get(name) || []).filter((a) => a.versions?.includes(version) || (a.range && inRange(version, a.range)));
  }

  /** @param {Map<string, Iterable<string>>} wanted package name -> versions */
  async loadNpm(wanted) {
    for (const part of chunk([...wanted], 400)) {
      try {
        const body = Object.fromEntries(part.map(([n, v]) => [n, [...v]]));
        const res = await post(`${config.registry}/-/npm/v1/security/advisories/bulk`, body);
        for (const [name, list] of Object.entries(res)) {
          for (const a of list) {
            this.add(name, {
              id: ghsa(a.url) || `npm-${a.id}`, title: a.title, severity: a.severity === 'info' ? 'low' : a.severity, range: a.vulnerable_versions,
              cwe: a.cwe || [], cvss: a.cvss?.score ? a.cvss : null, url: a.url, source: 'npm',
              malware: (a.cwe || []).includes('CWE-506') || /^malware in /i.test(a.title),
            });
          }
        }
      } catch (e) {
        this.sources.npm = { ok: false, error: e.message };
      }
    }
  }

  async loadOsv(wanted) {
    const queries = [...wanted].flatMap(([name, versions]) => [...versions].map((version) => ({ package: { ecosystem: 'npm', name }, version })));
    const extra = new Map();
    try {
      for (const part of chunk(queries, 1000)) {
        let pending = part;
        while (pending.length) {
          const { results = [] } = await post(`${config.osvApi}/querybatch`, { queries: pending });
          const next = [];
          results.forEach((r, i) => {
            for (const v of r.vulns || []) {
              const { name } = pending[i].package;
              if (!(this.byName.get(name) || []).some((a) => a.id === v.id)) extra.set(`${name}|${v.id}`, { name, id: v.id });
            }
            if (r.next_page_token) next.push({ ...pending[i], page_token: r.next_page_token });
          });
          pending = next;
        }
      }
    } catch (e) {
      this.sources.osv = { ok: false, error: e.message };
    }
    await pool([...extra.values()], 10, async ({ name, id }) => {
      try {
        const doc = await osvDoc(id);
        if (doc.withdrawn) return;
        const known = new Set(this.byName.get(name)?.map((a) => a.id));
        if (doc.aliases?.some((x) => known.has(x))) return;
        const affected = (doc.affected || []).filter((a) => a.package?.ecosystem === 'npm' && a.package.name === name);
        const malware = id.startsWith('MAL-');
        this.add(name, {
          id, title: doc.summary || id, severity: malware ? 'critical' : (doc.database_specific?.severity || 'moderate').toLowerCase(),
          range: affected.flatMap((a) => a.ranges || []).filter((r) => r.type === 'SEMVER').map(rangeOf).filter(Boolean).join(' || '),
          versions: affected.flatMap((a) => a.versions || []), cwe: doc.database_specific?.cwe_ids || [], cvss: null,
          url: `https://osv.dev/vulnerability/${id}`, source: 'osv', malware,
        });
      } catch (e) {
        this.sources.osv = { ok: false, error: e.message };
      }
    });
  }

  /** Add CVE number, description and publish date to the advisories that hit this project. */
  async describe(advisories) {
    await pool(advisories, 10, async (a) => {
      if (!/^(GHSA|MAL)-/.test(a.id)) return;
      const doc = await osvDoc(a.id).catch(() => null);
      if (!doc) return;
      a.cve = doc.aliases?.find((x) => x.startsWith('CVE-')) || null;
      a.details = (doc.details || '').slice(0, 6000);
      a.published = doc.published || null;
    });
  }
}

const osvDoc = (id) => cached('osv', id, async () => {
  const opts = { timeout: 15_000, retries: 1 };
  try {
    return await (await http(`${config.osvBucket}/${id}.json`, opts)).json();
  } catch {
    return (await http(`${config.osvApi}/vulns/${id}`, opts)).json();
  }
}, 24);

export function rangeOf(r) {
  const out = [];
  let from = null;
  for (const e of r.events || []) {
    if (e.introduced !== undefined) from = e.introduced === '0' ? '0.0.0-0' : e.introduced;
    else if (from !== null && (e.fixed || e.last_affected)) {
      out.push(`>=${from} ${e.fixed ? `<${e.fixed}` : `<=${e.last_affected}`}`);
      from = null;
    }
  }
  if (from !== null) out.push(`>=${from}`);
  return out.join(' || ');
}
