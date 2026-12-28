// «Поделиться разговором»: человек выбирает, кому из портала показать свой разговор; те видят его у себя и читают.
// Кому владелец разрешил, тот ещё и пишет в нём — уже не в копии, а в рабочем месте владельца (guestRoutes.js).
// Разговор живёт в среде владельца, а она спит, когда его нет, — поэтому получатели читают копию, которую шлюз хранит у себя
// (data/shares/<id>/). Копия обновляется сама после каждого ответа помощника, пока владелец продолжает разговор.
// В копию попадает то, что видно в переписке: реплики, ответы, подписи шагов, картинки из ответов — и файлы разговора:
// то, что человек приложил к сообщениям, и файлы рабочей папки, названные в разговоре (что помощник подготовил, читал, упомянул).
// Остальные файлы владельца и содержимое шагов (что помощник читал и выполнял) в копию не попадают.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const DIR = process.env.SHARES_DIR || path.join(__dirname, '..', 'data', 'shares');
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_RECIPIENTS = 50;
const MAX_MESSAGES_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES = 40;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 60;                        // файлов в одной копии, вместе с картинками
const MAX_FILE_BYTES = 50 * 1024 * 1024;     // один файл
const MAX_COPY_BYTES = 200 * 1024 * 1024;    // все файлы одной копии
const MAX_TREE = 1000;                       // сколько файлов рабочей папки просматриваем
const MAX_TALK = 1.5 * 1024 * 1024;          // сколько текста разговора просматриваем в поисках названий файлов
const WORKSPACE = '/home/user/workspace/';
const ATTACH_HEAD = 'К сообщению приложены файлы (лежат в рабочей папке):'; // так страница дописывает вложения к сообщению (portal.js)
const IMAGE_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };

class ShareError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// ─── Хранилище ──────────────────────────────────────────────────────────────
const index = new Map(); // id → описание (без сообщений)
// «Список людей мог измениться»: по этому сигналу закрываются открытые соединения тех, у кого забрали право писать
const changes = new EventEmitter().setMaxListeners(0);
fs.mkdirSync(DIR, { recursive: true });
for (const entry of fs.readdirSync(DIR, { withFileTypes: true })) {
  if (!entry.isDirectory() || !ID_RE.test(entry.name)) continue;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(DIR, entry.name, 'meta.json'), 'utf8'));
    if (meta.id === entry.name) index.set(meta.id, meta);
  } catch { /* недописанная папка — пропускаем */ }
}

const dirOf = (id) => path.join(DIR, id);
async function writeJson(file, data) {
  await fsp.writeFile(`${file}.tmp`, JSON.stringify(data));
  await fsp.rename(`${file}.tmp`, file);
}
const saveMeta = (meta) => writeJson(path.join(dirOf(meta.id), 'meta.json'), meta);
// Записать описание и сделать его действующим. Отметки «видел», поставленные, пока снималась копия, сохраняем.
async function commit(meta, seenBy) {
  meta.seen = { ...meta.seen, ...index.get(meta.id)?.seen };
  if (seenBy) meta.seen[seenBy] = meta.updatedAt; // кто сам вызвал обновление, тот эту копию уже видел
  await saveMeta(meta);
  index.set(meta.id, meta);
  changes.emit('change', meta.id);
}
const findMine = (ownerId, sessionId) => [...index.values()].find(m => m.ownerId === ownerId && m.sessionId === sessionId);

// Изменения одной копии идут по очереди: два обновления подряд не перемешают файлы
const queues = new Map();
function inQueue(key, job) {
  const next = (queues.get(key) || Promise.resolve()).then(job, job);
  queues.set(key, next.catch(() => {}));
  return next;
}

// ─── Копия разговора из среды владельца ─────────────────────────────────────
const basic = (ep) => 'Basic ' + Buffer.from(`opencode:${ep.password}`).toString('base64');

