/** The side panel: one package, with its update, release notes and vulnerabilities. */
import { L, api, command, count, date, errorText, h, icon, inline, markdown, pkgIcon } from './ui.js';
import { groupNotes, chain, diffTag, good, howToFix, move, nav, pkgHref, sev, toneOf, trial, vulnCard, vulnsOf } from './parts.js';

let openTab = 'update';

/** @param stale tells whether the user already moved on to something else */
export async function inspect(box, r, key, to, stale) {
  const close = h('a.btn.quiet.icon', { href: `#/p/${nav.id}/${nav.view}`, 'aria-label': L('إغلاق', 'Close'), title: L('إغلاق', 'Close') }, icon('x'));
  const nested = key.startsWith('~') ? r.vulns.filter((v) => v.name === key.slice(1)) : null;
  const p = r.packages.find((x) => x.key === key);
  if (!p && !nested?.length) { location.hash = `#/p/${nav.id}/${nav.view}`; return; }
  if (nested) {
    box.replaceChildren(head(key.slice(1), L('مكتبة داخلية', 'Nested package'), close),
      h('div.pane', { tabindex: 0 }, h('div.stack', {}, howToFix(r, nav.id, nested),
        h('section.stack', {}, h('h3', {}, L('مين يستخدمها عندك', 'Which of your packages use it')), h('div.row', {}, [...new Set(nested.flatMap((v) => v.directs))].map((k) => h('a.chip.mono', { href: pkgHref(nav.id, k) }, k)))),
        h('section', {}, h('h3', {}, `${L('الثغرات', 'Vulnerabilities')} (${nested.length})`), nested.map(vulnCard)))));
    return;
  }

  const vulns = vulnsOf(r, p);
  const target = r.plan.remove.some((m) => m.name === p.pkg) ? null : to || p.recommended;
  const pane = h('div.pane', { role: 'tabpanel', tabindex: 0 });
  let u = null, error = null;
  const loading = () => h('p.soft', { role: 'status' }, L('نجيب التغييرات بين النسختين…', 'Fetching what changed between the versions…'));
  const panes = {
    update: () => (!target ? noUpdate(r, p) : error ? errorText(error) : u ? updateView(r, nav.id, p, target, u) : loading()),
    news: () => (!target ? h('p.soft', {}, L('ما فيه نسخة جديدة نعرض تغييراتها.', 'There is no newer version to show changes for.')) : error ? errorText(error) : u ? newsView(u.news) : loading()),
    vulns: () => (vulns.length ? h('div', {}, vulns.map((v) => (v.name === p.pkg ? vulnCard(v) : h('div.stack.tight', {}, h('p.small.soft', {}, L('في مكتبة داخلية: ', 'In a nested package: '), h('span.pkg', {}, v.name)), vulnCard(v))))) : h('p.soft', {}, L('ما عليها ولا على مكتباتها الداخلية ثغرات معروفة.', 'Neither it nor its nested packages have known vulnerabilities.'))),
    about: () => about(p),
  };
  const names = [['update', L('التحديث', 'Update')], ['news', L('وش الجديد', 'What’s new')], ['vulns', L('الثغرات', 'Vulnerabilities'), vulns.length], ['about', L('معلومات', 'About')]];
  const show = (tab) => {
    openTab = tab;
    tabs.childNodes.forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === tab));
    pane.replaceChildren(h('div.stack', {}, panes[tab]()));
    pane.scrollTop = 0;
  };
  const tabs = h('div.tabs', { role: 'tablist' }, names.map(([k, name, n]) => h('button', { type: 'button', role: 'tab', 'data-tab': k, onclick: () => show(k) }, name, n > 0 && h('em.num', {}, String(n)))));
  box.replaceChildren(head(p.name, [h(`span.lamp-label.tone-${toneOf(vulns)}`, {}, h('i.lamp'), vulns.length ? count(vulns.length, 'vuln') : L('سليمة', 'Clean')), !p.prod && h('span.chip', {}, L('للتطوير فقط', 'dev only')), p.deprecated && h('span.chip.warn', {}, L('مهجورة', 'deprecated'))], close, pkgIcon(p.name)), tabs, pane);
  show(openTab);
  if (!target) return;
  try { u = await api(`/projects/${nav.id}/update?key=${encodeURIComponent(key)}&to=${encodeURIComponent(target)}`); } catch (e) { error = e; }
  if (!stale() && ['update', 'news'].includes(openTab)) show(openTab);
}
const head = (name, sub, close, ico) => h('div.inspector-head', {}, h('span.node-icon', {}, ico || icon('box')), h('div', {}, h('h2', { tabindex: -1 }, name), h('div.row.small.soft', {}, sub)), close);

