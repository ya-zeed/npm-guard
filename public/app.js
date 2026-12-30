import { L, api, applyLang, count, date, errorText, h, icon, lang, setLang } from './ui.js';
import { SEV, nav, sev, viewHref } from './parts.js';
import { ALERTS, alertsTab, packagesTab, planTab, updatesTab, vulnsTab } from './views.js';
import { card, mapView } from './canvas.js';
import { inspect } from './inspector.js';
import { toMarkdown } from './report.js';
import { openAdd } from './add.js';
import { fixTab } from './fix.js';
import { live, wished } from './doctor.js';

const top = document.getElementById('top'), work = document.getElementById('work'), status = document.getElementById('status');
const VIEWS = { map: () => [L('الخريطة', 'Map'), 'map'], fix: () => [L('أصلحه لي', 'Fix it for me'), 'wrench'], plan: () => [L('الخطة الأمنية', 'Security plan'), 'list'], updates: () => [L('التحديثات', 'Updates'), 'up'], vulns: () => [L('الثغرات', 'Vulnerabilities'), 'shield'], packages: () => [L('المكتبات', 'Packages'), 'table'], alerts: () => [L('تنبيهات', 'Warnings'), 'bell'] };

let projects = [];
let report = null;
let shown = null; // `${id}/${view}` on screen, so opening a package does not redraw the page behind it
let map = null;
let token = 0; // discards answers for a page the user already left
const inspector = h('aside.inspector', { 'aria-label': L('تفاصيل المكتبة', 'Package details') });

/* ---------- shell ---------- */
function drawTop() {
  const p = projects.find((x) => x.id === nav.id);
  const r = nav.id && report;
  const evidence = r && (r.sources.npm.ok ? (r.sources.osv.ok ? 'ok' : 'wait') : 'bad');
  top.replaceChildren(...[
    h('a.brand', { href: '#/' }, brandMark(), h('span', {}, 'npm-guard')),
    p && switcher(p),
    r && h('nav.views', { 'aria-label': L('أقسام التقرير', 'Report sections') }, Object.entries(VIEWS).map(([k, f]) => h('a.btn.quiet', { href: viewHref(k), title: f()[0], 'aria-current': k === nav.view ? 'page' : null }, icon(f()[1]), h('span', {}, f()[0])))),
    h('span.spacer'),
    r && h(`span.pill.tone-${evidence}`, { title: evidence === 'ok' ? L('فحصنا الثغرات في npm وOSV', 'Vulnerabilities were looked up in npm and OSV') : L('جزء من مصادر الثغرات ما رد', 'Some vulnerability sources did not answer') }, h('i.lamp'), h('span.long', {}, evidence === 'ok' ? L('npm وOSV متصلين', 'npm and OSV checked') : evidence === 'wait' ? L('OSV ما رد', 'OSV did not answer') : L('npm ما رد', 'npm did not answer'))),
    h('button.btn.quiet', { type: 'button', lang: lang === 'ar' ? 'en' : 'ar', onclick: () => { setLang(lang === 'ar' ? 'en' : 'ar'); shown = null; route(); } }, icon('globe'), lang === 'ar' ? 'English' : 'العربية'),
    r && h('button.btn', { type: 'button', onclick: () => download(r) }, icon('download'), L('حمّل التقرير', 'Download report')),
    p && !p.error && h('button.btn.main', { type: 'button', onclick: () => startScan(nav.id) }, icon('refresh'), r ? L('أعد الفحص', 'Scan again') : L('افحص', 'Scan')),
    !nav.id && projects.length > 1 && h('button.btn', { type: 'button', onclick: scanAll }, icon('refresh'), L('افحص الكل', 'Scan all')),
    !nav.id && projects.length > 0 && h('button.btn.main', { type: 'button', onclick: addProject }, icon('plus'), L('أضف مشروع', 'Add a project')),
  ].filter(Boolean));
}
function brandMark() {
  const i = document.createElement('img');
  Object.assign(i, { src: '/icon.svg', alt: '', width: 26, height: 26 });
  return i;
}
const toneFor = (p) => (p.error ? 'bad' : p.scanning ? 'wait' : !p.last ? 'off' : { danger: 'bad', warn: 'wait', ok: 'ok', incomplete: 'wait' }[p.last.verdict]);
const total = (l) => SEV.reduce((s, k) => s + l.severity[k], 0);
const stateText = (p) => (p.error === 'project-missing' ? L('المجلد مو موجود', 'Folder is gone') : p.error ? L('ملف package.json فيه خطأ', 'package.json is broken') : p.scanning ? L('جاري الفحص', 'Scanning') : !p.last ? L('ما انفحص', 'Not scanned') : p.last.verdict === 'incomplete' ? L('فحص ناقص', 'Incomplete') : total(p.last) ? count(total(p.last), 'vuln') : L('سليم', 'Clean'));