async function ocJson(ep, pathname) {
  const r = await fetch(`http://${ep.ip}:4096/api${pathname}`, { headers: { Authorization: basic(ep) }, signal: AbortSignal.timeout(30000) });
  if (r.status === 404) throw new ShareError('Разговор не найден.', 404);
  if (!r.ok) throw new Error(`OpenCode ${r.status}`);
  return r.json();
}

const short = (v, n) => (typeof v === 'string' ? v.slice(0, n) : undefined);
const origin = (v) => { try { return new URL(v).origin; } catch { return undefined; } };

// От шага оставляем только то, из чего страница складывает подпись («Открываю сайт…», «Читаю файл «…»).
// Сам код, текст запросов и результаты в копию не идут.
function slimCode(code) {
  const text = String(code || '');
  const marks = new Set((text.match(/tools\.[a-z_]+\.[a-z_]*/gi) || []).slice(0, 12));
  if (/browser\./.test(text)) marks.add('browser.');
  if (/mail_/.test(text)) marks.add('mail_');
  if (/taskmanager\./.test(text)) marks.add('taskmanager.');
  const url = origin(/https?:\/\/[^\s"'`)]+/.exec(text)?.[0]);
  if (url) marks.add(url);
  return [...marks].join(' ');
}

function slimInput(input = {}) {
  const out = {
    path: short(input.path, 400), filePath: short(input.filePath, 400), url: origin(input.url),
    query: short(input.query, 80), description: short(input.description, 90),
    code: input.code === undefined ? undefined : slimCode(input.code)
  };
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

function slimPart(part) {
  if (part?.type === 'text') return part.text?.trim() ? { type: 'text', text: String(part.text) } : null;
  if (part?.type !== 'tool') return null;
  const st = part.state || {};
  const calls = Array.isArray(st.metadata?.toolCalls)
    ? st.metadata.toolCalls.slice(0, 20).map(c => ({ tool: short(String(c?.tool || ''), 120), input: { url: origin(c?.input?.url || c?.input?.href) } }))
    : undefined;
  return {
    type: 'tool', id: String(part.id || ''), name: short(String(part.name || ''), 60),
    state: { status: st.status === 'error' ? 'error' : 'completed', input: slimInput(st.input), metadata: calls ? { toolCalls: calls } : {} }
  };
}

// В копии от метки автора «[[от: Имя | адрес]]» остаётся только имя: адрес нужен помощнику, читателям он ни к чему
const AUTHOR_ADDRESS = /^(\[\[от: [^\]\n|]{1,80}) \| [^\]\n]{1,160}\]\]/;
// Пометка страницы «[[агент: новый]]» / «[[агент: изменить <id>]]» — для помощника (настройка агента); в копии её нет.
// Она первая строка сообщения или вторая — после «[[от: …]]», когда в разговоре пишут гости.
const AGENT_MARK = /^((?:\[\[от: [^\]\n]{1,250}\]\]\n)?)\[\[агент: [^\]\n]{1,80}\]\](?:\n|$)/;
function slimMessage(m) {
  const time = Number(m?.time?.completed || m?.time?.created) ? { time: { created: Number(m.time.completed || m.time.created) } } : {};
  if (m?.type === 'user') return { id: m.id, type: 'user', text: String(m.text || '').replace(AGENT_MARK, '$1').replace(AUTHOR_ADDRESS, '$1]]'), ...time };
  if (m?.type === 'assistant') {
    const failed = m.finish === 'error' && m.error;
    return {
      id: m.id, type: 'assistant', content: (m.content || []).map(slimPart).filter(Boolean), ...time,
      ...(failed ? { finish: 'error', error: { type: String(m.error.type || '') } } : {})
    };
  }
  if (m?.type === 'idle') return { id: m.id, type: 'idle', outcome: m.outcome };
  return null;
}

