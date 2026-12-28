/** Pieces shared by every screen. */
import { L, api, command, count, date, errorText, h, icon, inline, markdown, pick } from './ui.js';
import { explain, reach } from './words.js';

export const nav = { id: null, view: 'map' };
export const SEV = ['critical', 'high', 'moderate', 'low'];
export const sevName = (s) => ({ critical: L('حرجة', 'Critical'), high: L('عالية', 'High'), moderate: L('متوسطة', 'Moderate'), low: L('منخفضة', 'Low') }[s] || s);
export const sev = (s, n) => h(`span.sev.${s}`, {}, icon(s), n !== undefined && h('span.num', {}, String(n)), sevName(s));
export const good = (text) => h('span.sev.good', {}, icon('good'), text);
export const diffTag = (d) => d && d !== 'none' && h(`span.chip.${d}`, {}, { patch: L('إصلاح بسيط', 'Patch'), minor: L('تحديث متوافق', 'Compatible'), major: L('تغيير كبير', 'Major') }[d]);
export const move = (from, to) => h('span.ver', {}, `${from} → ${to}`);
export const viewHref = (view) => `#/p/${nav.id}/${view}`;
export const pkgHref = (id, key) => `#/p/${id}/${nav.view}/pkg/${encodeURIComponent(key)}`;
export const worst = (list) => SEV.find((s) => list.some((x) => x.severity === s)) || 'low';
export const toneOf = (list) => (!list.length ? 'ok' : ['critical', 'high'].includes(worst(list)) ? 'bad' : 'wait');
export const vulnsOf = (r, p) => r.vulns.filter((v) => p.ownVulns.includes(v.key) || p.nestedVulns.includes(v.key));
export const also = (items) => [...new Set(items.flatMap((i) => i.also || []))];

/** What a group of linked packages is called: the framework it belongs to, not whichever package comes first. */
export function groupTitle(g) {
  const lead = [['@angular/core', 'Angular'], ['next', 'Next.js'], ['react', 'React'], ['vue', 'Vue'], ['vite', 'Vite'], ['jest', 'Jest'], ['eslint', 'ESLint']].find(([n]) => g.items.some((i) => i.name === n));
  const i = g.items.find((x) => x.name === lead?.[0]) || g.items[0];
  return { name: lead?.[1] || i.name, from: i.from, to: i.to };
}
/** Notes that go with the command of a linked group. */
export function groupNotes(g, npm) {
  return [
    npm && g.commands.some((c) => c.includes('--force')) && h('p.small.soft', {}, L('حطينا ', 'The command has '), h('code', {}, '--force'), L(' لأن npm يقارن بالنسخ القديمة ويرفض، مع إن النسخ الجديدة مختارة عشان تتوافق مع بعض. جرّبها بالزر قبل. ولو وقف npm برسالة ', ' because npm compares against the old versions and refuses, although the new ones were chosen to fit each other. Use the button to try it first. If npm stops with '), h('code', {}, 'Cannot read properties of null'), L('، حدّثه:', ', update npm:'), ' ', h('code', {}, 'npm install -g npm@11')),
    g.guide?.length > 0 && h('div.note.stack.tight', {}, h('strong', {}, L('Angular له طريقة رسمية تعدّل كودك معها', 'Angular has an official way that also migrates your code')), h('p.small', {}, L('ننصح بها بدل الأمر اللي فوق: إصدار رئيسي واحد كل مرة، وتأكد إن المشروع يشتغل قبل اللي بعده. بعد ما تخلص، افحص المشروع من جديد عشان يبين لك اللي باقي.', 'Prefer it to the command above: one major at a time, checking that the project runs before the next. When done, scan again to see what is left.')), g.guide.map(command)),
  ];
}

export function moveRow(i, id, inGroup) {
  return h('div.move', {}, h('span.grow.row', {}, h('a.pkg', { href: `${pkgHref(id, i.key)}/${i.to}` }, i.name), inGroup && !i.resolves.length ? h('span.chip', {}, L('تتحرك معها', 'moves along')) : diffTag(i.kind), !i.prod && h('span.chip', {}, L('للتطوير فقط', 'dev only'))),
    move(i.from, i.to), i.resolves.length > 0 && h('span.small.soft', {}, L(`يحل ${count(i.resolves.length, 'vuln')}`, `fixes ${count(i.resolves.length, 'vuln')}`)),
    i.introduces?.length > 0 && h('span.small.sev.moderate', {}, icon('moderate'), L(`ويضيف ${count(i.introduces.length, 'vuln')}`, `adds ${count(i.introduces.length, 'vuln')}`)));
}

