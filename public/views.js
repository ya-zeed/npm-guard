/** The list-style screens: plan, vulnerabilities, packages and warnings. */
import { L, command, count, date, h, icon } from './ui.js';
import { wished } from './doctor.js';
import { SEV, also, appliedCard, diffTag, groupNotes, groupTitle, howToFix, move, moveRow, pkgHref, sev, sevName, trial, viewHref, vulnCard, vulnsOf, worst } from './parts.js';

export function planTab(r, id) {
  const { plan } = r;
  const steps = [];
  const npm = r.project.manager === 'npm';
  const riskOf = (items) => (items.some((i) => i.name === '@angular/core' && i.kind === 'major') ? 'angular' : items.some((i) => i.kind === 'major') ? 'major' : null);
  const upd = (items) => items.map((i) => ({ key: i.key, to: i.to }));
  const fixes = (n) => h('span.sev.good', {}, icon('good'), L(`يحل ${count(n, 'vuln')}`, `Fixes ${count(n, 'vuln')}`));
  const step = (title, note, n, ...kids) => steps.push(h('li.card.step.stack', {}, h('div.stack.tight', {}, h('div.row.between', {}, h('h2', {}, h('span.n.num', {}, String(steps.length + 1)), title), n > 0 && fixes(n)), h('p.soft', {}, note)), kids));

  if (plan.remove.length) step(L('احذف الحزم الخبيثة', 'Remove malicious packages'), L('هذي حزم انكتبت عشان تضر. بعد الحذف غيّر كل المفاتيح وكلمات المرور اللي كانت على الجهاز، لأن الكود ممكن اشتغل وقت التثبيت.', 'These were written to do harm. After removing them, rotate every key and password that was on the machine, because the code may have run at install time.'), 0,
    plan.remove.map((m) => h('div.stack.tight', {}, h('div.row', {}, h('a.pkg', { href: pkgHref(id, r.packages.find((p) => p.pkg === m.name)?.key || `~${m.name}`) }, m.name), sev('critical')), m.commands.map(command),
      m.via.length > 0 && h('p.small', {}, L('وصلت لك عن طريق: ', 'It came in through: '), m.via.map((k) => [h('a.pkg', { href: pkgHref(id, k) }, k), ' ']), L('حدّثها لنسخة ما تستخدمها، أو احذفها بعد.', 'Update that package to a release without it, or remove it too.')))));
  if (plan.refresh.commands.length) step(L('حدّث المكتبات الداخلية', 'Refresh nested packages'), L('هذي مكتبات تستخدمها مكتباتك. تتحدث ضمن النطاق المسموح، فاحتمال إنها تكسر شيء قليل.', 'These are packages your packages use. They move inside the ranges already allowed, so breakage is unlikely.'), plan.refresh.resolves.length,
    plan.refresh.commands.map(command), trial(id, { refresh: plan.refresh.names }, { canApply: npm && !r.project.estimated }));
  if (plan.minor.items.length) step(L('حدّث المكتبات المتوافقة', 'Apply compatible updates'), L('نفس الإصدار الرئيسي، فالمفروض كودك يشتغل بدون تعديل. شغّل اختباراتك بعدها.', 'Same major version, so your code should keep working. Run your tests afterwards.'), plan.minor.resolves.length,
    h('div.moves', {}, plan.minor.items.map((i) => moveRow(i, id))), plan.minor.commands.map(command), trial(id, { updates: upd(plan.minor.items), refresh: also(plan.minor.items) }));
  const group = (g) => {
    if (g.items.length === 1) return h('div.stack.tight', {}, moveRow(g.items[0], id), g.commands.map(command), trial(id, { updates: upd(g.items), refresh: also(g.items) }, { risk: riskOf(g.items) }));
    const t = groupTitle(g);
    return h('div.sub.group.stack', {}, h('div.row.between', {}, h('h3.row', {}, h('span', {}, t.name), move(t.from, t.to), h('span.chip', {}, L(`${count(g.items.length, 'pkg')} مع بعض`, `${count(g.items.length, 'pkg')} together`))), g.resolves.length > 0 && fixes(g.resolves.length)),
      h('div.moves', {}, g.items.map((i) => moveRow(i, id, true))), g.commands.map(command), groupNotes(g, npm), trial(id, { updates: upd(g.items), refresh: also(g.items) }, { risk: riskOf(g.items) }));
  };
  if (plan.major.groups.length) step(L('التحديثات الكبيرة، مجموعة مجموعة', 'Major updates, one group at a time'), L('فيها تغييرات ممكن تكسر كودك. المكتبات المربوطة ببعض تتحدث في أمر واحد، وإلا npm يرفضها. افتح المكتبة وشوف وش تغيّر قبل ما تحدّثها.', 'These can break your code. Linked packages move in one command, otherwise npm refuses them. Open a package to see what changed before you update.'), plan.major.resolves.length,
    plan.major.groups.map(group));
  if (plan.blocked.length) step(L('تحديثات فيه مكتبة توقفها', 'Updates another package holds back'), L('ما لقينا نسخة تتوافق مع الكل. لازم تستبدل المكتبة اللي توقفها أو تنتظر إصدار جديد منها.', 'No set of versions fits everything. Replace the package in the way, or wait for a new release of it.'), 0,
    h('div.moves', {}, plan.blocked.map((b) => h('div.move', {}, h('span.grow.row', {}, h('a.pkg', { href: pkgHref(id, b.key) }, b.name), move(b.from, b.to)), b.by && h('span.small', {}, h('a.pkg', { href: pkgHref(id, b.by.key) }, `${b.by.name}@${b.by.version}`), L(' تتطلب ', ' requires '), h('span.ver', {}, `${b.by.needs} ${b.by.range}`))))));
  if (plan.unfixable.items.length) {
    const groups = Map.groupBy(plan.unfixable.items, (i) => i.name);
    step(L('ثغرات ما لها تحديث مباشر', 'Problems with no direct update'), L('ما فيه إصدار من مكتبتك يحلها. إما تستبدل المكتبة، أو تجبر النسخة الآمنة وتختبر زين.', 'No release of your direct package fixes these. Replace the package, or force the safe version and test well.'), 0,
      h('div.moves', {}, [...groups].map(([name, list]) => h('div.move', {}, h('span.grow.row', {}, h('span.pkg', {}, name), sev(worst(list))), h('span.small.soft', {}, L('عن طريق ', 'via '), [...new Set(list.flatMap((x) => x.directs))].map((k) => [h('a.pkg', { href: pkgHref(id, k) }, k), ' ']))))),
      plan.unfixable.override && [h('p.small', {}, L('لإجبار النسخة الآمنة، أضف هذا في ', 'To force the safe version, add this to '), h('code', {}, plan.unfixable.override.file), L(' ثم ثبّت المكتبات من جديد:', ' and install again:')), command(plan.unfixable.override.code)]);
  }
  const security = steps.length;
  const everything = [...plan.minor.items.filter((i) => !plan.major.items.some((m) => m.key === i.key)), ...plan.major.items];
  return h('div.stack', {},
    r.applied && appliedCard(id, r.applied),
    security ? null : h('div.note.tone-ok', {}, r.verdict === 'incomplete' ? L('ما فيه خطة أمنية لأن الفحص ما اكتمل.', 'No security plan because the scan is incomplete.') : L('ما فيه شيء أمني يحتاج تحديث.', 'Nothing needs a security update.')),
    [plan.refresh.names.length, plan.minor.items.length, plan.major.items.length].filter(Boolean).length > 1 && h('div.card.stack', {}, h('div.stack.tight', {}, h('h2', {}, L('تبي تعرف النتيجة قبل ما تبدأ؟', 'Want to see the result first?')), h('p.soft', {}, L('نطبق الخطة كلها على نسخة مؤقتة ونقول لك كم ثغرة تبقى. وإذا عجبتك النتيجة، نكتبها في مشروعك.', 'We apply the whole plan to a temporary copy and count what is left. If you like the result, we write it to your project.'))), trial(id, { updates: upd(everything), refresh: [...new Set([...plan.refresh.names, ...also(everything)])] }, { label: L('جرّب الخطة كاملة', 'Try the whole plan'), main: true, risk: riskOf(everything) })),
    h('ol.stack', {}, steps),
    (plan.routineMinor.items.length > 0 || plan.routineMajor.items.length > 0) && h('p', {}, h('a', { href: viewHref('updates') }, L('وفيه تحديثات مو أمنية، شوفها في قسم التحديثات', 'There are also updates that are not about security, on the Updates screen'))));
}