// Картинки из ответов — по тому же правилу, что и на странице (md.js): только файлы из рабочей папки
function imageFiles(messages) {
  const found = new Set();
  for (const m of messages) {
    if (m.type !== 'assistant') continue;
    for (const part of m.content) {
      if (part.type !== 'text') continue;
      for (const match of part.text.matchAll(/!\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
        const file = match[1].trim().replace(/^\.\//, '');
        if (/^[a-z][a-z0-9+.-]*:/i.test(file) || file.startsWith('/') || file.split('/').includes('..') || !/\.(jpe?g|png|gif|webp)$/i.test(file)) continue;
        found.add(file);
        if (found.size >= MAX_IMAGES) return [...found];
      }
    }
  }
  return [...found];
}

async function readSession(ep, sessionId) {
  const found = await ocJson(ep, `/session/${sessionId}`);
  const session = found?.data?.id ? found.data : found;
  if (!session?.id || session.parentID) throw new ShareError('Разговор не найден.', 404);
  // Сервер отдаёт не больше 200 сообщений за раз — длинный разговор дочитываем страницами
  const raw = [];
  let cursor = '';
  for (let page = 0; page < 25; page++) {
    const res = await ocJson(ep, `/session/${sessionId}/message?limit=200&${cursor ? `cursor=${encodeURIComponent(cursor)}` : 'order=asc'}`);
    const chunk = Array.isArray(res?.data) ? res.data : [];
    raw.push(...chunk);
    cursor = res?.cursor?.next;
    if (!cursor || chunk.length < 200) break;
  }
  const messages = raw.map(slimMessage).filter(Boolean);
  // Заголовок OpenCode мог взять из первого сообщения и служебную строку «[[агент: …]]» — её не копируем (как titleOf у страницы)
  const plain = String(session.title || '').replace(/^\[\[агент: [^\]\n]{1,80}\]\]\s*/, '').trim();
  const title = !plain || /^new session/i.test(plain) ? 'Новый разговор' : plain.slice(0, 200);
  const model = session.model?.id && session.model?.providerID ? { id: String(session.model.id), providerID: String(session.model.providerID) } : undefined;
  return { title, messages, raw, model };
}

// ─── Файлы разговора ────────────────────────────────────────────────────────
// У разговора нет своей папки: рабочая папка у человека одна на все разговоры. Файлами разговора считаем
// вложения к сообщениям, то, что помощник записал, и файлы рабочей папки, чьё название встречается в разговоре.

// Путь внутри рабочей папки — или null, если это не он (служебное, скрытое, выход наружу)
function workspaceFile(value) {
  let file = String(value || '').trim().normalize('NFC');
  if (file.startsWith(WORKSPACE)) file = file.slice(WORKSPACE.length);
  file = file.replace(/^(\.\/)+/, '');
  const parts = file.split('/');
  if (!file || file.length > 400 || file.startsWith('/') || parts.some(s => !s || s === '..' || s.startsWith('.') || s === 'node_modules')) return null;
  if (parts[0] === 'sites') return null; // рабочие копии сайтов (навык «Сайты») в копии разговоров не попадают
  return file;
}

const strings = (value, out, depth = 0) => {
  if (typeof value === 'string') out.push(value.slice(0, 20000));
  else if (value && typeof value === 'object' && depth < 4) for (const v of Object.values(value)) strings(v, out, depth + 1);
};

// Что о файлах сказано в разговоре: названные прямо (вложения, записанное помощником) и весь текст, где ищем названия
function talkOf(raw) {
  const direct = new Set();
  const texts = [];
  for (const m of raw) {
    if (m?.type === 'user') {
      const text = String(m.text || '');
      texts.push(text);
      const at = text.indexOf(ATTACH_HEAD);
      if (at >= 0) for (const line of text.slice(at + ATTACH_HEAD.length).split('\n')) direct.add(workspaceFile(line.replace(/^\s*-\s*/, '')));
    } else if (m?.type === 'assistant') {
      for (const part of m.content || []) {
        if (part?.type === 'text') texts.push(String(part.text || ''));
        if (part?.type !== 'tool') continue;
        const input = part.state?.input;
        strings(input, texts);
        if (['write', 'edit', 'patch'].includes(part.name)) direct.add(workspaceFile(input?.path || input?.filePath));
      }
    }
  }
  direct.delete(null);
  let text = '';
  for (let i = texts.length - 1; i >= 0 && text.length < MAX_TALK; i--) text += `\n${texts[i]}`; // не влезло — важнее конец разговора
  return { direct: [...direct], text: text.normalize('NFC') };
}

// Все файлы рабочей папки (без скрытых и служебных). Пути — ровно как на диске: «й» и «ё» в названиях с Mac записаны двумя
// знаками, и по приведённому к одному виду имени (nfc) такой файл не открыть. Приводим только при сравнении.
const nfc = (file) => file.normalize('NFC');
async function workspaceFiles(ep) {
  const files = [];
  const dirs = [''];
  for (let seen = 0; dirs.length && seen < 300 && files.length < MAX_TREE; seen++) {
    const dir = dirs.shift();
    let list;
    try { list = await ocJson(ep, `/fs/list${dir ? `?path=${encodeURIComponent(dir)}` : ''}`); } catch { continue; }
    for (const entry of (Array.isArray(list?.data) ? list.data : [])) {
      const file = String(entry?.path || '').replace(/\/$/, '').replace(/^(\.\/)+/, '');
      if (!workspaceFile(file)) continue;
      if (entry.type === 'directory') dirs.push(file);
      else if (files.length < MAX_TREE) files.push(file);
    }
  }
  return files;
}

// Какие из файлов названы в тексте. Ищем путь целиком и само название (с расширением), от длинных к коротким:
// «Отчёт.xlsx» внутри уже найденного «Годовой отчёт.xlsx» за отдельный файл не считается.
const WORD = /[\p{L}\p{N}]/u;
async function namedIn(files, text) {
  const needles = [];
  for (const file of files) {
    const full = nfc(file), name = full.split('/').pop();
    if (file.includes('/')) needles.push({ file, needle: full });
    if (name.length >= 4 && /\.[^.\s]{1,8}$/.test(name)) needles.push({ file, needle: name });
  }
  needles.sort((a, b) => b.needle.length - a.needle.length);
  const taken = new Uint8Array(text.length);
  const found = new Set();
  let n = 0;
  for (const { file, needle } of needles) {
    if (++n % 100 === 0) await new Promise(setImmediate); // длинный разговор и много файлов — не задерживаем остальных
    let from = 0, at;
    while ((at = text.indexOf(needle, from)) >= 0) {
      const end = at + needle.length;
      from = end;
      if (taken[at] || taken[end - 1] || WORD.test(text[at - 1] || '') || WORD.test(text[end] || '')) continue;
      taken.fill(1, at, end);
      found.add(file);
    }
  }
  return files.filter(f => found.has(f));
}

const fileName = (file) => crypto.createHash('sha1').update(file).digest('hex');

// Скачать файл из рабочей папки в dir. Не изменился с прошлой копии (old) — берём прошлый, не скачивая заново.
// Возвращает запись для описания копии; null — файла нет; big — есть, но в копию не помещается.
async function copyFile(ep, file, real, dir, old, oldDir, room, limit) {
  const encoded = real.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  const r = await fetch(`http://${ep.ip}:4096/api/fs/read/${encoded}`, { headers: { Authorization: basic(ep) }, signal: AbortSignal.timeout(180000) });
  if (!r.ok) { await r.body?.cancel().catch(() => {}); return null; }
  const etag = r.headers.get('etag') || '';
  const name = fileName(file);
  const target = path.join(dir, name);
  if (old?.name && etag && old.etag === etag && old.size <= room) {
    await r.body?.cancel().catch(() => {});
    try {
      await fsp.link(path.join(oldDir, old.name), target).catch(() => fsp.copyFile(path.join(oldDir, old.name), target));
      return { path: file, name, size: old.size, etag };
    } catch { /* прошлой копии файла нет — скачаем */ return copyFile(ep, file, real, dir, null, oldDir, room, limit); }
  }
  const max = Math.min(limit, room);
  if (Number(r.headers.get('content-length') || 0) > max) { await r.body?.cancel().catch(() => {}); return { path: file, big: true }; }
  let size = 0;
  const counter = new Transform({ transform(chunk, enc, done) { size += chunk.length; done(size > max ? new Error('big') : null, chunk); } });
  try {
    await pipeline(Readable.fromWeb(r.body), counter, fs.createWriteStream(target));
  } catch (e) {
    await fsp.rm(target, { force: true });
    return e.message === 'big' ? { path: file, big: true } : null;
  }
  if (!size) { await fsp.rm(target, { force: true }); return null; }
  return { path: file, name, size, etag };
}

// Собрать файлы копии в dir: картинки из ответов (они нужны самой переписке) и файлы разговора.
// В копии пути приведены к одному виду; disk — как тот же файл записан на диске
async function copyFiles(ep, images, documents, disk, dir, old, oldDir) {
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });
  const before = new Map((old || []).map(f => [f.path, f]));
  const saved = [];
  let room = MAX_COPY_BYTES;
  const order = [...images.map(file => [file, MAX_IMAGE_BYTES]), ...documents.filter(f => !images.includes(f)).map(file => [file, MAX_FILE_BYTES])];
  for (const [file, limit] of order.slice(0, MAX_FILES)) {
    try {
      const entry = await copyFile(ep, file, disk.get(file) || file, dir, before.get(file), oldDir, room, limit);
      if (!entry) continue; // файла уже нет или среда не ответила
      if (entry.size) room -= entry.size;
      saved.push(entry);
    } catch { /* среда не ответила — в копии будет подпись вместо картинки, файла в списке не будет */ }
  }
  return saved;
}