/** Try an update on a copy, or write it into the project. `risk`: 'major' or 'angular' adds a warning first. */
export function trial(id, body, { label, main, risk, canApply = true } = {}) {
  const out = h('div.out', { 'aria-live': 'polite' });
  const buttons = [];
  const run = async (text, job) => {
    for (const b of buttons) b.disabled = true;
    out.replaceChildren(h('p.soft', {}, text));
    try { await job(); } catch (e) { out.replaceChildren(errorText(e)); }
    for (const b of buttons) b.disabled = false;
  };
  const write = (force) => run(L('نجرّبه أول، ولو نجح نكتبه في مشروعك… ممكن ياخذ دقيقة.', 'Trying it first, then writing it to your project… this can take a minute.'), async () => {
    const r = await api(`/projects/${id}/apply`, { ...body, force });
    if (r.applied) { document.dispatchEvent(new CustomEvent('project-written', { detail: id })); return; }
    out.replaceChildren(h('div.stack', {}, h('p', {}, h('strong', {}, L('ما كتبنا شيء في مشروعك.', 'Nothing was written to your project.'))), trialResult(r.trial),
      r.confirm && h('div', {}, h('button.btn', { type: 'button', onclick: () => write(true) }, L('طبّق على أي حال', 'Apply anyway')))));
  });
  const ask = () => {
    const yes = h('button.btn.main', { type: 'button', onclick: () => write(false) }, icon('wrench'), L('نعم، طبّق', 'Yes, apply'));
    out.replaceChildren(h('div.note.stack.tone-wait', {}, h('p', {}, L('بنغيّر النسخ في ', 'This changes the versions in '), h('code', {}, 'package.json'), L(' وملف القفل حق npm. ناخذ نسخة من الملفات قبل، وتقدر ترجّعها بضغطة.', ' and npm’s lockfile. The files are copied first, and one click brings them back.')),
      risk && h('p', {}, risk === 'angular'
        ? L('هذا يغيّر نسخ Angular بس، وما يعدّل كودك. لو تبي كودك يتعدل معها، استخدم أوامر ng update بدل هذا الزر.', 'This only changes the Angular versions, not your code. To have your code migrated as well, use the ng update commands instead of this button.')
        : L('فيه تغييرات كبيرة ممكن تكسر كودك. شغّل مشروعك واختباراتك بعدها.', 'It includes major changes that can break your code. Run your project and its tests afterwards.')),
      h('div.row', {}, yes, h('button.btn', { type: 'button', onclick: () => { out.replaceChildren(); buttons[1].focus(); } }, L('لا', 'No')))));
    yes.focus();
  };
  buttons.push(h('button.btn', { type: 'button', onclick: () => run(L('نجرّب على نسخة مؤقتة… ممكن ياخذ دقيقة.', 'Trying it on a temporary copy… this can take a minute.'), async () => out.replaceChildren(trialResult(await api(`/projects/${id}/simulate`, body)))) },
    icon('flask'), label || L('جرّب بدون تعديل مشروعك', 'Try without touching your project')));
  if (canApply) buttons.push(h(`button.btn${main ? '.main' : ''}`, { type: 'button', onclick: ask }, icon('wrench'), main ? L('طبّق الخطة على مشروعي', 'Apply the plan to my project') : L('طبّق على مشروعي', 'Apply to my project')));
  return h('div.stack', {}, h('div.row', {}, buttons), out);
}