function switcher(p) {
  const menu = h('div.menu', { hidden: true }, projects.filter((x) => !x.error).map((x) => h(`a.tone-${toneFor(x)}`, { href: `#/p/${x.id}`, 'aria-current': x.id === p.id ? 'true' : null }, h('i.lamp'), h('span.pkg', {}, x.name), h('span.small.soft', {}, stateText(x)), h('small.mono', {}, x.path))), h('button.btn.quiet', { type: 'button', onclick: () => { closeMenu(); addProject(); } }, icon('plus'), L('أضف مشروع', 'Add a project')));
  const btn = h('button.btn.quiet.switch', { type: 'button', 'aria-expanded': 'false', title: L('بدّل المشروع', 'Switch project'), onclick: () => { menu.hidden = !menu.hidden; btn.setAttribute('aria-expanded', String(!menu.hidden)); } }, h('bdi', {}, p.name), icon('chevrons'));
  return h('div.menu-wrap', {}, btn, menu);
}
const closeMenu = () => { const m = top.querySelector('.menu:not([hidden])'); if (m) { m.hidden = true; top.querySelector('.switch').setAttribute('aria-expanded', 'false'); return true; } return false; };
document.addEventListener('pointerdown', (e) => { if (!e.target.closest?.('.menu-wrap')) closeMenu(); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || document.querySelector('dialog') || closeMenu()) return;
  if (work.contains(inspector)) location.hash = viewHref(nav.view);
});

function drawStatus() {
  const r = nav.id && report;
  if (!r) {
    const ready = projects.filter((p) => p.last && !p.error);
    const risky = ready.filter((p) => p.last.verdict === 'danger').length;
    status.className = `statusbar tone-${!ready.length ? 'off' : risky ? 'bad' : 'ok'}`;
    status.replaceChildren(h('i.lamp'), h('span', {}, !projects.length ? L('ما فيه مشاريع.', 'No projects.') : !ready.length ? L(`لقينا ${projects.length} مشروع، وما انفحص شيء بعد.`, `${projects.length} projects found, none scanned yet.`) : L(`انفحص ${ready.length} من ${projects.length}، منها ${risky} مو آمن.`, `${ready.length} of ${projects.length} scanned, ${risky} not safe.`)), h('span.spacer'), h('span', {}, L('للقراءة فقط، ما نعدّل مشاريعك', 'Read-only: your projects are never changed')));
    return;
  }
  const tone = { danger: 'bad', warn: 'wait', ok: 'ok', incomplete: 'wait' }[r.verdict];
  status.className = `statusbar tone-${tone}`;
  status.replaceChildren(...[h('i.lamp'), h(r.totals.outdated ? 'a' : 'span', { href: r.totals.outdated ? viewHref('updates') : null }, L(`${count(r.totals.all, 'pkg')}، ${r.totals.outdated} من المباشرة لها إصدار أحدث.`, `${count(r.totals.all, 'pkg')}, ${r.totals.outdated} direct with a newer release.`)), h('span.when', {}, `${L('آخر فحص', 'Scanned')} ${date(r.scannedAt, true)}`), h('span.spacer'),
    r.alerts.length > 0 && h('a.problems-btn.tone-wait', { href: viewHref('alerts') }, icon('bell'), `${L('تنبيهات', 'Warnings')} ${r.alerts.length}`),
    r.vulns.length > 0 && h(`a.problems-btn.tone-${tone}`, { href: viewHref('vulns') }, icon('circleAlert'), count(r.vulns.length, 'vuln'))].filter(Boolean));
}
const stage = (...kids) => { work.className = 'workspace'; work.replaceChildren(h('div.stage', {}, kids)); };
const center = (...kids) => stage(h('div.center', {}, h('div.card.stack', {}, kids)));