// Снять свежую копию разговора в папку описания meta (meta при этом дополняется названием, временем и списком файлов)
// Файлы одного разговора для панели «Файлы» у самого владельца: те же правила, что у копии, но только то,
// что сейчас лежит в рабочей папке
async function talkFiles(ep, sessionId) {
  const { messages, raw } = await readSession(ep, sessionId);
  const talk = talkOf(raw);
  const all = await workspaceFiles(ep);
  const picked = new Set([...imageFiles(messages), ...talk.direct, ...await namedIn(all, talk.text)].map(nfc));
  return all.filter(f => picked.has(nfc(f)));
}

async function snapshot(meta, ep) {
  const { title, messages, raw, model } = await readSession(ep, meta.sessionId);
  const body = JSON.stringify(messages);
  if (Buffer.byteLength(body) > MAX_MESSAGES_BYTES) throw new ShareError('Разговор слишком большой, чтобы им поделиться.', 413);
  const dir = dirOf(meta.id);
  await fsp.mkdir(dir, { recursive: true });
  const talk = talkOf(raw);
  const all = await workspaceFiles(ep), pictures = imageFiles(messages);
  const documents = [...new Set([...talk.direct, ...await namedIn(all, talk.text)].map(nfc))];
  // Если рядом лежат оба вида одного названия, берём приведённый: он новее (index.js, загрузка)
  const disk = new Map([...pictures, ...all.sort((a, b) => (a === nfc(a)) - (b === nfc(b)))].map(f => [nfc(f), f]));
  const files = await copyFiles(ep, [...new Set(pictures.map(nfc))], documents, disk, path.join(dir, 'files.new'), meta.files, path.join(dir, 'files'));
  await fsp.writeFile(path.join(dir, 'messages.json.tmp'), body);
  await fsp.rename(path.join(dir, 'messages.json.tmp'), path.join(dir, 'messages.json'));
  await fsp.rm(path.join(dir, 'files'), { recursive: true, force: true });
  await fsp.rename(path.join(dir, 'files.new'), path.join(dir, 'files'));
  meta.title = title; meta.files = files; meta.model = model; meta.updatedAt = Date.now();
}