/** What was written last, what is left to do, and the way back. */
export function appliedCard(id, a) {
  const out = h('div.out', { 'aria-live': 'polite' });
  const undo = async (force) => {
    try {
      await api(`/projects/${id}/undo`, { force });
      document.dispatchEvent(new CustomEvent('project-written', { detail: id }));
    } catch (e) {
      out.replaceChildren(e.code !== 'edited-since' ? errorText(e) : h('div.note.stack.tight.tone-wait', {}, h('p', {}, L('هذا الملف تغيّر بعد التحديث: ', 'This file changed after the update: '), h('code', {}, e.detail), L('. لو رجّعناه، يروح أي تعديل سويته فيه بعدها.', '. Bringing it back drops whatever was changed in it since.')),
        h('div', {}, h('button.btn', { type: 'button', onclick: () => undo(true) }, L('رجّعه على أي حال', 'Bring it back anyway')))));
    }
  };
  return h(`section.card.stack.tone-${a.installed ? 'ok' : 'wait'}.applied`, {},
    h('div.stack.tight', {}, h('h2', {}, a.installed ? L('التحديث انكتب وتثبّت', 'The update is written and installed') : L('التحديث انكتب في ملفاتك، وباقي تثبّته', 'The update is in your files; now install it')),
      h('p.soft', {}, L(`${count(a.moved.length, 'pkg')} تغيّرت نسختها في `, `${count(a.moved.length, 'pkg')} moved in `), h('span.mono', {}, a.files.join(', ')), ` · ${date(a.at, true)}`)),
    !a.installed && [h('p', {}, L('مشروعك للحين يشتغل بالنسخ القديمة. شغّل هذا داخل مجلد المشروع، ثم جرّب مشروعك واختباراتك:', 'Your project still runs the old versions. Run this inside the project folder, then check your project and its tests:')), a.next.map(command),
      !a.lock && h('p.small.soft', {}, L('ملف القفل يتحدّث وقت التثبيت. أعد الفحص بعده عشان تشوف النتيجة الصحيحة.', 'The lockfile is updated during the install. Scan again afterwards to see the real result.'))],
    a.manual.length > 0 && h('p.small', {}, L('هذي ما تغيّرت لأن نسختها مكتوبة برا package.json: ', 'Not changed, because their version is kept outside package.json: '), h('span.mono', {}, a.manual.join(', '))),
    h('div.row', {}, h('button.btn', { type: 'button', onclick: () => undo(false) }, icon('refresh'), L('رجّع الملفات مثل ما كانت', 'Bring the old files back')),
      h('button.btn.quiet', { type: 'button', onclick: async (e) => { const box = e.target.closest('.applied'); await api(`/projects/${id}/applied/hide`, {}).catch(() => {}); box.remove(); } }, L('تمام، اخفِ هذا', 'Done, hide this'))), out);
}
export function trialResult(s) {
  if (!s.ok) {
    return h('div.note.tone-bad.stack.tight', {}, h('p', {}, s.code === 'ERESOLVE' ? L('فيه مكتبات عندك ما تتوافق مع بعض، وnpm رفض يطبق التحديث.', 'Some of your packages do not fit each other, and npm refused the update.') : s.code === 'TIMEOUT' ? L('npm أخذ وقت طويل فوقفناه. جرّب مرة ثانية.', 'npm took too long, so it was stopped. Try again.') : L('npm ما قدر يطبق التحديث.', 'npm could not apply the update.')), h('details', {}, h('summary', {}, L('رسالة npm', 'Message from npm')), h('pre.small.wrap', {}, s.message.slice(0, 1500))));
  }
  const names = (list, f) => h('ul.stack.tight.small', {}, list.slice(0, 200).map((x) => h('li.row', {}, f(x))));
  const fold = (title, n, body) => n > 0 && h('details', {}, h('summary', {}, `${title}: ${n}`), body);
  const vulnLine = (v) => [sev(v.severity), h('span.pkg', {}, `${v.name}@${v.version}`), h('span.en', {}, inline(v.title || ''))];
  return h(`div.note.stack.tone-${s.introduced.length || s.conflicts.length ? 'wait' : s.after ? 'off' : 'ok'}`, {},
    h('p', {}, h('strong', {}, L(`قبل: ${count(s.before, 'vuln')}. بعد: ${count(s.after, 'vuln')}.`, `Before: ${count(s.before, 'vuln')}. After: ${count(s.after, 'vuln')}.`)), !s.checked && L(' (فحص الثغرات ما اكتمل)', ' (vulnerability lookup incomplete)')),
    s.introduced.length > 0 && h('div.stack.tight', {}, h('p', {}, L(`انتبه: التحديث يضيف ${count(s.introduced.length, 'vuln')} ما كانت موجودة:`, `Careful: the update brings ${count(s.introduced.length, 'vuln')} you did not have:`)), names(s.introduced, vulnLine)),
    s.conflicts.length > 0 && h('div.stack.tight', {}, h('p', {}, L('npm يكمل التثبيت، بس فيه مكتبات ما تتوافق مع بعض وقد ما تشتغل:', 'npm would finish the install, but these packages do not match and may not work:')), names(s.conflicts, (c) => [h('span.pkg', {}, c.by), L('تتطلب', 'requires'), h('span.ver', {}, c.needs), L('وبيصير عندك', 'but would get'), h('span.ver', {}, c.have)])),
    fold(L('ثغرات تنحل', 'Fixed'), s.fixed.length, names(s.fixed, vulnLine)),
    fold(L('ثغرات تبقى', 'Still there'), s.remaining.length, names(s.remaining, vulnLine)),
    fold(L('مكتبات تتغير نسختها', 'Packages that change version'), s.changed.length, names(s.changed, (c) => [h('span.pkg', {}, c.name), h('span.ver', {}, `${c.from.join(', ')} → ${c.to.join(', ')}`), c.major && diffTag('major')])),
    fold(L('مكتبات تنضاف', 'Packages added'), s.added.length, names(s.added, (c) => h('span.pkg', {}, `${c.name}@${c.versions.join(', ')}`))),
    fold(L('مكتبات تنحذف', 'Packages removed'), s.removed.length, names(s.removed, (c) => h('span.pkg', {}, `${c.name}@${c.versions.join(', ')}`))),
    !s.exact && h('p.small.soft', {}, L('النتيجة تقريبية: التجربة تمت بـ npm، ومدير الحزم عندك ممكن يختار ترتيب مختلف.', 'Approximate: the trial ran with npm, and your package manager may resolve some packages differently.')),
    s.dropped.length > 0 && h('p.small.soft', {}, L('ما دخلت في التجربة لأنها من خارج npm: ', 'Left out because they are not from npm: '), h('span.mono', {}, s.dropped.join(', '))));
}

