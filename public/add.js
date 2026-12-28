/** "Add a project": browse your folders or paste a path. Stays open so several can be added in one go. */
import { L, api, errorText, h, icon } from './ui.js';

let last = '.'; // reopen where the user left off

/** @param changed called once on close when anything was added, with the ids */
export function openAdd(changed) {
  const ids = new Set();
  const message = h('div', { 'aria-live': 'polite' });
  const input = h('input.input.en.mono', { type: 'text', name: 'path', autocomplete: 'off', spellcheck: 'false', 'aria-label': L('مسار المشروع', 'Project path'), placeholder: L('الصق مسار المشروع، أو اختره من القائمة', 'Paste a project path, or pick it below') });
  const where = h('div.row.crumbs');
  const list = h('ul.folders');
  const box = h('dialog.add', { 'aria-labelledby': 'add-title' },
    h('div.inspector-head', {}, h('div', {}, h('h2', { id: 'add-title', class: 'plain' }, L('أضف مشروع', 'Add a project'))), h('button.btn.quiet.icon', { type: 'button', 'aria-label': L('إغلاق', 'Close'), onclick: () => box.close() }, icon('x'))),
    h('form.row.paste', { onsubmit: (e) => { e.preventDefault(); if (input.value.trim()) add(input.value, e.submitter); } }, input, h('button.btn', { type: 'submit' }, L('أضف', 'Add'))),
    message, where, list,
    h('div.row.between.foot', {}, h('p.small.soft', {}, L('للقراءة فقط، ما نعدّل ملفاتك.', 'Read-only: your files are never changed.')), h('button.btn.main', { type: 'button', onclick: () => box.close() }, L('تم', 'Done'))));

  async function add(path, btn) {
    if (btn) btn.disabled = true;
    message.replaceChildren(h('p.small.soft', {}, L('نبحث عن المشاريع…', 'Looking for projects…')));
    try {
      const { projects, fresh } = await api('/projects', { path });
      for (const p of projects) if (!p.error && fresh) ids.add(p.id);
      const names = projects.length === 1 ? projects[0].name : L(`${projects.length} مشاريع`, `${projects.length} projects`);
      message.replaceChildren(h('div.note.tone-ok', {}, fresh ? [L('انضاف: ', 'Added: '), h('bdi', {}, names)] : L('موجود عندك من قبل.', 'Already on your list.')));
      input.value = '';
      await go(last, true);
    } catch (e) { message.replaceChildren(errorText(e)); }
    if (btn) btn.disabled = false;
  }

  async function go(path, keep) {
    let f;
    try { f = await api(`/folders?path=${encodeURIComponent(path)}`); } catch (e) {
      if (path !== '.' && e.code === 'folder-not-found') return go('.', keep);
      message.replaceChildren(errorText(e));
      return undefined;
    }
    last = f.path;
    if (!keep) message.replaceChildren();
    where.replaceChildren(
      h('button.btn.icon', { type: 'button', disabled: f.parent === null, 'aria-label': L('المجلد اللي فوق', 'Parent folder'), title: L('المجلد اللي فوق', 'Parent folder'), onclick: () => go(f.parent) }, icon('up')),
      h('span.mono.at', { title: f.full }, f.short),
      h('button.btn', { type: 'button', onclick: (e) => add(f.path, e.currentTarget) }, f.project ? L('أضف هذا المجلد', 'Add this folder') : L('أضف كل المشاريع اللي هنا', 'Add every project in here')));
    list.replaceChildren(...f.folders.map((d) => h('li', {},
      h('button.open', { type: 'button', onclick: () => go(d.path) }, icon(d.project ? 'container' : 'folder'), h('span.mono', {}, d.name)),
      d.added ? h('span.sev.good', {}, icon('good'), L('مضاف', 'Added')) : d.project && h('button.btn', { type: 'button', 'aria-label': L(`أضف ${d.name}`, `Add ${d.name}`), onclick: (e) => add(d.path, e.currentTarget) }, icon('plus'), L('أضف', 'Add')))));
    if (!f.folders.length) list.append(h('li.soft.empty', {}, L('ما فيه مجلدات هنا.', 'No folders in here.')));
    list.scrollTop = 0;
    return undefined;
  }

  box.addEventListener('click', (e) => { if (e.target === box) box.close(); });
  box.addEventListener('close', () => { box.remove(); changed([...ids]); });
  document.body.append(box);
  box.showModal();
  go(last);
}