// ─── Действия ───────────────────────────────────────────────────────────────
const writersOf = (m) => (Array.isArray(m.writers) ? m.writers : []); // у старых записей права писать нет ни у кого
// Что из файлов копии показываем людям: путь и размер; big — файл есть, но в копию не поместился
const filesView = (m) => (m.files || []).map(f => (f.big ? { path: f.path, big: true } : { path: f.path, size: f.size }));
const mineView = (m) => ({ id: m.id, sessionId: m.sessionId, title: m.title, recipients: m.recipients, writers: writersOf(m), updatedAt: m.updatedAt, files: filesView(m) });
const inboxView = (m, userId) => ({
  id: m.id, title: m.title, ownerId: m.ownerId, ownerName: m.ownerName, updatedAt: m.updatedAt,
  canWrite: writersOf(m).includes(userId), unread: (m.seen?.[userId] || 0) < m.updatedAt
});

function listFor(userId) {
  const all = [...index.values()];
  return {
    mine: all.filter(m => m.ownerId === userId).map(mineView),
    inbox: all.filter(m => m.recipients.includes(userId)).sort((a, b) => b.updatedAt - a.updatedAt).map(m => inboxView(m, userId))
  };
}

function cleanRecipients(owner, recipients, people) {
  const known = new Set(people.map(p => p.id));
  const ids = [...new Set((Array.isArray(recipients) ? recipients : []).map(Number))].filter(id => Number.isInteger(id) && id !== owner.id);
  if (ids.length > MAX_RECIPIENTS) throw new ShareError('Слишком много получателей.');
  if (ids.some(id => !known.has(id))) throw new ShareError('Кого-то из выбранных людей больше нет в списке. Откройте окно заново.');
  return ids;
}

