import { BRANDS, LINE } from './icons.js';

export let lang = 'ar';
try { lang = localStorage.getItem('lang') === 'en' ? 'en' : 'ar'; } catch { /* storage blocked */ }
export function setLang(l) { lang = l; try { localStorage.setItem('lang', l); } catch { /* storage blocked */ } applyLang(); }
export function applyLang() { document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'; }
export const L = (ar, en) => (lang === 'ar' ? ar : en);
export const pick = (pair) => pair && pair[lang === 'ar' ? 0 : 1];

const NOUNS = {
  vuln: { ar: { one: 'ثغرة واحدة', two: 'ثغرتين', few: '# ثغرات', many: '# ثغرة' }, en: ['vulnerability', 'vulnerabilities'] },
  pkg: { ar: { one: 'مكتبة واحدة', two: 'مكتبتين', few: '# مكتبات', many: '# مكتبة' }, en: ['package', 'packages'] },
  file: { ar: { one: 'ملف واحد', two: 'ملفين', few: '# ملفات', many: '# ملف' }, en: ['file', 'files'] },
  release: { ar: { one: 'إصدار واحد', two: 'إصدارين', few: '# إصدارات', many: '# إصدار' }, en: ['release', 'releases'] },
  day: { ar: { one: 'يوم واحد', two: 'يومين', few: '# أيام', many: '# يوم' }, en: ['day', 'days'] },
};
export function count(n, noun) {
  const w = NOUNS[noun];
  if (lang === 'en') return `${n} ${w.en[n === 1 ? 0 : 1]}`;
  if (n === 0) return { vuln: 'بدون ثغرات', pkg: 'بدون مكتبات', file: 'ولا ملف', release: 'بدون إصدارات', day: 'أقل من يوم' }[noun];
  const r = n % 100;
  const f = n === 1 ? 'one' : n === 2 ? 'two' : r >= 3 && r <= 10 ? 'few' : 'many';
  return w.ar[f].replace('#', n);
}
export const date = (d, time) => (d ? new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-nu-latn-ca-gregory' : 'en', time ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' }).format(new Date(d)) : '');

/** Build DOM nodes. Text is always set as text, so nothing from the registry can inject markup. */
export function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'href' && !/^(#|\/|https?:\/\/)/.test(v)) continue;
    else el.setAttribute(k, v === true ? '' : v);
  }
  if (name === 'a' && /^https?:/.test(props?.href || '')) { el.target = '_blank'; el.rel = 'noopener noreferrer'; }
  el.append(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== ''));
  return el;
}

