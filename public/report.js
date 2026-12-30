/** The report as a Markdown file, for sharing or attaching to a ticket. */
import { L, count, date, pick } from './ui.js';
import { explain } from './words.js';

const code = (s) => `\`\`\`bash\n${s.join('\n')}\n\`\`\``;
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ');

export function toMarkdown(r, alertText) {
  const { plan } = r;
  const sevs = { critical: L('حرجة', 'Critical'), high: L('عالية', 'High'), moderate: L('متوسطة', 'Moderate'), low: L('منخفضة', 'Low') };
  const out = [`# ${L('تقرير أمان المكتبات', 'Dependency security report')}: ${r.project.name}`, '',
    `${L('تاريخ الفحص', 'Scanned')}: ${date(r.scannedAt, true)}`, '',
    { danger: L('**النتيجة: غير آمن حاليًا.**', '**Result: not safe right now.**'), warn: L('**النتيجة: ما فيه خطر عاجل، ويحتاج تحديث.**', '**Result: nothing urgent, updates needed.**'), ok: L('**النتيجة: ما فيه ثغرات معروفة.**', '**Result: no known vulnerabilities.**'), incomplete: L('**النتيجة: الفحص ما اكتمل.**', '**Result: scan incomplete.**') }[r.verdict], '',
    `| ${L('الخطورة', 'Severity')} | ${L('العدد', 'Count')} | ${L('في الإنتاج', 'In production')} |`, '|---|---|---|',
    ...Object.entries(sevs).map(([k, n]) => `| ${n} | ${r.severity[k]} | ${r.prodSeverity[k]} |`), ''];
  if (!r.sources.npm.ok) out.push(`> ${L('جزء من فحص الثغرات ما اكتمل.', 'Part of the vulnerability lookup failed.')}`, '');
  if (!r.sources.osv.ok) out.push(`> ${L('قائمة الحزم الخبيثة (OSV) ما انفحصت.', 'The malicious-package list (OSV) was not checked.')}`, '');

  out.push(`## ${L('الخطة الأمنية', 'Security plan')}`, '');
  const fixes = (n) => L(`يحل ${count(n, 'vuln')}`, `fixes ${count(n, 'vuln')}`);
  let n = 0;
  if (plan.remove.length) {
    out.push(`### ${++n}. ${L('احذف الحزم الخبيثة', 'Remove malicious packages')}`, '');
    for (const m of plan.remove) out.push(`- \`${m.name}\`${m.via.length ? ` (${L('عن طريق', 'via')} ${m.via.join(', ')})` : ''}`, '', ...(m.commands.length ? [code(m.commands), ''] : []));
  }
  if (plan.refresh.commands.length) out.push(`### ${++n}. ${L('المكتبات الداخلية', 'Nested packages')} (${fixes(plan.refresh.resolves.length)})`, '', code(plan.refresh.commands), '');
  if (plan.minor.items.length) out.push(`### ${++n}. ${L('تحديثات متوافقة', 'Compatible updates')} (${fixes(plan.minor.resolves.length)})`, '', ...plan.minor.items.map((i) => `- \`${i.name}\` ${i.from} → ${i.to}`), '', code(plan.minor.commands), '');
  if (plan.major.items.length) {
    out.push(`### ${++n}. ${L('تحديثات كبيرة', 'Major updates')} (${fixes(plan.major.resolves.length)})`, '');
    for (const g of plan.major.groups) out.push(...g.items.map((i) => `- \`${i.name}\` ${i.from} → ${i.to}`), '', code(g.commands), '', ...(g.guide.length ? [L('الطريقة الرسمية لـ Angular، وتعدّل الكود معها (ننصح بها):', 'The official Angular route, which also migrates your code (preferred):'), '', code(g.guide), ''] : []));
  }
  if (plan.blocked.length) {
    out.push(`### ${++n}. ${L('تحديثات فيه مكتبة توقفها', 'Updates another package holds back')}`, '', ...plan.blocked.map((b) => `- \`${b.name}\` ${b.from} → ${b.to}${b.by ? ` (\`${b.by.name}@${b.by.version}\` ${L('تتطلب', 'requires')} \`${b.by.needs} ${b.by.range}\`)` : ''}`), '');
  }
  if (plan.unfixable.items.length) {
    out.push(`### ${++n}. ${L('بدون تحديث مباشر', 'No direct update')}`, '', ...plan.unfixable.items.map((i) => `- \`${i.name}\` ${i.id} (${sevs[i.severity]})`), '');
    if (plan.unfixable.override) out.push(`${plan.unfixable.override.file}:`, '', `\`\`\`\n${plan.unfixable.override.code}\n\`\`\``, '');
  }
  if (!n) out.push(L('ما فيه تحديثات أمنية مطلوبة.', 'No security updates needed.'), '');

  const later = [[L('خفيفة', 'Small'), plan.routineMinor.groups], [L('إصدارات جديدة', 'New major versions'), plan.routineMajor.groups]].filter(([, g]) => g.length);
  if (later.length) {
    out.push(`## ${L('تحديثات مو أمنية', 'Updates that are not about security')}`, '');
    for (const [name, groups] of later) out.push(`### ${name}`, '', ...[...new Map(groups.flatMap((g) => g.items).map((i) => [i.key, i])).values()].map((i) => `- \`${i.name}\` ${i.from} → ${i.to}`), '');
  }

  out.push(`## ${L('الثغرات', 'Vulnerabilities')} (${r.vulns.length})`, '');
  for (const v of r.vulns) {
    out.push(`### ${sevs[v.severity]}: ${v.name} ${v.versions.join(', ')}`, '', `[${v.cve || v.id}](${v.url}) ${v.title}`, '');
    const why = pick(explain(v));
    if (why) out.push(why, '');
    out.push(`- ${L('أقرب نسخة سليمة', 'Fixed in')}: ${v.patched?.join(', ') || L('ما فيه', 'none')}`, ...(v.chains[0] ? [`- ${L('المسار', 'Path')}: \`${v.chains[0].join(' > ')}\``] : []), '');
  }

  out.push(`## ${L('المكتبات المباشرة', 'Direct packages')}`, '', `| ${[L('المكتبة', 'Package'), L('عندك', 'Installed'), L('ننصح بـ', 'Recommended'), L('الأحدث', 'Latest'), L('الثغرات', 'Vulnerabilities')].join(' | ')} |`, '|---|---|---|---|---|',
    ...r.packages.map((p) => `| ${[p.name, p.installed, p.recommended || '-', p.latest || '-', p.ownVulns.length + p.nestedVulns.length].map(cell).join(' | ')} |`), '');
  if (r.alerts.length) {
    out.push(`## ${L('تنبيهات أخرى', 'Other warnings')}`, '');
    for (const a of r.alerts) {
      const [title, text] = alertText[a.type]();
      out.push(`### ${title}`, '', text, '', ...a.items.map((i) => `- \`${i.name}${i.version ? `@${i.version}` : ''}\``), '');
    }
  }
  return out.join('\n');
}