function noUpdate(r, p) {
  if (r.plan.remove.some((m) => m.name === p.pkg)) return [howToFix(r, nav.id, vulnsOf(r, p).filter((v) => v.name === p.pkg)), usageBlock(p)];
  return [h('p.note', {}, p.source !== 'registry' ? L('هذي المكتبة مو من npm، فما نقدر نقترح لها تحديث.', 'This package is not from npm, so no update can be suggested.') : p.diff === 'none' ? L('عندك آخر إصدار.', 'You have the latest release.') : L('فيه إصدار أحدث لكنه جديد جدًا أو موقوف، فما ننصح فيه الحين.', 'A newer release exists, but it is too new or deprecated, so it is not recommended yet.')), usageBlock(p)];
}
function about(p) {
  return [p.description && h('p.en', {}, p.description),
    p.deprecated && h('div.note.tone-wait', {}, h('p', {}, L('صاحب المكتبة وقف دعمها. رسالته:', 'The author no longer supports it. Their message:')), h('p.en.small', {}, String(p.deprecated))),
    h('dl.facts', {}, h('dt', {}, L('النسخة عندك', 'Installed')), h('dd.row', {}, h('span.ver', {}, p.installed || p.source), p.installedAt && h('span.small.soft', {}, date(p.installedAt))),
      h('dt', {}, L('آخر إصدار', 'Latest')), h('dd.row', {}, h('span.ver', {}, p.latest || '—'), p.latestAt && h('span.small.soft', {}, date(p.latestAt))),
      p.behind > 0 && [h('dt', {}, L('متأخر عنه', 'Behind by')), h('dd', {}, count(p.behind, 'release'))],
      h('dt', {}, L('الرخصة', 'License')), h('dd', {}, p.license || L('غير محددة', 'not stated')),
      h('dt', {}, L('روابط', 'Links')), h('dd.row', {}, p.source === 'registry' && h('a', { href: `https://www.npmjs.com/package/${p.pkg}` }, 'npm'), p.repo && h('a', { href: p.repo }, 'GitHub'), p.homepage && !p.homepage.startsWith(p.repo || '-') && h('a', { href: p.homepage }, L('الموقع', 'Website'))))];
}

function usageBlock(p) {
  const u = p.usage;
  if (!u) return null;
  return h('div.stack.tight', {}, h('h3', {}, L('وين تستخدمها في كودك', 'Where your code uses it')),
    u.count ? [h('p.soft', {}, count(u.count, 'file'), u.names.length > 0 && [L('، وتستورد منها: ', ', importing: '), h('span.mono', {}, u.names.join(', '))]), h('ul.stack.tight.small.paths', {}, u.files.slice(0, 12).map((f) => h('li.mono.en', {}, `${f.file}:${f.line}`))), u.count > 12 && h('details.small', {}, h('summary', {}, L('الباقي', 'The rest')), h('ul.stack.tight.paths', {}, u.files.slice(12).map((f) => h('li.mono.en', {}, `${f.file}:${f.line}`))))]
      : h('p.soft', {}, u.scripts.length || u.configs.length ? L('ما تُستورد في الكود، بس مستخدمة في: ', 'Not imported, but referenced in: ') : L('ما لقينا استيراد مباشر لها في الكود.', 'No direct import found in the code.'), h('span.mono', {}, [...u.scripts.map((s) => `scripts.${s}`), ...u.configs].join(', '))));
}

