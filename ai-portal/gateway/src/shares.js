// «Поделиться разговором»: человек выбирает, кому из портала показать свой разговор; те видят его у себя и читают.
// Кому владелец разрешил, тот ещё и пишет в нём — уже не в копии, а в рабочем месте владельца (guestRoutes.js).
// Разговор живёт в среде владельца, а она спит, когда его нет, — поэтому получатели читают копию, которую шлюз хранит у себя
// (data/shares/<id>/). Копия обновляется сама после каждого ответа помощника, пока владелец продолжает разговор.
// В копию попадает только то, что видно в переписке: реплики, ответы, подписи шагов и картинки из ответов.
// Содержимое шагов (что помощник читал и выполнял) в копию не попадает.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const DIR = process.env.SHARES_DIR || path.join(__dirname, '..', 'data', 'shares');
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_RECIPIENTS = 50;
const MAX_MESSAGES_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES = 40;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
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

function slimMessage(m) {
  if (m?.type === 'user') return { id: m.id, type: 'user', text: String(m.text || '') };
  if (m?.type === 'assistant') {
    const failed = m.finish === 'error' && m.error;
    return {
      id: m.id, type: 'assistant', content: (m.content || []).map(slimPart).filter(Boolean),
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
  const title = !session.title || /^new session/i.test(session.title) ? 'Новый разговор' : String(session.title).slice(0, 200);
  return { title, messages };
}

async function copyImages(ep, files, dir) {
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });
  const saved = [];
  for (const file of files) {
    try {
      const encoded = file.split('/').filter(Boolean).map(encodeURIComponent).join('/');
      const r = await fetch(`http://${ep.ip}:4096/api/fs/read/${encoded}`, { headers: { Authorization: basic(ep) }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) continue;
      const buffer = Buffer.from(await r.arrayBuffer());
      if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) continue;
      const name = crypto.createHash('sha1').update(file).digest('hex');
      await fsp.writeFile(path.join(dir, name), buffer);
      saved.push({ path: file, name });
    } catch { /* картинки нет или среда не ответила — в копии будет подпись вместо неё */ }
  }
  return saved;
}

// Снять свежую копию разговора в папку описания meta (meta при этом дополняется названием, временем и списком картинок)
async function snapshot(meta, ep) {
  const { title, messages } = await readSession(ep, meta.sessionId);
  const body = JSON.stringify(messages);
  if (Buffer.byteLength(body) > MAX_MESSAGES_BYTES) throw new ShareError('Разговор слишком большой, чтобы им поделиться.', 413);
  const dir = dirOf(meta.id);
  await fsp.mkdir(dir, { recursive: true });
  const files = await copyImages(ep, imageFiles(messages), path.join(dir, 'files.new'));
  await fsp.writeFile(path.join(dir, 'messages.json.tmp'), body);
  await fsp.rename(path.join(dir, 'messages.json.tmp'), path.join(dir, 'messages.json'));
  await fsp.rm(path.join(dir, 'files'), { recursive: true, force: true });
  await fsp.rename(path.join(dir, 'files.new'), path.join(dir, 'files'));
  meta.title = title; meta.files = files; meta.updatedAt = Date.now();
}

// ─── Действия ───────────────────────────────────────────────────────────────
const writersOf = (m) => (Array.isArray(m.writers) ? m.writers : []); // у старых записей права писать нет ни у кого
const mineView = (m) => ({ id: m.id, sessionId: m.sessionId, title: m.title, recipients: m.recipients, writers: writersOf(m), updatedAt: m.updatedAt });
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

function unshare(ownerId, sessionId) {
  return inQueue(`${ownerId}:${sessionId}`, async () => {
    const existing = findMine(ownerId, sessionId);
    if (existing) await removeShare(existing);
  });
}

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
    canWrite, ...(canWrite ? { sessionId: meta.sessionId } : {})
  };
}

function imageOf(id, userId, file) {
  const meta = allowed(id, userId);
  const saved = (meta.files || []).find(f => f.path === file);
  const type = IMAGE_TYPES[String(file).split('.').pop().toLowerCase()];
  if (!saved || !type) throw new ShareError('Картинка не найдена.', 404);
  return { file: path.join(dirOf(id), 'files', saved.name), type };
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

module.exports = { ShareError, listFor, share, refresh, unshare, open, writable, watchWriter, imageOf, leave };
