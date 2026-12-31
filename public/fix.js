/** The "fix it for me" screen: connect opencode, watch the repair, and see what it did. */
import { L, api, command, count, date, errorText, h, icon } from './ui.js';
import { move, sev, viewHref, vulnCard } from './parts.js';
import * as oc from './opencode.js';
import { installCommand, live, repair, reply, stop, undoAll, wished } from './doctor.js';

const total = (t) => (t ? t.total : 0);
const spin = () => h('i.lamp');
/** Installing or building can be quiet for minutes; a running clock shows that it has not frozen. */
function clock() {
  const el = h('span.small.soft.num', { 'aria-hidden': 'true' });
  const tick = () => { const s = Math.floor((Date.now() - (live.since || Date.now())) / 1000); el.textContent = s < 5 ? '' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  tick();
  const timer = setInterval(() => { if (el.isConnected) tick(); else clearInterval(timer); }, 1000);
  return el;
}

/* ---------- connecting ---------- */
function connectCard(r, start, wish) {
  const box = h('div.stack');
  const alive = () => box.isConnected;
  let state = null;
  const draw = (next, ...kids) => { if (state !== next) { state = next; box.replaceChildren(...kids.flat().filter(Boolean)); } };

  const off = () => [
    h('h2', {}, L('اربط opencode', 'Connect opencode')),
    h('p', {}, L('افتح الترمنال على جهازك (برا Docker) وشغّل هذا، وخله مفتوح. الصفحة تتصل فيه لحالها.', 'Open a terminal on your computer (outside Docker), run this, and leave it open. This page connects by itself.')),
    command(oc.startCommand()),
    h('p.row.soft.tone-wait.is-busy', { role: 'status' }, spin(), L('ننتظر opencode…', 'Waiting for opencode…')),
    h('details.small', {}, h('summary', {}, L('ما عندك opencode، أو ما اتصل؟', 'No opencode yet, or it does not connect?')), h('div.stack.tight', {},
      h('p', {}, L('ثبّته، واربطه بالموديل اللي تبيه:', 'Install it, and sign in to the model you want:')), command('npm install -g @opencode/cli'), command('opencode auth login'),
      h('p', {}, L('لو طلع لك في الترمنال رقم غير 4096، اكتبه هنا:', 'If the terminal shows a port other than 4096, enter it here:')),
      h('div', {}, h('input.input', { type: 'number', min: 1, max: 65535, value: oc.settings.port, 'aria-label': L('المنفذ', 'Port'), onchange: (e) => { oc.settings.port = e.target.value === '4096' ? '' : e.target.value; } })))),
  ];
  const locked = () => {
    const input = h('input.input', { type: 'password', autocomplete: 'off', required: true, 'aria-label': L('كلمة مرور opencode', 'opencode password') });
    return [h('h2', {}, L('لقينا opencode، وباقي كلمة المرور', 'opencode is running; it needs its password')), h('p', {}, L('أوقفه في الترمنال (Ctrl+C) وشغّله بهذا الأمر، ونتصل لحالنا كل مرة:', 'Stop it in the terminal (Ctrl+C) and start it with this command. From then on this page connects by itself:')), command(oc.startCommand()),
      h('p', {}, L('أو خله شغال، والصق هنا الكلمة اللي طلعت لك جنب server password:', 'Or leave it running and paste what the terminal shows after “server password”:')),
      h('form.row', { onsubmit: (e) => { e.preventDefault(); oc.settings.password = input.value.trim().replace(/^server password\s+/, ''); state = null; look(); } }, input, h('button.btn.main', { type: 'submit' }, L('اتصل', 'Connect')))];
  };
  const ready = async (version) => {
    if (!r.host) return [errorText({ code: 'no-host-path' })];
    if (!await oc.sees(r.host)) return [h('h2', {}, L('opencode ما يشوف مجلد المشروع', 'opencode cannot see the project folder')), h('p', {}, L('لازم يشتغل على نفس الجهاز اللي عليه المشروع. المسار اللي ندور عليه:', 'It has to run on the computer that holds the project. The path we look for:')), h('p.mono.en', {}, r.host)];
    const m = await oc.models(r.host);
    if (!m.groups.length) return [h('h2', {}, L('opencode متصل، بس ما فيه موديل', 'opencode is connected, but has no model')), h('p', {}, L('اربطه بموديل، ثم أعد تشغيل opencode serve:', 'Sign in to one, then restart opencode serve:')), command('opencode auth login')];
    const known = m.groups.some((g) => g.models.some((x) => x.id === oc.settings.model));
    if (!known) oc.settings.model = '';
    const pick = h('select.input', { 'aria-label': L('الموديل', 'Model'), onchange: (e) => { oc.settings.model = e.target.value; } },
      h('option', { value: '' }, m.current ? L(`الافتراضي عندك: ${m.current}`, `Your default: ${m.current}`) : L('الافتراضي في opencode', 'opencode’s default')),
      m.groups.map((g) => h('optgroup', { label: g.name }, g.models.map((x) => h('option', { value: x.id, selected: x.id === oc.settings.model }, x.name)))));
    return [
      h('div.row.between', {}, h('h2', {}, wish ? L('جاهز يرفع مكتباتك', 'Ready to upgrade your packages') : L('جاهز يصلح مشروعك', 'Ready to repair your project')), h('span.pill.tone-ok', {}, h('i.lamp'), `opencode ${version}`)),
      h('ul.bul.stack.tight', {}, [
        wish ? L('يرفع اللي اخترته بس، والمكتبات المربوطة فيه.', 'Moves only what you chose, and the packages linked to it.') : L('يحدّث المكتبات المصابة، ويحذف الخبيثة، ويستبدل اللي ما لها حل.', 'Updates vulnerable packages, removes malicious ones, and replaces those with no fix.'),
        L('يعدّل كودك إذا التحديث يحتاج، ويثبّت المكتبات ويبني المشروع على جهازك بعد كل خطوة.', 'Changes your code where an update needs it, and installs and builds the project on your computer after every step.'),
        L('الخطوة اللي تخرّب مشروعك وما تنصلح، ترجع مثل ما كانت ونكمل اللي بعدها.', 'A step that breaks the project and cannot be repaired is taken back, and the next one goes on.'),
        L('ناخذ نسخة من ملفاتك قبل، وترجّعها كلها بضغطة.', 'Your files are copied first, and one click brings them all back.')].map((t) => h('li', {}, t))),
      wish && wishList(wish),
      h('label.stack.tight', {}, h('span', {}, L('الموديل', 'Model')), pick),
      h('p.small.soft', {}, L('أجزاء من كودك تروح للموديل اللي تختاره. لو تبيها ما تطلع من جهازك، اختر موديل محلي. وممنوع عليه يقرأ ملفات \u2066.env\u2069', 'Parts of your code are sent to the model you choose. To keep them on this computer, choose a local one. It does not read .env files.')),
      h('div.row', {}, h('button.btn.main', { type: 'button', onclick: (e) => { e.currentTarget.disabled = true; start(oc.settings.model); } }, icon('wrench'), wish ? L('ابدأ الرفع', 'Start the upgrade') : L('ابدأ الإصلاح', 'Start the repair')), wish && h('a.btn', { href: viewHref('updates') }, L('إلغاء', 'Cancel'))),
    ];
  };
  const look = async () => {
    try {
      const { version } = await oc.health();
      if (state !== 'ready') { const kids = await ready(version || ''); state = null; draw('ready', kids); }
    } catch (e) {
      if (e.code === 'opencode-password') draw('locked', locked());
      else if (e.code === 'opencode-off') draw('off', off());
      else { state = null; draw('error', [errorText(e)]); }
    }
  };
  (async () => { await look(); while (alive() || state === null) { await new Promise((ok) => setTimeout(ok, 2000)); if (!alive()) break; await look(); } })();
  return h('section.card.stack', {}, box);
}

const wishList = (wish) => {
  const all = Object.entries(wish), core = wish['@angular/core'];
  // Everything else in the family follows the core, one major at a time.
  const list = core?.kind === 'major' ? [['Angular', { from: core.from.split('.')[0], to: core.to.split('.')[0] }], ...all.filter(([n]) => !/^@angular(-devkit)?\//.test(n))] : all;
  return h('div.moves', {}, list.slice(0, 12).map(([name, w]) => h('div.move', {}, h('span.grow', {}, h('span.pkg', {}, name)), move(w.from, w.to))), list.length > 12 && h('p.small.soft', {}, L(`و${list.length - 12} غيرها`, `and ${list.length - 12} more`)));
};

/* ---------- what happened ---------- */
const STATUS = {
  doing: () => ['wait', L('شغالين عليها', 'Working on it')], fixed: () => ['ok', L('تمت', 'Done')], undone: () => ['bad', L('ما نجحت، ورجّعناها', 'Did not work, taken back')],
  split: () => ['off', L('ما نفعت مع بعض، فجربناها وحدة وحدة', 'Did not work together, so tried one by one')],
  worse: () => ['off', L('تجيب ثغرات جديدة، فرجّعناها', 'Brings new vulnerabilities, taken back')],
  useless: () => ['off', L('ما لها فايدة، ورجّعناها', 'Made no difference, taken back')], attention: () => ['bad', L('انحذفت، ويحتاج تدخلك', 'Removed, needs you')], stopped: () => ['off', L('توقفت، ورجّعناها', 'Stopped, taken back')],
};
const titleOf = (s) => ({
  remove: L(`حذف حزمة خبيثة: ${s.title}`, `Remove malicious package: ${s.title}`), minor: s.title ? L(`تحديث متوافق: ${s.title}`, `Compatible update: ${s.title}`) : L('التحديثات المتوافقة', 'Compatible updates'),
  major: L(`تحديث كبير: ${s.title}`, `Major update: ${s.title}`), angular: L('ترقية Angular', 'Angular upgrade'),
  override: L(`إجبار نسخ آمنة: ${(s.names || []).join('، ')}`, `Force safe versions: ${(s.names || []).join(', ')}`), replace: L(`استبدال ${s.title}`, `Replace ${s.title}`),
}[s.kind]);
const checkName = (n) => ({ types: L('الأنواع', 'types'), build: L('البناء', 'build'), test: L('الاختبارات', 'tests') })[n] || n;

function stageRow(s) {
  const [tone, label] = STATUS[s.status]();
  const gone = s.after && s.before ? total(s.before) - total(s.after) : 0;
  return h(`li.card.step.stack.tight.tone-${tone}${s.status === 'doing' ? '.is-busy' : ''}`, {},
    h('div.row.between', {}, h('h3.row', {}, h('i.lamp'), h('span', {}, titleOf(s)), s.from && s.to && move(s.from, s.to)), h('span.small.soft', {}, label)),
    s.status === 'fixed' && h('div.row.small', {}, gone > 0 && h('span.sev.good', {}, icon('good'), L(`حل ${count(gone, 'vuln')}`, `Fixed ${count(gone, 'vuln')}`)), (s.checks || []).map((c) => h('span.chip', {}, `${checkName(c.name)} ✓`)), !s.checks?.length && h('span.soft', {}, L('ما فيه بناء ولا اختبارات تأكد النتيجة، جرّبها بنفسك', 'No build or tests to confirm it; try it yourself'))),
    s.note && h('p.note.saying', { dir: 'auto' }, s.note),
    s.items?.length > 0 && h('details.small', {}, h('summary', {}, count(s.items.length, 'pkg')), h('div.moves', {}, s.items.map((i) => h('div.move', {}, h('span.grow', {}, h('span.pkg', {}, i.name)), s.kind !== 'angular' && move(i.from, i.to))))),
    s.error && s.status !== 'fixed' && h('details.small', {}, h('summary', {}, L('وش الخطأ اللي طلع', 'What went wrong')), h('pre.wrap.small', {}, s.error)));
}

function changesCard(id) {
  const body = h('div.stack.tight', {}, h('p.soft', {}, L('نقارن الملفات…', 'Comparing the files…')));
  api(`/projects/${id}/fix/diff`).then(({ files }) => {
    const code = files.filter((f) => !f.lock);
    body.replaceChildren(...(files.length ? [h('div.list', {}, code.map((f) => h('details.fold', {}, h('summary', {}, h('span.pkg', {}, f.file), f.kind !== 'changed' && h('span.chip', {}, f.kind === 'added' ? L('جديد', 'new') : L('انحذف', 'removed')), f.hunks && h('span.ver', {}, h('span.plus', {}, `+${f.plus}`), ' ', h('span.minus', {}, `-${f.minus}`))),
      h('div.in', {}, f.hunks ? f.hunks.map((k) => h('pre.diff', {}, h('span.at', {}, `@@ ${k.at}\n`), k.lines.map(([t, x]) => h(`span.${t === '+' ? 'plus' : t === '-' ? 'minus' : 'same'}`, {}, `${t} ${x}\n`)))) : h('p.soft', {}, L('كبير أو مو نص، فما نعرضه هنا.', 'Too large, or not text, to show here.')))))),
    files.length > code.length && h('p.small.soft', {}, L('وتحدّث ملف القفل: ', 'The lockfile was updated as well: '), h('span.mono', {}, files.filter((f) => f.lock).map((f) => f.file).join(', ')))].filter(Boolean) : [h('p.soft', {}, L('ما فيه ملف تغيّر.', 'No file has changed.'))]));
  }, (e) => body.replaceChildren(errorText(e)));
  return h('section.card.stack', {}, h('h2', {}, L('وش تغيّر في ملفاتك', 'What changed in your files')), body);
}

function resultCard(r, id, run, again) {
  const left = r.vulns.length, bad = run.status === 'failed';
  const out = h('div.out', { 'aria-live': 'polite' });
  const undo = async (force, e) => {
    e.currentTarget.disabled = true;
    out.replaceChildren(h('p.soft', {}, L('نرجّع ملفاتك ونثبّت المكتبات القديمة…', 'Bringing your files back and installing the old packages…')));
    try {
      const installed = await undoAll(id, r, run, force);
      document.dispatchEvent(new CustomEvent('repair-ended', { detail: id }));
      if (!installed) sessionStorage.setItem(`install-${id}`, '1');
    } catch (x) {
      out.replaceChildren(x.code !== 'edited-since' ? errorText(x) : h('div.note.stack.tight.tone-wait', {}, h('p', {}, L('هذي الملفات تعدّلت بعد ما خلصنا، ولو رجّعنا كل شيء يروح تعديلها:', 'These files were edited after the repair ended, and going back drops those edits:')), h('p.mono.en', {}, x.detail),
        h('div', {}, h('button.btn', { type: 'button', onclick: (y) => undo(true, y) }, L('رجّعها على أي حال', 'Bring them back anyway')))));
    }
  };
  // Going back would bring the malicious package back, and installing it could run it.
  const evil = run.stages.some((s) => s.kind === 'remove');
  const broken = run.checks.filter((c) => c.base === false);
  const up = run.stages.filter((s) => s.status === 'fixed').length, down = run.missed?.length || 0;
  const head = {
    done: run.wish ? (down ? (up ? L('خلصنا، وفيه اللي ما ارتفع', 'Finished, but not everything moved') : L('ما قدرنا نرفعها', 'It could not be upgraded')) : up ? L('خلصنا، وارتفعت مكتباتك', 'Finished, your packages are up to date') : L('ما فيه شيء يحتاج رفع', 'There was nothing to move')) : left ? L(`خلصنا، وباقي ${count(left, 'vuln')}`, `Finished, ${count(left, 'vuln')} left`) : L('خلصنا، وما بقى ولا ثغرة معروفة', 'Finished, no known vulnerability left'),
    stopped: L('وقّفناه، واللي خلص باقي', 'Stopped; finished steps are kept'), failed: L('وقف قبل ما يكمل', 'It stopped before the end'), undone: L('رجّعنا مشروعك مثل ما كان', 'Your project is back to how it was'),
  }[run.status];
  return h(`section.card.stack.applied.tone-${run.status === 'done' ? ((run.wish ? down : left) ? 'wait' : 'ok') : bad ? 'bad' : 'off'}`, {},
    h('div.stack.tight', {}, h('h2', {}, head), run.before && run.after && run.status !== 'undone' && (!run.wish || total(run.before) !== total(run.after)) && h('p', {}, L(`كانت ${count(total(run.before), 'vuln')}، وصارت ${count(total(run.after), 'vuln')}.`, `It was ${count(total(run.before), 'vuln')}, now ${count(total(run.after), 'vuln')}.`)), h('p.small.soft', {}, date(run.at, true))),
    run.status === 'done' && down > 0 && h('p', {}, L('ما ارتفعت: ', 'Did not move: '), h('span.mono', {}, run.missed.slice(0, 10).join(', '))),
    bad && errorText(run.error),
    run.status !== 'undone' && broken.length > 0 && h('div.note.stack.tight.tone-wait', {}, h('p', {}, L('هذا كان خربان قبل نبدأ، فما قدرنا نعتمد عليه: ', 'This was already failing before we started, so it could not be relied on: '), h('code', {}, broken.map((c) => c.command).join(', '))), h('details.small', {}, h('summary', {}, L('الخطأ', 'The error')), h('pre.wrap.small', {}, broken[0].output || ''))),
    run.status !== 'undone' && !run.checks.length && h('p.note.tone-wait', {}, L('مشروعك ما فيه أمر بناء ولا اختبارات، فما قدرنا نتأكد إنه يشتغل. جرّبه بنفسك.', 'Your project has no build or test script, so we could not confirm that it works. Try it yourself.')),
    run.status !== 'undone' && run.npmFlag && h('div.note.stack.tight.tone-wait', {}, h('p', {}, L('فيه مكتبة عندك ما تدعم نسخ المكتبات الثانية، فـ npm يرفض التثبيت العادي. إذا ثبّت بنفسك استخدم:', 'One of your packages does not support the versions of the others, so npm refuses a plain install. When you install yourself, use:')), command(installCommand(run))),
    run.skipped.length > 0 && h('p.small.soft', {}, L('ما دخلت في النسخة لأنها كبيرة أو مقفلة: ', 'Not part of the copy because they are large or unreadable: '), h('span.mono', {}, run.skipped.join(', '))),
    h('div.row', {}, h('button.btn.main', { type: 'button', onclick: again }, icon('wrench'), run.status === 'undone' ? L('ابدأ من جديد', 'Start again') : L('شغّله مرة ثانية', 'Run it again')),
      run.status !== 'undone' && !evil && h('button.btn', { type: 'button', onclick: (e) => undo(false, e) }, icon('refresh'), L('رجّع كل شيء مثل ما كان', 'Undo everything'))),
    evil && h('p.note.tone-bad', {}, L('كانت عندك حزمة خبيثة. غيّر المفاتيح وكلمات المرور اللي على الجهاز. وما نقدر نرجّع كل شيء مثل ما كان، لأنها بترجع معه.', 'You had a malicious package. Rotate the keys and passwords on this machine. Everything cannot be undone, because that would bring it back.')), out);
}

/* ---------- the screen ---------- */
export function fixTab(r, id) {
  const root = h('div.stack');
  const start = async (fresh, model, wish) => {
    Object.assign(wished, { id: null, wish: null });
    const ran = await repair(id, r, { fresh, model, wish }).catch((e) => { live.failed = { id, error: e }; return true; });
    if (!ran) live.failed = { id, error: { code: 'other-tab' } };
    if (live.failed?.id !== id || !root.isConnected) return;
    // It did not begin: say why, with the same choice ready to try again.
    if (wish) Object.assign(wished, { id, wish });
    draw();
  };
  const running = () => {
    const { run } = live;
    const log = h('pre.log', { 'aria-hidden': 'true' }, live.events.slice(-7).join('\n'));
    return [h('section.card.stack.tone-wait.is-busy', {},
      h('div.row.between', {}, h('h2.row', {}, h('i.lamp'), run?.wish ? L('نرفع مكتباتك', 'Upgrading your packages') : L('نصلح مشروعك', 'Repairing your project')), h('button.btn', { type: 'button', disabled: live.stopping, onclick: stop }, L('وقّف', 'Stop'))),
      h('p.row', {}, h('span', { role: 'status' }, live.now), clock()), live.events.length > 0 && log,
      h('p.small.soft', {}, L('خل هذي الصفحة وopencode مفتوحين. لو تقفلت، نكمل من نفس الخطوة. ولا تعدّل في ملفات المشروع لين نخلص.', 'Keep this page and opencode open. If the page closes, it carries on from the same step. Do not edit the project until it is finished.'))),
    live.asks.map((a) => h('section.card.stack.applied.tone-wait', { role: 'alert' }, h('h2', {}, L('opencode يستأذنك', 'opencode asks for permission')), h('pre.wrap.mono', {}, a.text),
      h('div.row', {}, h('button.btn.main', { type: 'button', onclick: () => reply(a, 'once') }, L('اسمح مرة', 'Allow once')), h('button.btn', { type: 'button', onclick: () => reply(a, 'always') }, L('اسمح دايم', 'Always allow')), h('button.btn', { type: 'button', onclick: () => reply(a, 'reject') }, L('لا', 'No'))))),
    run?.before && !run.wish && h('p.soft', {}, L(`بدينا بـ ${count(total(run.before), 'vuln')}`, `Started with ${count(total(run.before), 'vuln')}`), run.stages.findLast((s) => s.after)?.after && L(`، والحين ${count(total(run.stages.findLast((s) => s.after).after), 'vuln')}.`, `, now ${count(total(run.stages.findLast((s) => s.after).after), 'vuln')}.`)),
    run && h('ol.stack', {}, [...run.stages].reverse().map(stageRow))];
  };
  const idle = async () => {
    const { run } = await api(`/projects/${id}/fix`);
    if (live.id === id) return draw();
    if (run?.status === 'running') {
      const failed = live.failed?.id === id && errorText(live.failed.error);
      root.replaceChildren(failed || '', h('section.card.stack.applied.tone-wait', {}, h('h2', {}, L('الإصلاح ما كمل', 'The repair is not finished')), h('p', {}, L('الصفحة تقفلت وهو شغال. نكمل من نفس الخطوة؟', 'The page was closed while it was running. Carry on from the same step?')),
        h('div', {}, h('button.btn.main', { type: 'button', onclick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try { await oc.health(); await start(false); } catch (x) { btn.disabled = false; root.append(errorText(x)); }
        } }, icon('wrench'), L('كمّل', 'Carry on')))), h('ol.stack', {}, [...run.stages].reverse().map(stageRow)));
      return;
    }
    const failed = live.failed?.id === id && h('section.card.stack.applied.tone-bad', { role: 'alert' }, h('h2', {}, L('ما قدرنا نبدأ', 'It could not start')), errorText(live.failed.error));
    const connect = (wish) => root.replaceChildren(...[failed, connectCard(r, (m) => start(true, m, wish), wish)].filter(Boolean));
    if (wished.id === id && wished.wish) connect(wished.wish);
    else if (run) {
      const waits = run.status === 'undone' && sessionStorage.getItem(`install-${id}`);
      root.replaceChildren(...[failed, resultCard(r, id, run, () => connect(run.wish)), waits && h('div.note.stack.tight.tone-wait', {}, h('p', {}, L('الملفات رجعت. شغّل هذا عشان ترجع المكتبات القديمة بعد:', 'The files are back. Run this to get the old packages back too:')), command(installCommand(run))),
        run.status !== 'undone' && run.stages.length > 0 && h('ol.stack', {}, run.stages.map(stageRow)), run.status !== 'undone' && changesCard(id),
        run.status === 'done' && !run.wish && r.vulns.length > 0 && h('section.card.stack', {}, h('h2', {}, L('اللي بقى', 'What is left')), r.vulns.slice(0, 20).map((v) => h('details.small', {}, h('summary', {}, h('span.pkg', {}, v.name), ' ', sev(v.severity)), vulnCard(v))))].filter(Boolean));
    } else if (!r.vulns.length) root.replaceChildren(h('div.note.tone-ok', {}, L('ما فيه ثغرات معروفة نصلحها. ', 'There is no known vulnerability to repair. '), h('a', { href: viewHref('updates') }, L('شوف التحديثات العادية', 'See the ordinary updates'))));
    else connect();
  };
  const draw = () => {
    if (live.id === id) root.replaceChildren(...running().flat().filter(Boolean));
    else idle().catch((e) => root.replaceChildren(errorText(e)));
  };
  const onChange = (e) => { if (!root.isConnected && started) { document.removeEventListener('repair', onChange); return; } if (e.detail === id && live.id === id) draw(); };
  let started = false;
  document.addEventListener('repair', onChange);
  queueMicrotask(() => { started = true; });
  draw();
  return root;
}