async function removeShare(meta) {
  index.delete(meta.id);
  changes.emit('change', meta.id);
  await fsp.rm(dirOf(meta.id), { recursive: true, force: true });
}

// Поделиться (или изменить список получателей). Пустой список — перестать делиться.
// writers — кому из получателей можно ещё и писать в разговоре; остальные только читают.
function share(owner, ep, sessionId, recipients, writers, people) {
  if (!ID_RE.test(sessionId)) throw new ShareError('Разговор не найден.', 404);
  const ids = cleanRecipients(owner, recipients, people);
  const canWrite = new Set((Array.isArray(writers) ? writers : []).map(Number));
  return inQueue(`${owner.id}:${sessionId}`, async () => {
    const existing = findMine(owner.id, sessionId);
    if (!ids.length) {
      if (existing) await removeShare(existing);
      return null;
    }
    const meta = existing
      ? { ...existing }
      : { id: crypto.randomBytes(16).toString('base64url'), ownerId: owner.id, sessionId, createdAt: Date.now(), seen: {}, files: [] };
    meta.ownerName = owner.name;
    meta.recipients = ids;
    meta.writers = ids.filter(id => canWrite.has(id));
    await snapshot(meta, ep);
    await commit(meta);
    return mineView(meta);
  });
}

// Обновить копию после нового ответа помощника (если разговором делятся).
// seenBy — кто сам вызвал обновление из чужого разговора: для него свежая копия не «новое».
function refresh(ownerId, ep, sessionId, seenBy) {
  if (!ID_RE.test(sessionId)) return Promise.resolve(null);
  return inQueue(`${ownerId}:${sessionId}`, async () => {
    const existing = findMine(ownerId, sessionId);
    if (!existing) return null;
    const meta = { ...existing };
    await snapshot(meta, ep);
    await commit(meta, seenBy);
    return mineView(meta);
  });
}

// Владелец удалил файл или папку — убираем их и из копий, не дожидаясь следующего ответа помощника. Встаём в очередь ко всем
// его копиям и смотрим список уже там: копия могла сниматься как раз сейчас и успеть забрать файл до удаления
async function dropFile(ownerId, target) {
  const wanted = nfc(target);
  const gone = (f) => nfc(f.path) === wanted || nfc(f.path).startsWith(`${wanted}/`);
  const mine = [...index.values()].filter(m => m.ownerId === ownerId).map(m => m.sessionId);
  const pending = [...queues.keys()].filter(k => k.startsWith(`${ownerId}:`)).map(k => k.slice(`${ownerId}:`.length));
  await Promise.all([...new Set([...mine, ...pending])].map(sessionId => inQueue(`${ownerId}:${sessionId}`, async () => {
    const existing = findMine(ownerId, sessionId);
    const files = existing?.files || [];
    if (!files.some(gone)) return;
    await commit({ ...existing, files: files.filter(f => !gone(f)) });
    for (const f of files.filter(gone)) if (f.name) await fsp.rm(path.join(dirOf(existing.id), 'files', f.name), { force: true });
  })));
}

