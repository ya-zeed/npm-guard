/** "What's new" between two versions: the repository's changelog file first, then GitHub releases. */
import semver from 'semver';
import { config } from './config.js';
import { cached, http, HttpError } from './util.js';

const FILES = ['CHANGELOG.md', 'changelog.md', 'Changelog.md', 'HISTORY.md', 'History.md', 'CHANGES.md', 'RELEASES.md', 'docs/CHANGELOG.md', 'CHANGELOG'];
const VERSION = /(?:^|[^\w.])v?(\d+\.\d+\.\d+(?:-[\w.]+)?)(?![\w.]*\d)/;

async function changelogFile({ owner, repo, dir }) {
  const bases = [...new Set([dir ? `${dir.replace(/^\/|\/$/g, '')}/` : '', ''])];
  for (const base of bases) {
    const hits = await Promise.all(FILES.map(async (f) => {
      const url = `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/${base}${f}`;
      try {
        return { text: (await (await http(url, { timeout: 20_000, retries: 1 })).text()).slice(0, 3_000_000), url: `https://github.com/${owner}/${repo}/blob/HEAD/${base}${f}` };
      } catch (e) {
        if (e instanceof HttpError && e.status === 404) return null;
        throw e;
      }
    }));
    const hit = hits.find((h) => h && splitChangelog(h.text).length);
    if (hit) return hit;
  }
  return null;
}

async function releases({ owner, repo }) {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'npm-guard' };
  if (config.githubToken) headers.authorization = `Bearer ${config.githubToken}`;
  const out = [];
  for (let page = 1; page <= 3; page++) {
    const list = await (await http(`https://api.github.com/repos/${owner}/${repo}/releases?per_page=100&page=${page}`, { headers, timeout: 20_000, retries: 0 })).json();
    out.push(...list.filter((r) => !r.draft).map((r) => ({ tag: r.tag_name, body: (r.body || '').slice(0, 30_000), date: r.published_at?.slice(0, 10), url: r.html_url })));
    if (list.length < 100) break;
  }
  return out;
}

/** Split a changelog into { version, title, body } by its version headings. */
export function splitChangelog(text) {
  const lines = text.split(/\r?\n/);
  const sections = [];
  let cur, level = 0, fence = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const hash = /^(#{1,4})\s+(.*)/.exec(line);
    const underlined = /^(=|-){3,}\s*$/.test(lines[i + 1] || '') && /^v?\d/.test(line);
    const title = fence ? null : hash ? hash[2] : underlined ? line : null;
    const v = title && VERSION.exec(title.replace(/\]\([^)]*\)/g, ']'))?.[1];
    const depth = hash ? hash[1].length : 1;
    // Sub-headings such as "### Upgrade from 2.0.0" stay inside their release.
    if (v && semver.valid(v) && (!cur || depth <= level || /^\W*v?\d/.test(title))) {
      level = depth;
      sections.push((cur = { version: v, title: title.replace(/\[([^\]]+)\](\([^)]*\))?/g, '$1').trim(), body: [] }));
    } else if (cur && !(/^(=|-){3,}\s*$/.test(line) && !cur.body.length)) cur.body.push(line);
  });
  return sections.map((s) => ({ ...s, body: s.body.join('\n').trim() }));
}

const tagVersion = (tag, name) => {
  const m = /^(?:(.*?)[@/-])?v?(\d+\.\d+\.\d+(?:-[\w.]+)?)$/.exec(tag);
  if (!m) return null;
  const owner = (m[1] || '').replace(/[-@/]$/, '');
  return { version: m[2], mine: !owner || owner === name || owner === name.split('/').pop(), named: !!owner };
};

const HEAD = [
  ['breaking', /breaking|incompatib|migration|⚠|💥|major changes/i],
  ['security', /security|🔒/i],
  ['added', /feat|added|new|enhance|minor changes|improve|🚀|✨|:rocket:/i],
  ['fixed', /fix|bug|patch changes|🐛|:bug:/i],
  ['removed', /removed|removal/i],
  ['deprecated', /deprecat/i],
];
const LINE = [
  ['breaking', /\bBREAKING\b|⚠|💥|\bno longer (support|work|export|accept)|\b(drop|remove)(s|ped|d)? (support|node)|^\w+(\([^)]*\))?!:/i],
  ['security', /\bCVE-\d|\bvulnerabilit|\bsecurity (fix|issue|patch|release)|\bGHSA-/i],
  ['removed', /^(\*\*)?remov(e|ed|es)\b/i],
  ['deprecated', /^(\*\*)?deprecat/i],
  ['added', /^(\*\*)?(feat|add|added|adds|new|support|introduce|allow)\b/i],
  ['fixed', /^(\*\*)?(fix|fixed|fixes|bug)\b/i],
];