/** Newer releases without a security reason. Kept apart from the plan, so that neither hides the other. */
export function updatesTab(r, id) {
  const { routineMinor: small, routineMajor: big } = r.plan;
  const npm = r.project.manager === 'npm';
  const upd = (items) => ({ updates: items.map((i) => ({ key: i.key, to: i.to })), refresh: also(items) });
  const wishOf = (items, kind) => Object.fromEntries(items.filter((i) => (kind === 'major' ? i.kind === 'major' : true)).map((i) => [i.name, { from: i.from, to: i.to, kind }]));
  const raise = (wish, label, main) => h(`button.btn${main ? '.main' : ''}`, { type: 'button', onclick: () => { Object.assign(wished, { id, wish: wish() }); location.hash = viewHref('fix'); } }, icon('up'), label);
  const byHand = (kids) => h('details', {}, h('summary', {}, L('أو سوّها بنفسك', 'Or do it yourself')), h('div.in.stack', {}, kids));
  const rows = (items, inGroup) => (items.length > 6 ? h('details.small', {}, h('summary', {}, count(items.length, 'pkg')), h('div.moves', {}, items.map((i) => moveRow(i, id, inGroup)))) : h('div.moves', {}, items.map((i) => moveRow(i, id, inGroup))));

  const major = (g) => {
    const t = groupTitle(g), first = Number(t.from.split('.')[0]) + 1, last = Number(t.to.split('.')[0]);
    // Angular climbs one major at a time, so it can also stop on the way.
    const alone = g.items.length === 1 && g.items[0];
    const stop = g.guide.length > 0 && last > first && h('select.input', { 'aria-label': L('إلى أي إصدار', 'Up to which major') }, Array.from({ length: last - first + 1 }, (_, k) => last - k).map((v) => h('option', { value: v }, L(`إلى ${v}`, `Up to ${v}`))));
    const wish = () => { const w = wishOf(g.items, 'major'); if (stop && Number(stop.value) < last) w['@angular/core'].to = `${stop.value}.0.0`; return w; };
    return h('section.card.step.stack.tone-off', {}, h('div.row.between', {}, h('h3.row', {}, alone ? h('a.pkg', { href: `${pkgHref(id, alone.key)}/${alone.to}` }, t.name) : h('span', {}, t.name), move(t.from, t.to), alone ? !alone.prod && h('span.chip', {}, L('للتطوير فقط', 'dev only')) : h('span.chip', {}, L(`${count(g.items.length, 'pkg')} مع بعض`, `${count(g.items.length, 'pkg')} together`))),
      g.items[0].introduces?.length > 0 && h('span.small.sev.moderate', {}, icon('moderate'), L('فيها ثغرات معروفة', 'has known vulnerabilities'))),
      !alone && rows(g.items, true), h('div.row', {}, stop, raise(wish, L('ارفعها لي', 'Upgrade it for me'), true)),
      byHand([g.commands.map(command), groupNotes(g, npm), trial(id, upd(g.items), { risk: g.guide.length ? 'angular' : 'major' })]));
  };
  if (!small.items.length && !big.items.length) return h('div.note.tone-ok', {}, L('ما فيه إصدارات أحدث تناسب مشروعك الحين.', 'There are no newer releases that suit your project right now.'), big.blocked.length > 0 && held(big.blocked, id));
  return h('div.stack', {},
    h('div.card.stack.tight', {}, h('h2', {}, L('تحديثات مو أمنية', 'Updates that are not about security')), h('p.soft', {}, L('إصدارات أحدث من مكتباتك: مزايا جديدة وإصلاحات. مو مستعجلة، وارفع اللي تبيه بس.', 'Newer releases of your packages, with new features and fixes. No rush; take only the ones you want.')),
      r.vulns.length > 0 && h('p', {}, L(`عندك ${count(r.vulns.length, 'vuln')}. الأفضل تبدأ بـ `, `You have ${count(r.vulns.length, 'vuln')}. Better start with `), h('a', { href: viewHref('plan') }, L('الخطة الأمنية', 'the security plan')), '.')),
    small.items.length > 0 && h('section.card.step.stack.tone-ok', {}, h('div.row.between', {}, h('h2', {}, L('تحديثات خفيفة', 'Small updates')), h('span.small.soft', {}, count(small.items.length, 'pkg'))), h('p.soft', {}, L('نفس الإصدار الرئيسي، فالمفروض كودك يشتغل بدون تعديل.', 'Same major version, so your code should keep working.')),
      rows(small.items), h('div', {}, raise(() => wishOf(small.items, 'minor'), L('حدّثها كلها لي', 'Update them all for me'), true)), byHand([small.commands.map(command), trial(id, upd(small.items))])),
    big.groups.length > 0 && h('div.row.between', {}, h('div.stack.tight', {}, h('h2', {}, L('إصدارات جديدة', 'New major versions')), h('p.soft', {}, L('فيها تغييرات ممكن تحتاج تعديل في الكود. اضغط اسم المكتبة وشوف وش الجديد.', 'These can need changes in your code. Open a package to see what is new.'))),
      big.groups.length > 1 && raise(() => wishOf(big.items, 'major'), L('ارفعها كلها لي', 'Upgrade them all for me'))),
    big.groups.map(major),
    big.blocked.length > 0 && held(big.blocked, id));
}
const held = (list, id) => h('section.card.stack', {}, h('div.stack.tight', {}, h('h2', {}, L('ما تترفع الحين', 'Cannot move yet')), h('p.soft', {}, L('لها إصدار أحدث، بس مكتبة ثانية عندك ما تدعمه.', 'A newer release exists, but another package of yours does not support it.'))),
  h('div.moves', {}, list.map((b) => h('div.move', {}, h('span.grow.row', {}, h('a.pkg', { href: pkgHref(id, b.key) }, b.name), move(b.from, b.to)), b.by && h('span.small', {}, h('a.pkg', { href: pkgHref(id, b.by.key) }, `${b.by.name}@${b.by.version}`), L(' تتطلب ', ' requires '), h('span.ver', {}, `${b.by.needs} ${b.by.range}`))))));

