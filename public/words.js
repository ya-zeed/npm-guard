/** Plain-language explanations: [Arabic, English]. Keyed by CWE number. */
const G = {
  proto: ['تلويث النموذج الأولي (Prototype Pollution): المهاجم يمرر بيانات تغيّر سلوك كل الكائنات في تطبيقك، وقد توصل إلى تعطيله أو تنفيذ كود.', 'Prototype pollution: crafted input changes the behaviour of every object in your app, which can crash it or lead to code execution.'],
  redos: ['تعطيل الخدمة بنص مصمم: نص واحد يخلي المعالج يشتغل 100% ويوقف التطبيق عن الرد.', 'Denial of service through a crafted string: one input can pin the CPU and stop your app from responding.'],
  dos: ['استهلاك الموارد: طلب مصمم يستهلك الذاكرة أو المعالج ويوقف الخدمة.', 'Resource exhaustion: a crafted request eats memory or CPU and takes the service down.'],
  xss: ['حقن سكربت (XSS): المهاجم يشغّل كود في متصفح مستخدميك، وقد يسرق جلساتهم.', 'Cross-site scripting: an attacker runs code in your users’ browsers and may steal their sessions.'],
  path: ['الوصول لملفات خارج المجلد المسموح: المهاجم يقدر يقرأ أو يكتب ملفات على السيرفر.', 'Path traversal: an attacker can read or write files outside the allowed folder.'],
  code: ['تنفيذ أوامر أو كود: المهاجم قد يشغّل أوامره على السيرفر. من أخطر الأنواع.', 'Command or code injection: an attacker may run their own code on your server. Among the most serious kinds.'],
  ssrf: ['طلبات مزورة من السيرفر (SSRF): المهاجم يخلي سيرفرك يطلب عناوين داخلية ما يوصل لها من برا.', 'Server-side request forgery: your server can be made to call internal addresses the attacker cannot reach.'],
  redirect: ['تحويل لموقع خارجي: رابط يبدو من موقعك يودي المستخدم لموقع المهاجم.', 'Open redirect: a link that looks like yours sends users to the attacker’s site.'],
  leak: ['تسريب معلومات: بيانات حساسة مثل التوكن أو الكوكيز قد تطلع لطرف ما له حق فيها.', 'Information leak: sensitive data such as tokens or cookies may reach someone who should not have it.'],
  malware: ['حزمة خبيثة: الكود نفسه ضار ومنشور عمدًا. احذفها فورًا وغيّر كل المفاتيح وكلمات المرور على الجهاز.', 'Malicious package: the code itself is hostile. Remove it now and rotate every key and password on the machine.'],
  smuggle: ['تهريب طلبات HTTP: اختلاف في قراءة الطلب يخلي المهاجم يتجاوز الحماية اللي قدام السيرفر.', 'HTTP request smuggling: parsing differences let an attacker slip past protections in front of your server.'],
  crlf: ['حقن في الترويسات: المهاجم يضيف ترويسات أو يقسم الرد بإدخال أسطر جديدة.', 'Header injection: line breaks in input let an attacker add headers or split a response.'],
  csrf: ['طلبات باسم المستخدم (CSRF): موقع آخر ينفذ عمليات في تطبيقك بحساب المستخدم وهو ما يدري.', 'Cross-site request forgery: another site performs actions in your app as the signed-in user.'],
  auth: ['تجاوز الصلاحيات: ممكن أحد يدخل أو ينفذ شيء بدون ما يكون له حق.', 'Authorization bypass: someone may get in or act without permission.'],
  crypto: ['ضعف في التشفير أو التحقق من التوقيع: ممكن أحد يزوّر توقيع أو يستنتج مفتاح.', 'Weak cryptography or signature checks: a signature may be forged or a key recovered.'],
  random: ['قيم عشوائية قابلة للتوقع: معرّفات أو توكنات ممكن أحد يخمنها.', 'Predictable random values: identifiers or tokens could be guessed.'],
  input: ['تحقق ناقص من المدخلات: إدخال غير متوقع يسبب سلوك غير آمن.', 'Missing input validation: unexpected input causes unsafe behaviour.'],
  memory: ['خطأ في الذاكرة: قراءة أو كتابة خارج الحدود، وقد تسبب انهيار أو تسريب.', 'Memory error: out-of-bounds access that can crash the process or leak data.'],
  sql: ['حقن استعلامات: المهاجم يغيّر استعلام قاعدة البيانات ويوصل لبيانات مو له.', 'Query injection: an attacker alters a database query and reaches data that is not theirs.'],
  deser: ['فك بيانات غير موثوقة: بيانات من المهاجم تتحول لكائنات وقد تشغّل كود.', 'Unsafe deserialization: attacker data becomes live objects and may run code.'],
  race: ['تسابق في التنفيذ: توقيت معيّن بين عمليتين يفتح ثغرة.', 'Race condition: precise timing between two operations opens a hole.'],
};
const BY_CWE = {
  1321: 'proto', 915: 'proto', 1333: 'redos', 185: 'redos', 400: 'dos', 770: 'dos', 674: 'dos', 835: 'dos', 407: 'dos', 409: 'dos', 401: 'dos', 834: 'dos', 1050: 'dos', 789: 'dos', 248: 'dos', 755: 'dos', 606: 'dos', 754: 'dos',
  79: 'xss', 80: 'xss', 116: 'xss', 83: 'xss', 22: 'path', 23: 'path', 59: 'path', 73: 'path', 61: 'path', 24: 'path', 29: 'path', 77: 'code', 78: 'code', 88: 'code', 94: 'code', 95: 'code', 96: 'code', 1336: 'code', 918: 'ssrf', 601: 'redirect',
  200: 'leak', 201: 'leak', 212: 'leak', 209: 'leak', 359: 'leak', 522: 'leak', 532: 'leak', 538: 'leak', 497: 'leak', 506: 'malware', 912: 'malware', 444: 'smuggle', 93: 'crlf', 113: 'crlf', 74: 'input', 352: 'csrf', 1275: 'csrf',
  285: 'auth', 287: 'auth', 284: 'auth', 863: 'auth', 862: 'auth', 269: 'auth', 288: 'auth', 639: 'auth', 346: 'auth', 942: 'auth', 184: 'auth', 693: 'auth', 1385: 'auth',
  327: 'crypto', 347: 'crypto', 310: 'crypto', 326: 'crypto', 203: 'crypto', 208: 'crypto', 295: 'crypto', 354: 'crypto', 345: 'crypto', 385: 'crypto', 1240: 'crypto', 325: 'crypto', 330: 'random', 331: 'random', 335: 'random', 338: 'random', 340: 'random',
  20: 'input', 1284: 'input', 1287: 'input', 129: 'input', 704: 'input', 843: 'input', 697: 'input', 436: 'input', 178: 'input', 1286: 'input', 119: 'memory', 120: 'memory', 125: 'memory', 787: 'memory', 416: 'memory', 190: 'memory', 126: 'memory', 89: 'sql', 943: 'sql', 502: 'deser', 362: 'race', 367: 'race',
};
// Broad categories only win when nothing more specific is listed.
const VAGUE = new Set(['dos', 'input', 'leak', 'auth']);
export function explain(v) {
  if (v.malware) return G.malware;
  const kinds = (v.cwe || []).map((c) => BY_CWE[String(c).replace(/\D/g, '')]).filter(Boolean);
  return G[kinds.find((k) => !VAGUE.has(k)) || kinds[0]] || null;
}