const NS = 'http://www.w3.org/2000/svg';
const NAMES = { critical: 'octagon', high: 'alert', moderate: 'circleAlert', low: 'minus', good: 'ok' };
export function svg(tag, attrs, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  el.append(...kids);
  return el;
}
export function icon(name) {
  return svg('svg', { viewBox: '0 0 24 24', class: 'ico', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    ...LINE[NAMES[name] || name].map(([tag, attrs]) => svg(tag, attrs)));
}
const brandOf = new Map(Object.values(BRANDS).flatMap((b) => b.names.map((n) => [n, b])));
/** The project's own logo when it is well known, a plain box otherwise. */
export function pkgIcon(name) {
  const b = brandOf.get(name) || brandOf.get(name.replace(/\/.*$/, '/*'));
  return b ? svg('svg', { viewBox: '0 0 24 24', fill: b.color || 'currentColor', 'aria-hidden': 'true' }, svg('path', { d: b.path })) : icon('box');
}

const say = (t) => { document.getElementById('live').textContent = t; };
export function command(text) {
  const btn = h('button.btn', { type: 'button', onclick: async () => {
    let ok = true;
    try { await navigator.clipboard.writeText(text); } catch { ok = false; }
    if (!ok) { const r = document.createRange(); r.selectNodeContents(pre); getSelection().removeAllRanges(); getSelection().addRange(r); }
    btn.textContent = ok ? L('تم النسخ', 'Copied') : L('محدد، انسخه', 'Selected');
    say(btn.textContent);
    setTimeout(() => { btn.textContent = L('نسخ', 'Copy'); }, 1600);
  } }, L('نسخ', 'Copy'));
  const pre = h('pre', {}, text);
  return h('div.cmd', {}, pre, btn);
}

/** Small, safe Markdown subset for release notes and advisories. */
export function markdown(text) {
  const root = h('div.md', { dir: 'ltr' });
  const clean = String(text || '').replace(/<!--[\s\S]*?-->/g, '').replace(/<\/?(details|summary|p|div|br|img|a|b|i|h\d|table|tr|td|th|tbody|thead|ul|li|ol|sup|sub|strong|em|kbd|span|hr|picture|source|blockquote)\b[^>]*>/gi, '');
  let list = null, fence = null, para = [];
  const flush = () => { if (para.length) root.append(h('p', {}, inline(para.join(' ')))); para = []; };
  for (const line of clean.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      if (fence) { root.append(h('pre', {}, fence.join('\n'))); fence = null; } else { flush(); list = null; fence = []; }
      continue;
    }
    if (fence) { fence.push(line); continue; }
    const head = /^#{1,6}\s+(.*)/.exec(line);
    const item = /^\s*(?:[*+-]|\d+[.)])\s+(.*)/.exec(line);
    if (head) { flush(); list = null; root.append(h('h3', {}, inline(head[1]))); }
    else if (item) { flush(); if (!list) root.append((list = h('ul'))); list.append(h('li', {}, inline(item[1]))); }
    else if (!line.trim()) { flush(); list = null; }
    else if (list) list.lastChild.append(' ', ...inline(line.trim()));
    else para.push(line.trim());
  }
  if (fence) root.append(h('pre', {}, fence.join('\n')));
  flush();
  return root;
}
export function inline(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(/`([^`]+)`|\*\*([^*]+)\*\*|\[((?:[^[\]]|\[[^\]]*\])*)\]\((https?:\/\/[^\s)]+)[^)]*\)|(https?:\/\/[^\s<>)]+)/g)) {
    out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1]) out.push(h('code', {}, m[1]));
    else if (m[2]) out.push(h('strong', {}, m[2]));
    else if (m[4]) out.push(h('a', { href: m[4] }, m[3].replace(/[`*]/g, '') || m[4]));
    else out.push(h('a', { href: m[5] }, m[5].replace(/^https:\/\/github\.com\/[^/]+\/[^/]+\/(pull|issues|commit)\/(\w{1,8}).*/, '#$2')));
  }
  out.push(text.slice(last));
  return out;
}