/* ---------- projects ---------- */
async function home(mine) {
  const data = await api('/projects');
  if (mine !== token) return;
  projects = data.projects;
  document.title = 'npm-guard';
  drawTop();
  drawStatus();
  if (!projects.length) {
    center(h('h2', {}, L('أضف أول مشروع', 'Add your first project')),
      h('p.soft', {}, L('اختر مجلد المشروع من جهازك، ونفحصه لك على طول. تقدر تضيف أكثر من مشروع.', 'Pick a project folder on your computer and it is scanned right away. You can add as many as you like.')),
      h('div', {}, h('button.btn.main', { type: 'button', onclick: addProject }, icon('plus'), L('أضف مشروع', 'Add a project'))));
    return;
  }
  const yard = h('div.yard', {}, projects.map((p) => {
    const l = p.last;
    const c = card({ href: p.error ? null : `#/p/${p.id}`, name: p.name, sub: h('span.mono', {}, p.path), tone: toneFor(p), label: stateText(p), ico: icon('container'), cls: p.scanning ? '.is-busy' : '',
      body: [l && total(l) > 0 ? h('span.row', {}, SEV.filter((s) => l.severity[s]).map((s) => sev(s, l.severity[s]))) : h('span.small.soft', {}, p.lockfile || L('بدون ملف قفل', 'no lockfile')), l?.changed ? h('span.chip.warn', {}, L('تغيّر بعد الفحص', 'Changed since scan')) : l && h('span.small.soft', {}, date(l.scannedAt))] });
    return h('div.slot', {}, c, h('button.drop', { type: 'button', 'aria-label': L(`شيل ${p.name} من القائمة`, `Take ${p.name} off the list`), title: L('شيله من القائمة (ملفاته ما تنحذف)', 'Take off the list (its files stay)'), onclick: () => dropProject(p.id) }, icon('x')));
  }));
  stage(h('div.page', {}, h('div.in.stack', {}, yard)));
  if (projects.some((p) => p.scanning)) setTimeout(() => { if (mine === token) home(mine).catch(() => {}); }, 1500);
}
/** New projects are scanned right away. One new project opens its report; several stay on the list. */
function addProject() {
  openAdd(async (ids) => {
    if (!ids.length) return;
    for (const id of ids) await api(`/projects/${id}/scan`, {}).catch(() => {});
    projects = (await api('/projects')).projects;
    const next = ids.length === 1 ? `#/p/${ids[0]}` : '#/';
    if (location.hash === next || (next === '#/' && !location.hash)) route(); else location.hash = next;
  });
}
async function dropProject(id) {
  await api(`/projects/${id}/remove`, {}).catch(() => {});
  route();
}
async function scanAll() {
  for (const p of projects.filter((x) => !x.error)) await api(`/projects/${p.id}/scan`, {}).catch(() => {});
  route();
}