function updateView(r, id, p, to, u) {
  const { impact } = u;
  const t = p.targets.find((x) => x.version === to);
  const item = [...r.plan.minor.items, ...r.plan.major.items].find((i) => i.key === p.key && i.to === to);
  const versions = [...new Set([...(u.versions.includes(to) ? [] : [to]), ...u.versions])];
  const choose = h('select.input', { 'aria-label': L('النسخة', 'Version'), onchange: (e) => { location.hash = `${pkgHref(id, p.key)}/${e.target.value}`; } }, versions.map((v) => h('option', { value: v, selected: v === to }, v + (v === p.recommended ? L(' (ننصح بها)', ' (recommended)') : v === p.latest ? L(' (الأحدث)', ' (latest)') : ''))));
  const risks = [];
  if (impact.diff === 'major') risks.push(L('تغيير في الإصدار الرئيسي: ممكن فيه أشياء تنكسر. راجع "وش الجديد".', 'Major version change: some things may break. Read “What’s new”.'));
  for (const b of impact.blockedBy) risks.push([h('span.pkg', {}, `${b.name}@${b.version}`), L(' تتطلب ', ' requires '), h('span.ver', {}, `${p.name} ${b.range}`), b.compatibleFrom ? [L('، فحدّثها معها إلى ', ', so update it too, to '), h('span.ver', {}, b.compatibleFrom), L(' أو أحدث.', ' or newer.')] : L('، وما لها إصدار متوافق حتى الآن.', ', and has no compatible release yet.')]);
  for (const n of impact.needs) risks.push([L('النسخة الجديدة تحتاج ', 'The new version needs '), h('span.ver', {}, `${n.name} ${n.range}`), n.installed ? [L(' وعندك ', ', you have '), h('span.ver', {}, n.installed), '.'] : L(' وهي مو مثبتة عندك.', ', which is not installed.')]);
  if (impact.node && impact.node.ok === false) risks.push([L('تحتاج Node ', 'Needs Node '), h('span.ver', {}, impact.node.requires), L(' ومشروعك على ', ' and your project is on '), h('span.ver', {}, impact.node.project), '.']);
  if (impact.newInstallScript) risks.push(L('النسخة الجديدة تشغّل كود وقت التثبيت، والقديمة ما كانت تسوي كذا.', 'The new version runs code during installation; the old one did not.'));
  for (const x of t?.introduces || []) risks.push([L('تجيب معها ثغرة: ', 'Brings a vulnerability: '), h('span.pkg', {}, x.name), ' ', sev(x.severity), ' ', h('span.en', {}, inline(x.title || ''))]);

  const deps = impact.deps;
  const changedDeps = deps.added.length + deps.removed.length + deps.changed.length;
  const upd = { updates: [{ key: p.key, to }, ...u.together.map((x) => ({ key: x.key, to: x.to }))], refresh: u.also };
  return [
    h('section.stack', {}, h('div.row.between', {}, h('h3', {}, L('كيف تحدّثها', 'How to update')), h('label.row', {}, L('إلى النسخة', 'to version'), choose)),
      h('div.row', {}, move(p.installed, to), diffTag(impact.diff), item && h('span.sev.good', {}, icon('good'), L(`يحل ${count(item.resolves.length, 'vuln')}`, `Fixes ${count(item.resolves.length, 'vuln')}`)), t?.date && h('span.small.soft', {}, `${L('نُشرت', 'Released')} ${date(t.date)}`)),
      u.together.length > 0 && h('details', { open: u.together.length <= 4 }, h('summary', {}, L(`لازم تتحدث معها في نفس الأمر: ${count(u.together.length, 'pkg')}`, `Has to move in the same command: ${count(u.together.length, 'pkg')}`)), h('ul.stack.tight.small', {}, u.together.map((x) => h('li.row', {}, h('span.pkg', {}, x.name), move(x.from, x.to))))),
      u.commands.map(command), groupNotes(u, r.project.manager === 'npm'), trial(id, upd, { risk: p.name === '@angular/core' || u.together.some((x) => x.name === '@angular/core') ? (u.guide.length ? 'angular' : null) : impact.diff === 'major' ? 'major' : null })),
    h('section.stack', {}, h('h3', {}, L('وش بيتأثر', 'What it affects')),
      risks.length ? h('div.note.tone-wait', {}, h('ul.bul.stack.tight', {}, risks.map((x) => h('li', {}, x)))) : h('div.note.tone-ok', {}, L('ما لقينا تعارض مع مكتباتك ولا مع نسخة Node.', 'No conflict found with your other packages or Node version.')),
      usageBlock(p),
      h('dl.facts.small', {}, impact.node && [h('dt', {}, L('نسخة Node المطلوبة', 'Node version required')), h('dd.row', {}, h('span.ver', {}, impact.node.requires), impact.node.ok === null && h('span.soft', {}, L('مشروعك ما يحدد نسخة Node', 'your project does not state one')))],
        impact.dependents.length > 0 && [h('dt', {}, L('مكتبات تعتمد عليها', 'Packages that depend on it')), h('dd.mono.en', {}, impact.dependents.slice(0, 15).join(', '))]),
      changedDeps > 0 && h('details.small', {}, h('summary', {}, L(`تغييرات في مكتباتها الداخلية: ${changedDeps}`, `Changes in its own dependencies: ${changedDeps}`)), h('ul.stack.tight.mono.en', {}, deps.added.map((d) => h('li', {}, `+ ${d}`)), deps.removed.map((d) => h('li', {}, `- ${d}`)), deps.changed.map((d) => h('li', {}, `~ ${d.name}  ${d.from} → ${d.to}`))))),
  ];
}

