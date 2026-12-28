/** The map: your project, the packages it asks for, and the vulnerable packages behind them. */
import { L, count, h, icon, lang, pkgIcon, svg } from './ui.js';
import { SEV, diffTag, nav, pkgHref, toneOf, vulnsOf, worst } from './parts.js';

const W = 270, GAP_X = 120, GAP_Y = 22, DIRECT_H = 110, NESTED_H = 60;
const cam = { id: null, x: 0, y: 0, z: 1, all: false };

export function card({ href, name, sub, tone, label, body, ico, cls = '' }) {
  return h(`a.node.tone-${tone}${cls}`, { href, draggable: 'false' }, h('span.node-spine'),
    h('span.node-head', {}, h('span.node-icon', {}, ico), h('span.node-title', {}, h('strong', { title: name }, name), h('span', {}, sub)), h('span.lamp-label', {}, h('i.lamp'), label)),
    body && h('span.node-body', {}, body));
}

export function mapView(r) {
  if (cam.id !== r.id) Object.assign(cam, { id: r.id, all: false, fitted: false });
  if (cam.lang !== lang) Object.assign(cam, { lang, fitted: false }); // the drawing is mirrored
  const stage = h('div.canvas', { 'aria-label': L('خريطة المكتبات', 'Package map') });
  const pressed = () => stage.querySelectorAll('.segmented button').forEach((b, i) => b.setAttribute('aria-pressed', Boolean(i) === cam.all));
  const busy = r.packages.filter((p) => p.risk);
  const toggle = (all) => () => { cam.all = all; cam.fitted = false; draw(); pressed(); };
  const tools = busy.length > 0 && busy.length < r.packages.length && h('div.canvas-tools.segmented', {}, h('button', { type: 'button', onclick: toggle(false) }, `${L('فيها ثغرات', 'Vulnerable')} (${busy.length})`), h('button', { type: 'button', onclick: toggle(true) }, `${L('كل المكتبات', 'All packages')} (${r.packages.length})`));
  const zoom = (f) => () => zoomAt(f, stage.clientWidth / 2, stage.clientHeight / 2);
  const controls = h('div.controls', {}, [['plus', L('تكبير', 'Zoom in'), zoom(1.25)], ['zoomOut', L('تصغير', 'Zoom out'), zoom(0.8)], ['fit', L('عرض الكل', 'Fit everything'), () => fit()]].map(([i, t, fn]) => h('button', { type: 'button', title: t, 'aria-label': t, onclick: fn }, icon(i))));
  let drag = null;
  const world = h('div.world');
  let size = { w: 1, h: 1 };
  const place = () => { world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})`; };
  function zoomAt(f, x, y) {
    const z = Math.min(1.6, Math.max(0.2, cam.z * f));
    cam.x = x - (x - cam.x) * (z / cam.z); cam.y = y - (y - cam.y) * (z / cam.z); cam.z = z;
    place();
  }
  /** Fit the drawing, but never shrink cards until they cannot be read; then start from the project. */
  function fit(least = 0.2) {
    const w = stage.clientWidth, hh = stage.clientHeight;
    if (!w) return;
    const top = 62, z = Math.min(1, Math.max(least, Math.min((w - 48) / size.w, (hh - top - 24) / size.h)));
    cam.z = z;
    cam.x = size.w * z + 48 <= w ? (w - size.w * z) / 2 : lang === 'ar' ? w - size.w * z - 24 : 24;
    cam.y = size.h * z + top + 24 <= hh ? top + (hh - top - 24 - size.h * z) / 2 : top;
    cam.fitted = true;
    place();
  }

  function draw() {
    const shown = cam.all || !busy.length ? r.packages : busy;
    const nested = new Map();
    for (const v of r.vulns) {
      const from = v.directs.filter((k) => shown.some((p) => p.key === k && p.pkg !== v.name));
      if (!from.length) continue;
      const n = nested.get(v.name) || nested.set(v.name, { name: v.name, vulns: [], from: new Set() }).get(v.name);
      n.vulns.push(v);
      from.forEach((k) => n.from.add(k));
    }
    // Packages that lead somewhere come first, and nested ones sit near what brings them in.
    const order = [...shown].sort((a, b) => Number(b.nestedVulns.length > 0) - Number(a.nestedVulns.length > 0) || b.risk - a.risk);
    const rank = new Map(order.map((p, i) => [p.key, i]));
    const mean = (n) => [...n.from].reduce((s, k) => s + rank.get(k), 0) / n.from.size;
    const inner = [...nested.values()].sort((a, b) => mean(a) - mean(b) || SEV.indexOf(worst(a.vulns)) - SEV.indexOf(worst(b.vulns)));

    const rows = Math.max(6, Math.min(9, order.length));
    const tall = rows * (DIRECT_H + GAP_Y) - GAP_Y;
    const grid = (list, height, x0) => {
      const per = Math.max(1, Math.floor((tall + GAP_Y) / (height + GAP_Y)));
      const cols = Math.ceil(list.length / per);
      // Spread the last column evenly instead of leaving it short.
      const each = Math.ceil(list.length / Math.max(1, cols));
      return { width: cols ? cols * (W + 36) - 36 : 0, at: list.map((_, i) => {
        const c = Math.floor(i / each), inCol = Math.min(each, list.length - c * each);
        const used = inCol * (height + GAP_Y) - GAP_Y;
        return { x: x0 + c * (W + 36), y: (tall - used) / 2 + (i % each) * (height + GAP_Y), h: height };
      }) };
    };
    const a = grid(order, DIRECT_H, W + GAP_X);
    const b = grid(inner, NESTED_H, W + GAP_X + a.width + GAP_X);
    const width = inner.length ? W + GAP_X + a.width + GAP_X + b.width : W + GAP_X + a.width;
    size = { w: width, h: tall };
    const rtl = lang === 'ar';
    const edges = svg('svg', { class: 'edges', 'aria-hidden': 'true' });
    world.replaceChildren(edges);
    const put = (el, pos, id) => {
      el.style.left = `${rtl ? width - pos.x - W : pos.x}px`; el.style.top = `${pos.y}px`; el.style.height = `${pos.h}px`;
      el.dataset.id = id;
      world.append(el);
    };
    const link = (from, to, ids, bad) => {
      const fx = (x) => (rtl ? width - x : x);
      const x1 = fx(from.x + W), y1 = from.y + from.h / 2, x2 = fx(to.x), y2 = to.y + to.h / 2, bend = (x2 - x1) * 0.5;
      const path = svg('path', { d: `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`, class: `${bad ? 'bad ' : ''}${ids[0] === 'root' ? '' : 'deep'}` });
      path.dataset.ids = ids.join(' ');
      edges.append(path);
    };

    const root = { x: 0, y: tall / 2 - DIRECT_H / 2, h: DIRECT_H };
    put(card({ href: `#/p/${nav.id}/plan`, name: r.project.name, sub: r.project.lockfile || L('بدون ملف قفل', 'no lockfile'), tone: { danger: 'bad', warn: 'wait', ok: 'ok', incomplete: 'wait' }[r.verdict], label: { danger: L('مو آمن', 'Not safe'), warn: L('يحتاج تحديث', 'Needs updates'), ok: L('سليم', 'Clean'), incomplete: L('ناقص', 'Incomplete') }[r.verdict], ico: icon('container'), body: [h('span.chip', {}, count(r.totals.all, 'pkg')), h('span.small.soft', {}, L(`${r.totals.direct} مباشرة`, `${r.totals.direct} direct`))] }), root, 'root');
    order.forEach((p, i) => {
      const vs = vulnsOf(r, p);
      const t = p.targets.find((x) => x.version === p.recommended);
      put(card({ href: pkgHref(nav.id, p.key), name: p.name, sub: p.prod ? L('في الإنتاج', 'production') : L('للتطوير فقط', 'dev only'), tone: toneOf(vs), label: vs.length ? count(vs.length, 'vuln') : L('سليمة', 'Clean'), ico: pkgIcon(p.name),
        body: [h('span.ver.soft', {}, t ? `${p.installed} → ${t.version}` : p.installed || p.source), t ? diffTag(t.diff) : p.deprecated && h('span.chip.warn', {}, L('مهجورة', 'deprecated'))] }), a.at[i], p.key);
      link(root, a.at[i], ['root', p.key], false);
    });
    inner.forEach((n, i) => {
      const w = worst(n.vulns);
      put(card({ href: pkgHref(nav.id, `~${n.name}`), name: n.name, sub: h('span.mono', {}, [...new Set(n.vulns.flatMap((v) => v.versions))].join(', ')), tone: toneOf(n.vulns), label: '', ico: pkgIcon(n.name), cls: '.nested' }), b.at[i], `~${n.name}`);
      world.lastChild.querySelector('.lamp-label').replaceWith(h(`span.sev.${w}`, { title: count(n.vulns.length, 'vuln') }, icon(w), h('span.num', { 'aria-hidden': 'true' }, String(n.vulns.length)), h('span.sr', {}, count(n.vulns.length, 'vuln'))));
      for (const k of n.from) link(a.at[rank.get(k)], b.at[i], [k, `~${n.name}`], toneOf(n.vulns) === 'bad');
    });
    select(stage.dataset.selected || '');
    if (cam.fitted) place(); else fit(0.72);
  }

  function select(key) { stage.dataset.selected = key; light(key); }
  /** Follow one card's lines and dim the rest. */
  function light(key) {
    const lit = new Set(key ? [key] : []);
    const any = key && [...world.querySelectorAll('.node')].some((n) => n.dataset.id === key);
    world.querySelectorAll('.edges path').forEach((p) => {
      const ids = p.dataset.ids.split(' ');
      const on = any && ids.includes(key);
      p.classList.toggle('on', on);
      if (on) ids.forEach((i) => lit.add(i));
    });
    world.querySelectorAll('.node').forEach((n) => { n.classList.toggle('is-selected', n.dataset.id === stage.dataset.selected); n.classList.toggle('on', lit.has(n.dataset.id)); });
    world.classList.toggle('has-focus', Boolean(any));
  }

  for (const type of ['pointerover', 'focusin']) stage.addEventListener(type, (e) => { const n = e.target.closest?.('.node'); if (!stage.dataset.selected && !drag && n) light(n.dataset.id === 'root' ? '' : n.dataset.id); });
  stage.addEventListener('pointerout', (e) => { if (!stage.dataset.selected && !e.relatedTarget?.closest?.('.node')) light(''); });
  stage.append(world, ...(tools ? [tools] : []), controls);
  // Drag to move, wheel to zoom. A drag that starts on a card must not count as a click.
  stage.addEventListener('pointerdown', (e) => { if (e.button === 0 && !e.target.closest('.controls, .segmented')) drag = { x: e.clientX - cam.x, y: e.clientY - cam.y, sx: e.clientX, sy: e.clientY, moved: false }; });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 5) return;
    if (!drag.moved) { drag.moved = true; stage.setPointerCapture(e.pointerId); stage.classList.add('is-dragging'); }
    cam.x = e.clientX - drag.x; cam.y = e.clientY - drag.y;
    place();
  });
  const end = () => { if (drag?.moved) stage.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); }, { capture: true, once: true }); drag = null; stage.classList.remove('is-dragging'); };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  stage.addEventListener('dragstart', (e) => e.preventDefault());
  stage.addEventListener('wheel', (e) => { e.preventDefault(); const b = stage.getBoundingClientRect(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - b.left, e.clientY - b.top); }, { passive: false });
  // Keyboard users: bring a focused card into view.
  stage.addEventListener('focusin', (e) => {
    stage.scrollTo(0, 0);
    const n = e.target.closest?.('.node');
    if (!n || !e.target.matches(':focus-visible')) return;
    reveal(n);
  });
  function reveal(n) {
    const s = stage.getBoundingClientRect(), b = n.getBoundingClientRect(), m = 20;
    if (b.left < s.left + m) cam.x += s.left + m - b.left; else if (b.right > s.right - m) cam.x -= b.right - s.right + m;
    if (b.top < s.top + m) cam.y += s.top + m - b.top; else if (b.bottom > s.bottom - m) cam.y -= b.bottom - s.bottom + m;
    place();
  }
  pressed();
  requestAnimationFrame(draw);
  return { el: stage, select: (key) => { select(key); requestAnimationFrame(() => { const n = [...world.querySelectorAll('.node')].find((x) => x.dataset.id === key); if (n) reveal(n); }); } };
}