/* ---------- scanning ---------- */
async function startScan(id) {
  try { await api(`/projects/${id}/scan`, {}); } catch (e) { center(errorText(e)); return; }
  report = null; shown = null;
  const next = `#/p/${id}/${nav.view}`;
  if (location.hash === next) route(); else location.hash = next;
}
async function scanning(id, mine) {
  const label = h('p.soft', { role: 'status' });
  const fill = h('i');
  center(h('h2', {}, L('جاري فحص المشروع', 'Scanning the project')), label, h('div.bar', {}, fill), h('p.small.soft', {}, L('أول فحص ياخذ وقت أطول، وبعدها تنحفظ البيانات.', 'The first scan takes longer; data is cached afterwards.')));
  while (mine === token) {
    const job = await api(`/projects/${id}/scan`);
    if (job.state !== 'running') return job;
    const p = job.progress;
    label.textContent = { tree: L('نقرأ شجرة المكتبات…', 'Reading the dependency tree…'), advisories: L('نبحث عن الثغرات المعروفة…', 'Looking up known vulnerabilities…'), registry: L(`نجيب بيانات الإصدارات: ${p.done} من ${p.total}`, `Fetching version data: ${p.done} of ${p.total}`), fixes: L('نحسب أفضل طريقة للتحديث…', 'Working out the best updates…') }[p.step];
    fill.style.width = `${{ tree: 5, advisories: 15, registry: 20 + 65 * (p.done / (p.total || 1)), fixes: 90 }[p.step]}%`;
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}
function failed(id, error) {
  drawTop(); drawStatus();
  center(h('h2', {}, L('الفحص ما اكتمل', 'The scan did not finish')), errorText(error || {}), h('div', {}, h('button.btn.main', { type: 'button', onclick: () => startScan(id) }, L('جرّب مرة ثانية', 'Try again'))));
}

/** Make sure there is a report, scanning first when there is none. Returns false when the page moved on. */
async function ensureReport(id, mine) {
  if (report?.id === id) return true;
  if (!projects.some((p) => p.id === id)) projects = (await api('/projects')).projects;
  drawTop(); drawStatus();
  let job = await api(`/projects/${id}/scan`);
  for (let tries = 0; tries < 2; tries++) {
    if (job?.state === 'running') {
      job = await scanning(id, mine);
      if (!job || mine !== token) return false;
      projects = (await api('/projects')).projects;
    }
    if (job?.state === 'failed') { failed(id, job.error); return false; }
    try {
      const r = await api(`/projects/${id}/report`);
      if (mine !== token) return false;
      report = r;
      return true;
    } catch (e) {
      if (e.code !== 'no-report' || tries) throw e;
      job = await api(`/projects/${id}/scan`, {});
    }
  }
  return false;
}

/* ---------- report ---------- */
function verdict(r) {
  const urgent = r.prodSeverity.critical + r.prodSeverity.high;
  const evil = [...new Set(r.vulns.filter((v) => v.malware).map((v) => v.name))];
  const [title, text] = evil.length
    ? [L('فيه حزمة خبيثة في مشروعك', 'There is a malicious package in your project'), L(`احذفها الحين، وغيّر المفاتيح وكلمات المرور اللي على الجهاز: ${evil.join('، ')}`, `Remove it now and rotate the keys and passwords on this machine: ${evil.join(', ')}`)]
    : {
      danger: [L('مشروعك مو آمن حاليًا', 'Your project is not safe right now'), L(`فيه ${count(urgent, 'vuln')} بخطورة حرجة أو عالية في مكتبات تشتغل في الإنتاج.`, `${count(urgent, 'vuln')} rated critical or high in packages that run in production.`)],
      warn: [L('ما فيه خطر عاجل، بس يحتاج تحديث', 'Nothing urgent, but it needs updates'), L(`لقينا ${count(r.vulns.length, 'vuln')}، وما فيها حرجة أو عالية في الإنتاج.`, `${count(r.vulns.length, 'vuln')} found, none critical or high in production.`)],
      ok: [L('ما لقينا ثغرات معروفة', 'No known vulnerabilities'), L(`فحصنا ${count(r.totals.all, 'pkg')} وما عليها ثغرات منشورة حتى وقت الفحص.`, `${count(r.totals.all, 'pkg')} checked; none had a published vulnerability at scan time.`)],
      incomplete: [L('الفحص ما اكتمل', 'The scan is incomplete'), L('ما قدرنا نوصل لقاعدة بيانات الثغرات، فما نقدر نقول إن مشروعك آمن.', 'The vulnerability database could not be reached, so we cannot say the project is safe.')],
    }[r.verdict];
  const tone = evil.length ? 'bad' : { danger: 'bad', warn: 'wait', ok: 'ok', incomplete: 'wait' }[r.verdict];
  const fixes = r.plan.remove.length + r.plan.refresh.names.length + r.plan.minor.items.length + r.plan.major.items.length + r.plan.unfixable.items.length;
  return h(`section.notice.tone-${tone}`, {}, h('div', {}, h('strong', {}, title), h('p', {}, text)),
    r.vulns.length > 0 && h('div.row', {}, SEV.filter((s) => r.severity[s]).map((s) => sev(s, r.severity[s]))),
    fixes > 0 && nav.view !== 'fix' && h('a.btn.main', { href: viewHref('fix'), onclick: () => { wished.wish = null; } }, icon('wrench'), L('أصلحه لي', 'Fix it for me')));
}
function sourceNotes(r) {
  const out = [];
  if (r.changed && live.id !== r.id) out.push([L('مشروعك تغيّر بعد هذا الفحص. أعد الفحص عشان تشوف الوضع الحالي.', 'The project changed after this scan. Scan again to see where it stands now.')]);
  if (!r.sources.npm.ok && r.verdict !== 'incomplete') out.push([L('جزء من فحص الثغرات ما اكتمل، فالأرقام قد تكون أقل من الواقع.', 'Part of the vulnerability lookup failed, so these numbers may be too low.'), r.sources.npm.error]);
  if (!r.sources.osv.ok) out.push([L('ما قدرنا نفحص قائمة الحزم الخبيثة في OSV.dev. النتائج من قاعدة npm الرسمية فقط.', 'The malicious-package list at OSV.dev could not be checked. Findings come from npm’s own database only.'), r.sources.osv.error]);
  if (r.sources.registry.failed.length) out.push([L(`ما وصلتنا بيانات ${count(r.sources.registry.failed.length, 'pkg')} من npm، فاقتراحات تحديثها ناقصة.`, `Version data for ${count(r.sources.registry.failed.length, 'pkg')} did not load, so their update advice is incomplete.`), r.sources.registry.failed.slice(0, 10).join(', ')]);
  if (r.totals.unchecked) out.push([L(`${count(r.totals.unchecked, 'pkg')} ما انفحصت لأنها خاصة أو من خارج npm. تلقاها في التنبيهات.`, `${count(r.totals.unchecked, 'pkg')} could not be checked because they are private or not from npm. See Warnings.`)]);
  return out.map(([t, d]) => h('div.notice.tone-wait', {}, h('div', {}, h('p', {}, t), d && h('p.en.small', {}, d))));
}

async function project(id, key, to, mine) {
  if (report?.id !== id) { report = null; shown = null; stage(); }
  if (!await ensureReport(id, mine) || mine !== token) return;
  const r = report;
  if (nav.view !== 'fix') wished.wish = null; // walked away without starting it
  document.title = `${r.project.name} · npm-guard`;
  drawTop(); drawStatus();
  if (shown !== `${id}/${nav.view}`) {
    shown = `${id}/${nav.view}`;
    map = nav.view === 'map' ? mapView(r) : null;
    const body = { fix: fixTab, plan: planTab, updates: updatesTab, vulns: vulnsTab, packages: packagesTab, alerts: alertsTab }[nav.view];
    stage(verdict(r), sourceNotes(r), map ? map.el : h('div.page', { tabindex: -1 }, h('div.in', {}, body(r, id))));
  }
  work.classList.toggle('has-inspector', Boolean(key));
  if (!key) { inspector.remove(); map?.select(''); return; }
  if (!inspector.isConnected) work.append(inspector);
  map?.select(key);
  await inspect(inspector, r, key, to, () => mine !== token);
}

function download(r) {
  const url = URL.createObjectURL(new Blob([toMarkdown(r, ALERTS)], { type: 'text/markdown' }));
  const a = h('a', { download: `npm-guard-${r.project.name.replace(/[^\w.-]+/g, '-')}-${r.scannedAt.slice(0, 10)}.md` });
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- routing: #/p/<project>/<view>[/pkg/<package>[/<version>]] ---------- */
async function route() {
  const mine = ++token;
  const [page, id, view, , key, to] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  try {
    if (page === 'p' && id) {
      nav.id = id;
      nav.view = VIEWS[view] ? view : innerWidth < 860 ? 'plan' : 'map';
      await project(id, key, to, mine);
    } else {
      nav.id = null; report = null; shown = null;
      await home(mine);
    }
  } catch (e) {
    if (mine !== token) return;
    if (!e.code) console.error(e);
    shown = null;
    center(errorText(e), h('a', { href: '#/' }, L('كل المشاريع', 'All projects')));
  }
}
// Files were written: scan again, and show what is left to do at the top of the plan.
document.addEventListener('repair-ended', ({ detail: id }) => { if (nav.id === id) { nav.view = 'fix'; startScan(id); } else if (!nav.id) route(); });
document.addEventListener('project-written', ({ detail: id }) => { if (nav.id === id) { nav.view = 'plan'; startScan(id); } });
addEventListener('hashchange', route);
applyLang();
route();