function filters(...kids) { return h('div.row.filters', { role: 'search' }, kids); }
export function vulnsTab(r, id) {
  if (!r.vulns.length) return h('div.card', {}, r.verdict === 'incomplete' ? L('الفحص ما اكتمل، فما نقدر نعرض نتيجة.', 'The scan is incomplete, so there is nothing to show.') : L('ما فيه ثغرات معروفة.', 'No known vulnerabilities.'));
  const list = h('div.list');
  const q = h('input.input', { type: 'search', placeholder: L('اسم المكتبة أو رقم CVE', 'Package or CVE'), 'aria-label': L('بحث', 'Search'), oninput: draw });
  const s = h('select.input', { 'aria-label': L('الخطورة', 'Severity'), onchange: draw }, h('option', { value: '' }, L('كل الدرجات', 'All severities')), SEV.map((x) => h('option', { value: x }, sevName(x))));
  const prod = h('input', { type: 'checkbox', onchange: draw });
  function draw() {
    const text = q.value.trim().toLowerCase();
    const hit = r.vulns.filter((v) => (!s.value || v.severity === s.value) && (!prod.checked || v.prod) && (!text || [v.name, v.cve, v.id, v.title].some((x) => x?.toLowerCase().includes(text))));
    const groups = [...Map.groupBy(hit, (v) => v.name)];
    list.replaceChildren(...(groups.length ? groups.map(([name, vs]) => h('details.fold', { open: groups.length === 1 }, h('summary', {}, h('span.pkg', {}, name), h('span.ver.soft', {}, [...new Set(vs.flatMap((v) => v.versions))].join(', ')), SEV.filter((x) => vs.some((v) => v.severity === x)).map((x) => sev(x, vs.filter((v) => v.severity === x).length)), !vs.some((v) => v.prod) && h('span.chip', {}, L('للتطوير فقط', 'dev only')), !vs.some((v) => v.direct) && h('span.chip', {}, L('داخلية', 'nested'))), h('div.in', {}, howToFix(r, id, vs), vs.map(vulnCard)))) : [h('p.soft.note', {}, L('ما فيه نتائج بهذا الفلتر.', 'Nothing matches this filter.'))]));
  }
  draw();
  return h('div.stack', {}, filters(q, s, h('label.check', {}, prod, L('الإنتاج فقط', 'Production only'))), list);
}
export function packagesTab(r, id) {
  const wrap = h('div');
  const q = h('input.input', { type: 'search', placeholder: L('ابحث باسم المكتبة', 'Search packages'), 'aria-label': L('بحث', 'Search'), oninput: draw });
  const s = h('select.input', { 'aria-label': L('عرض', 'Show'), onchange: draw }, [['all', L('كل المكتبات المباشرة', 'All direct packages')], ['vuln', L('اللي فيها ثغرات', 'With vulnerabilities')], ['old', L('اللي لها تحديث', 'With updates')], ['tree', L('كل الشجرة مع الداخلية', 'The whole tree')]].map(([v, t]) => h('option', { value: v }, t)));
  function draw() {
    const text = q.value.trim().toLowerCase();
    if (s.value === 'tree') {
      const all = r.tree.filter((n) => n.name.toLowerCase().includes(text));
      wrap.replaceChildren(h('div.scroll', {}, h('table', {}, h('thead', {}, h('tr', {}, [L('المكتبة', 'Package'), L('النسخة', 'Version'), L('الثغرات', 'Vulnerabilities'), L('جاية عن طريق', 'Brought in by')].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', {}, all.slice(0, 1500).map((n) => h('tr', {}, h('td', {}, h('span.pkg', {}, n.name)), h('td.ver', {}, n.version || n.source), h('td', {}, n.vulns ? h('span.sev.high', {}, icon('high'), String(n.vulns)) : ''), h('td.small', {}, n.direct ? L('مباشرة', 'direct') : h('span.mono', {}, n.via.slice(0, 3).join(', '), n.via.length > 3 ? '…' : '')))))))
        , all.length > 1500 && h('p.small.soft', {}, L(`نعرض أول 1500 من ${all.length}. استخدم البحث للباقي.`, `Showing the first 1500 of ${all.length}. Search for the rest.`)));
      return;
    }
    const rows = r.packages.filter((p) => p.name.toLowerCase().includes(text) && (s.value !== 'vuln' || p.risk) && (s.value !== 'old' || p.diff !== 'none'));
    wrap.replaceChildren(rows.length ? h('div.scroll', {}, h('table', {}, h('thead', {}, h('tr', {}, [L('المكتبة', 'Package'), L('عندك', 'Installed'), L('ننصح بـ', 'Recommended'), L('آخر إصدار', 'Latest'), L('الثغرات', 'Vulnerabilities'), L('مستخدمة في', 'Used in')].map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, rows.map((p) => {
        const t = p.targets.find((x) => x.version === p.recommended);
        const n = vulnsOf(r, p);
        return h('tr', {}, h('td', {}, h('a.pkg', { href: pkgHref(id, p.key) }, p.name), ' ', !p.prod && h('span.chip', {}, L('للتطوير', 'dev')), ' ', p.deprecated && h('span.chip.warn', {}, L('مهجورة', 'deprecated'))),
          h('td.ver', {}, p.installed || p.source), h('td', {}, t ? h('span.row', {}, h('span.ver', {}, t.version), diffTag(t.diff)) : h('span.soft', {}, '—')), h('td.ver', {}, p.latest || '—'),
          h('td', {}, n.length ? h(`span.sev.${worst(n)}`, {}, icon(worst(n)), String(n.length)) : h('span.sev.good', {}, icon('good'), L('سليمة', 'Clean'))),
          h('td.small', {}, p.usage?.count ? count(p.usage.count, 'file') : h('span.soft', {}, p.usage?.scripts.length || p.usage?.configs.length ? L('الإعدادات', 'config') : '—')));
      })))) : h('p.card.soft', {}, L('ما فيه نتائج.', 'Nothing found.')));
  }
  draw();
  return h('div.stack', {}, filters(q, s), wrap);
}

export const ALERTS = {
  'no-lockfile': () => [L('ما فيه ملف قفل', 'No lockfile'), L('النسخ في هذا التقرير تقديرية: هي اللي بتتثبت لو ثبّت اليوم. شغّل npm install وارفع package-lock.json مع المشروع عشان كل جهاز ياخذ نفس النسخ.', 'Versions here are an estimate: what would be installed today. Run npm install and commit package-lock.json so every machine gets the same versions.')],
  'bun-binary': () => [L('ملف bun.lockb ما ينقرأ', 'bun.lockb cannot be read'), L('حوّله للصيغة النصية بهذا الأمر ثم أعد الفحص: bun install --save-text-lockfile', 'Convert it to the text format, then scan again: bun install --save-text-lockfile')],
  'many-lockfiles': () => [L('أكثر من ملف قفل', 'More than one lockfile'), L('فحصنا ملف واحد فقط. احذف الملفات اللي ما تستخدمها عشان ما تختلف النسخ بين الأجهزة.', 'Only one was scanned. Delete the ones you do not use so versions do not drift between machines.')],
  'removed-version': () => [L('نسخ محذوفة من npm', 'Versions removed from npm'), L('النسخة اللي عندك ما عادت موجودة في npm. أحيانًا تنحذف لأنها خبيثة، فتأكد منها.', 'The installed version no longer exists on npm. Sometimes that is because it was malicious, so check it.')],
  young: () => [L('نسخ منشورة من أقل من أسبوع', 'Released less than a week ago'), L('الإصدارات الجديدة جدًا أخطر لو انسرق حساب الناشر. ما فيه دليل على مشكلة، بس انتبه لها.', 'Very new releases are riskier if a publisher account was hijacked. Nothing is known to be wrong; keep an eye on them.')],
  'unusual-source': () => [L('مكتبات من خارج npm', 'Packages from outside npm'), L('جاية من git أو رابط أو سجل خاص، وما نقدر نفحصها. ما أرسلنا أسماءها لأي جهة.', 'These come from git, a URL or a private registry and cannot be checked. Their names were not sent anywhere.')],
  'not-found': () => [L('مكتبات غير موجودة في npm', 'Not found on npm'), L('إذا كانت خاصة فيكم احجز اسمها، لأن أي أحد يقدر ينشر حزمة بنفس الاسم.', 'If these are private, reserve the names: anyone could publish a package under them.')],
  'install-scripts': () => [L('تشغّل كود وقت التثبيت', 'Run code during installation'), L('أغلبها سليمة، بس هذا أشهر مدخل للحزم الخبيثة. تأكد إنك تعرفها.', 'Most are fine, but this is the usual way in for malicious packages. Make sure you recognise them.')],
  deprecated: () => [L('مكتبات مهجورة', 'Deprecated packages'), L('صاحبها أعلن إنه وقف دعمها أو وقف هذي النسخة. خطط لاستبدالها.', 'The author has stopped supporting the package or this version. Plan a replacement.')],
  stale: () => [L('ما تحدثت من أكثر من سنتين', 'No release in over two years'), L('ممكن تكون مكتملة وما تحتاج تحديث، وممكن تكون متروكة.', 'It may simply be finished, or it may be abandoned.')],
  unused: () => [L('يمكن ما تستخدمها', 'Possibly unused'), L('ما لقينا لها استخدام في الكود أو الإعدادات أو السكربتات. تأكد قبل ما تحذفها.', 'No use found in code, config or scripts. Double-check before removing.')],
  missing: () => [L('موجودة في package.json وناقصة من ملف القفل', 'In package.json but missing from the lockfile'), L('ملف القفل قديم. ثبّت المكتبات من جديد ثم أعد الفحص.', 'The lockfile is out of date. Install again, then rescan.')],
};
export function alertsTab(r, id) {
  if (!r.alerts.length) return h('div.card', {}, L('ما فيه تنبيهات.', 'No warnings.'));
  return h('div.list', {}, r.alerts.map((a) => {
    const [title, text] = ALERTS[a.type]();
    const note = (i) => (a.type === 'young' ? L(`قبل ${count(Number(i.note), 'day')}`, `${count(Number(i.note), 'day')} ago`) : a.type === 'stale' ? `${L('آخر إصدار', 'last release')} ${date(i.note)}` : i.note);
    return h('details.fold', { open: !a.items.length }, h('summary', {}, h('strong', {}, title), a.items.length > 0 && h('span.soft', {}, String(a.items.length))), h('div.in.stack', {}, h('p', {}, text),
      a.items.length > 0 && h('div.moves', {}, a.items.map((i) => h('div.move', {}, h('span.grow', {}, h('span.pkg', {}, i.version ? `${i.name}@${i.version}` : i.name)), i.note && h('span.small.soft', { dir: 'auto' }, note(i)), i.via?.length > 0 && !i.direct && h('span.small.soft', {}, L('عن طريق ', 'via '), h('a.pkg', { href: pkgHref(id, i.via[0]) }, i.via[0])))))));
  }));
}