// Never cut a link in half.
const clip = (s, n = 400) => (s.length <= n ? s : `${s.slice(0, n).replace(/\[[^\]]*(\]\([^)]*)?$/, '').replace(/\s+\S*$/, '')}…`);

/** Sort release notes into breaking / security / added / fixed. A reading aid, not a guarantee. */
export function highlights(sections) {
  const out = { breaking: [], security: [], added: [], fixed: [], removed: [], deprecated: [] };
  for (const s of sections) {
    let kind = null, fence = false;
    for (const line of s.body.split('\n')) {
      if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
      if (fence) continue;
      const head = /^#{2,6}\s+(.*)|^\*\*([^*]+)\*\*:?\s*$/.exec(line);
      if (head) { kind = HEAD.find(([, re]) => re.test(head[1] || head[2]))?.[0] || null; continue; }
      const item = /^( {0,3})[*+-]\s+(.*)/.exec(line);
      if (!item || item[2].length < 6) continue;
      const text = item[2].trim();
      const byLine = LINE.find(([, re]) => re.test(text))?.[0];
      const k = byLine === 'breaking' || byLine === 'security' ? byLine : kind || byLine;
      if (k && out[k].length < 25) out[k].push({ version: s.version, text: clip(text) });
    }
  }
  return out;
}

export async function whatsNew(pack, from, to) {
  const { repo, name } = pack;
  const wanted = (v) => semver.valid(v) && semver.gt(v, from) && semver.lte(v, to) && (!semver.prerelease(v) || v === to);
  const timeline = Object.keys(pack.versions).filter(wanted).sort(semver.rcompare).map((v) => ({ version: v, date: pack.time?.[v]?.slice(0, 10) || null }));
  const base = { timeline: timeline.slice(0, 200), releases: timeline.length, compareUrl: null, source: null, sections: [], highlights: highlights([]) };
  if (!repo) return { ...base, reason: 'no-repo' };
  base.repoUrl = `https://github.com/${repo.owner}/${repo.repo}`;
  const slug = `${repo.owner}/${repo.repo}/${repo.dir}`;
  const errors = [];
  const finish = (sections, source) => ({ ...base, source, highlights: highlights(sections), sections: cap(sections), total: sections.length });

  let file = null;
  try { file = await cached('changelog', slug, () => changelogFile(repo)); } catch (e) { errors.push(e.message); }
  const fromFile = file ? splitChangelog(file.text).filter((s) => wanted(s.version)) : [];
  // A changelog that stopped before the target version is out of date; prefer releases then.
  const fresh = fromFile.some((s) => semver.major(s.version) === semver.major(to));
  if (fresh && fromFile.some((s) => s.body)) return finish(dedupe(fromFile), { kind: 'file', url: file.url });

  try {
    const all = (await cached('releases', `${repo.owner}/${repo.repo}`, () => releases(repo)))
      .map((r) => ({ ...r, ...tagVersion(r.tag, name) })).filter((r) => r.version && r.mine);
    const named = all.some((r) => r.named);
    const list = all.filter((r) => (named ? r.named : true) && wanted(r.version)).sort((a, b) => semver.rcompare(a.version, b.version));
    if (list.length) return finish(list.map((r) => ({ version: r.version, title: `${r.version} (${r.date})`, body: r.body, url: r.url })), { kind: 'releases', url: `${base.repoUrl}/releases` });
  } catch (e) { errors.push(e.status === 403 || e.status === 429 ? 'github-rate-limit' : e.message); }
  if (fromFile.length) return finish(dedupe(fromFile), { kind: 'file', url: file.url });
  return { ...base, reason: errors.includes('github-rate-limit') ? 'github-rate-limit' : errors.length ? 'fetch-failed' : 'not-found', errors };
}

const dedupe = (s) => [...new Map(s.map((x) => [x.version, x])).values()].sort((a, b) => semver.rcompare(a.version, b.version));
function cap(sections, limit = 250_000) {
  let size = 0;
  return sections.filter((s) => (size += s.body.length) < limit);
}