function newsView(n) {
  const kinds = [['breaking', L('تغييرات ممكن تكسر كودك', 'Breaking changes')], ['security', L('إصلاحات أمنية', 'Security fixes')], ['removed', L('أشياء انحذفت', 'Removed')], ['deprecated', L('أشياء صارت مهجورة', 'Deprecated')], ['added', L('مميزات جديدة', 'New')], ['fixed', L('إصلاحات', 'Fixes')]].filter(([k]) => n.highlights[k].length);
  const missing = { 'no-repo': L('المكتبة ما تحدد مستودع على GitHub، فما لقينا سجل تغييرات.', 'The package does not name a GitHub repository, so there is no changelog to read.'), 'github-rate-limit': L('GitHub وقفنا مؤقتًا لكثرة الطلبات. جرّب بعد ساعة، أو أضف GITHUB_TOKEN في ملف .env.', 'GitHub is limiting requests. Try again in an hour, or add GITHUB_TOKEN to .env.'), 'fetch-failed': L('ما قدرنا نجيب سجل التغييرات.', 'The changelog could not be fetched.'), 'not-found': L('ما لقينا سجل تغييرات لهذي النسخ.', 'No changelog found for these versions.') }[n.reason];
  return h('section.stack', {}, h('div.row.between', {}, h('h3', {}, L('وش الجديد', 'What’s new')), h('span.small.soft', {}, count(n.releases, 'release'), n.source && [L('، المصدر: ', ', from '), h('a', { href: n.source.url }, n.source.kind === 'file' ? 'CHANGELOG' : 'GitHub Releases')])),
    missing && h('div.note', {}, missing, n.repoUrl && [' ', h('a', { href: `${n.repoUrl}/releases` }, L('افتح المستودع', 'Open the repository'))]),
    kinds.map(([k, title]) => h('div.stack.tight', {}, h('h3', {}, title), h('ul.md.small', { dir: 'ltr' }, n.highlights[k].slice(0, 8).map((x) => h('li', {}, h('span.chip', {}, x.version), ' ', inline(x.text)))), n.highlights[k].length > 8 && h('details.small', {}, h('summary', {}, L(`عرض ${n.highlights[k].length - 8} زيادة`, `Show ${n.highlights[k].length - 8} more`)), h('ul.md', { dir: 'ltr' }, n.highlights[k].slice(8).map((x) => h('li', {}, h('span.chip', {}, x.version), ' ', inline(x.text))))))),
    kinds.length > 0 && h('p.small.soft', {}, L('هذا تصنيف آلي من سجل التغييرات. اقرأ النص الكامل قبل التحديثات الكبيرة.', 'Sorted automatically from the changelog. Read the full text before a major update.')),
    n.sections.length > 0 && h('details', {}, h('summary', {}, L('سجل التغييرات كامل', 'Full changelog')), h('div.stack', {}, h('div.list', {}, n.sections.map((s) => h('details.fold', { open: n.sections.length === 1 }, h('summary', {}, h('span.ver', {}, s.title)), h('div.in', {}, markdown(s.body || '—'))))), n.total > n.sections.length && h('p.small.soft', {}, L('السجل طويل، والباقي في المصدر.', 'The log is long; the rest is at the source.')))),
    !n.sections.length && n.timeline.length > 0 && h('details.small', {}, h('summary', {}, L('الإصدارات وتواريخها', 'Releases and dates')), h('ul.stack.tight', {}, n.timeline.map((x) => h('li.row', {}, h('span.ver', {}, x.version), h('span.soft', {}, date(x.date)))))));
}