export async function api(path, body) {
  const res = await fetch(`/api${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}).catch((e) => { throw Object.assign(e, { code: 'server-off' }); });
  const data = await res.json().catch(() => ({ error: 'internal' }));
  if (!res.ok) throw Object.assign(new Error(data.error), { code: data.error, detail: data.detail });
  return data;
}
export function errorText(e) {
  const known = {
    'project-not-found': L('المشروع ما عاد في القائمة.', 'This project is no longer on the list.'),
    'project-missing': L('مجلد المشروع انحذف أو انتقل لمكان ثاني.', 'The project folder was moved or deleted.'),
    'no-projects-here': L('ما لقينا ملف package.json في هذا المجلد ولا اللي تحته.', 'There is no package.json in this folder or below it.'),
    'folder-not-found': L('ما لقينا هذا المجلد. تأكد من المسار.', 'This folder was not found. Check the path.'),
    'folder-no-access': L('ما عندنا صلاحية نقرأ هذا المجلد.', 'We are not allowed to read this folder.'),
    'too-many-folders': L('المجلد كبير مرة. ادخل على مجلد أقرب لمشاريعك وأضفه.', 'This folder is too large. Open one closer to your projects and add that.'),
    'outside-root': L('هذا المسار برا المجلد اللي تقدر الأداة تشوفه. لو مشاريعك في قرص ثاني، حط مساره في PROJECTS_DIR داخل ملف \u2066.env\u2069 وأعد التشغيل. المجلد الحالي:', 'This path is outside the folder this tool can see. If your projects are on another drive, set PROJECTS_DIR in .env and restart. Current folder:'),
    'bad-package-json': L('ملف package.json فيه خطأ وما انقرأ.', 'package.json could not be read.'),
    'project-changed': L('مشروعك تغيّر بعد آخر فحص. أعد الفحص أول.', 'The project changed since the last scan. Scan it again first.'),
    'read-only': L('المجلد مربوط للقراءة فقط، فما نقدر نكتب فيه. احذف ⁦PROJECTS_MODE=ro⁩ من ملف ⁦.env⁩ وأعد التشغيل، أو شغّل الأوامر بنفسك.', 'The folder is mounted read-only, so nothing can be written. Remove PROJECTS_MODE=ro from .env and restart, or run the commands yourself.'),
    'no-write-access': L('الحاوية ما عندها صلاحية تكتب في هذا المجلد. شغّل الأوامر المكتوبة بنفسك.', 'The container is not allowed to write in this folder. Run the commands shown yourself.'),
    'not-a-plain-file': L('هذا الملف رابط لمكان ثاني، فما عدّلنا فيه. شغّل الأوامر المكتوبة بنفسك.', 'This file is a link to somewhere else, so it was left alone. Run the commands shown yourself.'),
    'version-kept-elsewhere': L('نسخة هذي المكتبات مكتوبة برا package.json (مثل pnpm-workspace.yaml)، فعدّلها هناك:', 'The version of these packages is kept outside package.json (for example in pnpm-workspace.yaml). Change it there:'),
    'use-the-commands': L('هذي الخطوة ما تتغير فيها ملفات نقدر نكتبها. شغّل الأمر المكتوب بنفسك.', 'This step changes no file we can write. Run the command shown yourself.'),
    'opencode-off': L('ما قدرنا نوصل لـ opencode. تأكد إن opencode serve شغال في الترمنال.', 'opencode could not be reached. Check that opencode serve is running in the terminal.'),
    'opencode-password': L('كلمة مرور opencode مو صحيحة.', 'The opencode password is not right.'),
    'opencode-version': L('اللي رد على هذا المنفذ مو نسخة opencode نعرفها. حدّث opencode، أو تأكد من رقم المنفذ:', 'What answers on this port is not a version of opencode we know. Update opencode, or check the port number:'),
    'opencode-error': L('opencode رجّع خطأ:', 'opencode returned an error:'),
    'model-error': L('الموديل ما رد. تأكد من اشتراكه أو اختر موديل ثاني:', 'The model did not answer. Check your account with it, or choose another:'),
    'other-tab': L('فيه إصلاح شغال على هذا المشروع في تبويب ثاني. كمّل هناك، أو اقفل التبويب الثاني وجرّب.', 'A run on this project is open in another tab. Go on there, or close that tab and try again.'),
    'too-long': L('الموديل أخذ وقت طويل فوقفناه.', 'The model took too long and was stopped.'),
    'install-failed': L('مشروعك ما يتثبّت من الأساس، قبل أي تحديث. صلّح هذا أول:', 'Your project does not install as it is, before any update. Solve this first:'),
    'malware-first': L('عندك حزمة خبيثة. شغّل الإصلاح الأمني أول، ثم ارجع للتحديثات:', 'There is a malicious package. Run the security repair first, then come back to updates:'),
    'malware-left': L('فيه حزمة خبيثة ما قدرنا نحذفها، فوقفنا قبل ما نشغّل أي شيء من مشروعك:', 'A malicious package could not be removed, so we stopped before running anything from your project:'),
    'no-vulnerability-data': L('ما قدرنا نوصل لقاعدة الثغرات، فما نقدر نتأكد من النتيجة. جرّب بعد شوي.', 'The vulnerability database could not be reached, so results cannot be checked. Try again in a while.'),
    'no-host-path': L('ما نعرف مسار المشروع على جهازك.', 'The project’s path on your computer is not known.'),
    'too-large-to-save': L('المجلد كبير مرة وما قدرنا ناخذ نسخة منه، فما بدينا.', 'The folder is too large to copy first, so nothing was started.'),
    'nothing-to-undo': L('ما فيه تحديث نرجّعه.', 'There is no update to undo.'),
    ENOTFOUND: L('ما فيه اتصال بالإنترنت.', 'No internet connection.'),
  };
  const msg = known[e.code] || (e.code === 'server-off' ? L('السيرفر المحلي ما يرد. تأكد إن الحاوية شغالة.', 'The local server is not responding. Check that the container is running.') : L('صار خطأ وما اكتملت العملية.', 'Something failed and the operation did not finish.'));
  return h('div.note.tone-bad.stack.tight', { role: 'alert' }, h('p', {}, msg), (e.detail || (!known[e.code] && e.code !== 'server-off' && e.message)) && h('p.en.small.mono', {}, e.detail || e.message));
}