export function howToFix(r, id, vs) {
  const keys = new Set(vs.map((v) => v.key));
  const rows = [];
  const bad = r.plan.remove.find((m) => m.name === vs[0].name);
  if (bad) return h('div.note.tone-bad.stack.tight', {}, h('strong', {}, L('حزمة خبيثة: احذفها، لا تحدّثها', 'Malicious package: remove it, do not update it')), bad.commands.map(command), h('p', {}, bad.commands.length ? L('بعدها غيّر المفاتيح وكلمات المرور اللي على الجهاز.', 'Then rotate the keys and passwords on this machine.') : L('احذف أو حدّث المكتبة اللي جابتها، ثم غيّر المفاتيح وكلمات المرور اللي على الجهاز.', 'Remove or update the package that brings it in, then rotate the keys and passwords on this machine.')));
  if (r.plan.refresh.names.includes(vs[0].name) && r.plan.refresh.resolves.some((k) => keys.has(k))) rows.push(h('li', {}, L('تحديث المكتبات الداخلية (الخطوة الأولى في الخطة).', 'Refresh nested packages (first step of the plan).')));
  for (const i of [...r.plan.minor.items, ...r.plan.major.items]) {
    const n = i.resolves.filter((k) => keys.has(k)).length;
    if (n) rows.push(h('li.row', {}, h('a.pkg', { href: `${pkgHref(id, i.key)}/${i.to}` }, i.name), move(i.from, i.to), diffTag(i.kind)));
  }
  const stuck = r.plan.unfixable.items.filter((i) => keys.has(i.key));
  if (stuck.length) rows.push(h('li', {}, L('جزء منها ما له تحديث مباشر، شوف آخر خطوة في الخطة.', 'Some have no direct update; see the last step of the plan.')));
  return h('div.note.stack.tight', {}, h('strong', {}, L('كيف تحلها', 'How to fix')), h('ul.bul', {}, rows.length ? rows : h('li', {}, L('ما لقينا إصدار يحلها.', 'No release fixes this yet.'))));
}
export function vulnCard(v) {
  const why = explain(v), how = reach(v.cvss);
  return h('article.vuln.stack.tight', {},
    h('div.row', {}, sev(v.severity), v.cvss && h('span.small.soft', {}, `CVSS ${v.cvss.score}`), h('a.mono.small', { href: v.url }, v.cve || v.id), v.published && h('span.small.soft', {}, date(v.published))),
    h('h3.en', {}, inline(v.title || v.id)),
    (why || how) && h('p', {}, [pick(why), pick(how)].filter(Boolean).join(' ')),
    h('dl.facts.small', {}, h('dt', {}, L('النسخ المصابة', 'Affected')), h('dd.ver', {}, v.range || v.versions.join(', ')), h('dt', {}, L('أقرب نسخة سليمة', 'Fixed in')), h('dd', {}, v.patched?.length ? h('span.ver', {}, v.patched.join(', ')) : L('ما فيه حتى الآن', 'none yet')),
      h('dt', {}, L('كيف وصلت لمشروعك', 'How it got in')), h('dd.stack.tight', {}, v.chains.slice(0, 4).map(chain), v.chainCount > 4 && h('span.soft', {}, L(`و${v.chainCount - 4} غيرها`, `and ${v.chainCount - 4} more`)))),
    v.details && h('details.small', {}, h('summary', {}, L('الوصف الكامل', 'Full description')), markdown(v.details)));
}
export const chain = (c) => h('div.chain', {}, c.map((x, i) => [i > 0 && ' › ', i === c.length - 1 ? h('b', {}, x) : x]));