/** Turn a CVSS vector into one readable sentence. */
export function reach(cvss) {
  const m = Object.fromEntries((cvss?.vectorString || '').split('/').map((p) => p.split(':')));
  if (!m.AV) return null;
  const ar = [m.AV === 'N' ? 'يستغل عن بعد عبر الشبكة' : m.AV === 'A' ? 'يستغل من نفس الشبكة' : 'يحتاج وصول للجهاز نفسه', m.PR === 'N' ? 'بدون تسجيل دخول' : m.PR === 'H' ? 'ويحتاج صلاحيات عالية' : 'ويحتاج حساب عادي'];
  const en = [m.AV === 'N' ? 'Exploitable over the network' : m.AV === 'A' ? 'Exploitable from the same network' : 'Needs access to the machine', m.PR === 'N' ? 'without signing in' : m.PR === 'H' ? 'needs high privileges' : 'needs an ordinary account'];
  const ui = m.UI && m.UI !== 'N';
  if (ui) { ar.push('ولازم المستخدم يتفاعل'); en.push('requires a user to act'); }
  if (m.AC === 'H') { ar.push('واستغلاله صعب نسبيًا'); en.push('harder to pull off'); }
  return [`${ar.join('، ').replace(/، و/g, ' و')}.`, `${en.join(', ')}.`];
}