function unshare(ownerId, sessionId) {
  return inQueue(`${ownerId}:${sessionId}`, async () => {
    const existing = findMine(ownerId, sessionId);
    if (existing) await removeShare(existing);
  });
}

// В разговоре владельца пишут и другие люди — тогда и его собственные сообщения подписываются (index.js)
const hasWriters = (ownerId, sessionId) => writersOf(findMine(ownerId, sessionId) || {}).length > 0;

function allowed(id, userId) {
  const meta = ID_RE.test(id) ? index.get(id) : null;
  if (!meta || (meta.ownerId !== userId && !meta.recipients.includes(userId))) throw new ShareError('Этим разговором с вами больше не делятся.', 404);
  return meta;
}

// Тот, кому владелец разрешил писать в разговоре. Проверяется при каждом обращении гостя к рабочему месту владельца.
function writable(id, userId) {
  const meta = allowed(id, userId);
  if (!writersOf(meta).includes(userId)) throw new ShareError('Автор разговора не разрешил вам писать в нём.', 403);
  return meta;
}

// Следить за правом писать, пока открыто долгое соединение гостя (события, экран): забрали право — вызываем close.
// Возвращает функцию, которой слежку снимают, когда соединение закрылось само.
function watchWriter(id, userId, close) {
  const check = (changed) => {
    if (changed !== id) return;
    try { writable(id, userId); } catch { stop(); close(); }
  };
  const stop = () => changes.off('change', check);
  changes.on('change', check);
  return stop;
}

// Открыть копию: получателю заодно отмечаем, что он её видел
async function open(id, userId) {
  const meta = allowed(id, userId);
  const messages = JSON.parse(await fsp.readFile(path.join(dirOf(id), 'messages.json'), 'utf8'));
  if (meta.ownerId !== userId && (meta.seen?.[userId] || 0) < meta.updatedAt) {
    meta.seen = { ...meta.seen, [userId]: Date.now() };
    saveMeta(meta).catch(() => {});
  }
  const canWrite = writersOf(meta).includes(userId);
  return {
    id: meta.id, title: meta.title, ownerId: meta.ownerId, ownerName: meta.ownerName, updatedAt: meta.updatedAt, messages,
    files: filesView(meta), canWrite, ...(canWrite ? { sessionId: meta.sessionId, model: meta.model } : {})
  };
}

// Файл из копии. type есть только у картинок: их показывает сама переписка, остальное отдаётся на скачивание.
function fileOf(id, userId, file) {
  const meta = allowed(id, userId);
  const saved = (meta.files || []).find(f => nfc(f.path) === nfc(String(file)) && f.name);
  if (!saved) throw new ShareError('Файл не найден.', 404);
  return { file: path.join(dirOf(id), 'files', saved.name), name: String(file).split('/').pop(), type: IMAGE_TYPES[String(file).split('.').pop().toLowerCase()] };
}

// Получатель убирает разговор из своего списка
function leave(id, userId) {
  const meta = allowed(id, userId);
  return inQueue(`${meta.ownerId}:${meta.sessionId}`, async () => {
    const current = index.get(id);
    if (!current || current.ownerId === userId) return;
    const next = { ...current, recipients: current.recipients.filter(r => r !== userId), writers: writersOf(current).filter(r => r !== userId) };
    if (!next.recipients.length) return removeShare(current);
    await saveMeta(next);
    index.set(id, next);
    changes.emit('change', id);
  });
}

module.exports = { ShareError, listFor, share, refresh, dropFile, unshare, open, writable, watchWriter, hasWriters, fileOf, leave, talkFiles };
