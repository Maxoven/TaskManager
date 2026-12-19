// «Агенты»: работа, которую помощник делает по расписанию сам, без человека (утренняя сводка почты, задачи на день…).
// Агент — повторяющаяся работа; запуск — одно её выполнение; отчёт — то, что запуск оставил. Агентов создаёт и меняет
// сам помощник в обычном разговоре (agentsMcp.js); страница показывает их, ставит на паузу, запускает и удаляет.
// Здесь хранилище, проверка того, что прислал помощник, расчёт расписания и то, как агент и запуск выглядят для страницы.
// Сами запуски ведёт agentsRunner.js, адреса — agentsRoutes.js, инструменты помощника — agentsMcp.js.
// Данные: data/agents/u<ID>.json — агенты человека, data/agents/u<ID>/<агент>.runs.json — его запуски (новые первыми).
// Расписание — по московскому времени (UTC+3 без перехода на летнее время, как и в llm.js и в средах).
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const P = config.agents;
const DIR = P.dir;
const ID_RE = /^[A-Za-z0-9_-]{6,40}$/;
const MSK = 3 * 3600e3;
const TIME_RE = /^([01]\d|2[0-3]):(00|15|30|45)$/;
const HOUR_RE = /^([01]\d|2[0-3]):00$/;
const REPORT = new Set(['ok', 'news', 'needs_you', 'failed']);
// Отчёты на почту: off — не присылать, important — есть новости, ждёт решения, не получилось; all — и «всё в порядке»
const EMAIL = new Set(['off', 'important', 'all']);
const EMAIL_IMPORTANT = new Set(['news', 'needs_you', 'failed']);
const mailWanted = (email, status) => (email === 'all' ? REPORT.has(status) : email === 'important' && EMAIL_IMPORTANT.has(status));
// За эти причины неудачи агент копит счёт до автопаузы; лимит и запас модели, обновление портала и пропуски не считаются
const COUNTED = new Set(['timeout', 'sandbox_start', 'account', 'no_report', 'error']);
const HIDDEN_MAX = 60;
const MANUAL_COOLDOWN_MS = P.manualCooldownMin * 60000;

class AgentError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Модели — копия MODELS из public/static/portal.js: держать одинаковыми. Уровень размышлений low, как у новых разговоров
// на странице; у GigaChat уровней нет.
const MODELS = {
  deepseek: { id: 'deepseek-flash', providerID: 'portal-deepseek', provider: 'deepseek', name: 'DeepSeek Flash' },
  glm: { id: 'glm-5.4', providerID: 'portal-glm', provider: 'zai', name: 'GLM-5.4' },
  giga: { id: 'GigaChat-3-Ultra', providerID: 'portal-giga', provider: 'giga', name: 'GigaChat 3 Ultra' }
};
const modelBody = (key) => {
  const m = MODELS[key] || MODELS.deepseek;
  return { id: m.id, providerID: m.providerID, ...(key !== 'giga' ? { variant: 'low' } : {}) };
};
const allowedModels = () => P.models.filter(k => MODELS[k]);
const defaultModel = () => (allowedModels().includes('deepseek') ? 'deepseek' : allowedModels()[0] || 'deepseek');

const newId = () => crypto.randomBytes(9).toString('base64url');

// ─── Время и расписание ─────────────────────────────────────────────────────
const wall = (ms) => new Date(ms + MSK); // «настенное» московское время в полях UTC
const hm = (h, m) => `${h}:${String(m).padStart(2, '0')}`;
const timeOf = (ms) => { const w = wall(ms); return hm(w.getUTCHours(), w.getUTCMinutes()); };
const stamp = (ms) => new Date(ms).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const dayShort = (ms) => new Date(ms).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'short' });
const dayLong = (ms) => new Date(ms).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long' });
function dayStart(ms) {
  const w = wall(ms);
  return Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate()) - MSK;
}
// «сегодня в 8:00», «завтра в 8:00», «19 декабря в 8:00»
function whenPhrase(ms, now = Date.now()) {
  const days = Math.round((dayStart(ms) - dayStart(now)) / 86400e3);
  return `${days === 0 ? 'сегодня' : days === 1 ? 'завтра' : dayLong(ms)} в ${timeOf(ms)}`;
}

// Запуски одного дня недели (1 — понедельник … 7 — воскресенье): пары [час, минута] по порядку
function slotsOfDay(s, dow) {
  if (s.kind === 'hours') {
    if (s.weekdaysOnly && dow > 5) return [];
    const out = [];
    for (let h = Number(s.from.slice(0, 2)); h <= Number(s.to.slice(0, 2)); h += s.every) out.push([h, 0]);
    return out;
  }
  const [h, m] = s.time.split(':').map(Number);
  if (s.kind === 'daily') return [[h, m]];
  if (s.kind === 'weekdays') return dow <= 5 ? [[h, m]] : [];
  if (s.kind === 'weekly') return dow === s.day ? [[h, m]] : [];
  return [];
}

// Первый запуск строго позже afterMs
function nextAfter(s, afterMs) {
  const w = wall(afterMs);
  for (let d = 0; d <= 8; d++) {
    const day = new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate() + d));
    for (const [h, m] of slotsOfDay(s, day.getUTCDay() || 7)) {
      const at = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, m) - MSK;
      if (at > afterMs) return at;
    }
  }
  return null;
}

// Последний запуск не позже ms (для догона после простоя шлюза)
function lastAtOrBefore(s, ms) {
  const w = wall(ms);
  for (let d = 0; d <= 8; d++) {
    const day = new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate() - d));
    const slots = slotsOfDay(s, day.getUTCDay() || 7);
    for (let i = slots.length - 1; i >= 0; i--) {
      const at = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), slots[i][0], slots[i][1]) - MSK;
      if (at <= ms) return at;
    }
  }
  return null;
}

// Сдвиг 0–89 с от агента к агенту: агенты «на 9:00» у всех не встают в очередь разом. Страница его не видит.
const jitterOf = (pid) => (crypto.createHash('sha1').update(String(pid)).digest().readUInt32BE(0) % 90) * 1000;

const DAYS = [null, 'понедельникам', 'вторникам', 'средам', 'четвергам', 'пятницам', 'субботам', 'воскресеньям'];
const short = (t) => t.replace(/^0(\d)/, '$1');
function scheduleText(s) {
  switch (s?.kind) {
    case 'daily': return `Каждый день в ${short(s.time)}`;
    case 'weekdays': return `По будням в ${short(s.time)}`;
    case 'weekly': return `По ${DAYS[s.day]} в ${short(s.time)}`;
    case 'hours': return `${s.every === 1 ? 'Каждый час' : `Каждые ${s.every} часа`} с ${short(s.from)} до ${short(s.to)}${s.weekdaysOnly ? ', по будням' : ''}`;
    default: return '';
  }
}

// ─── Проверка входных данных ────────────────────────────────────────────────
const BAD_SCHEDULE = 'Проверьте расписание.';
function cleanSchedule(s) {
  const bad = () => { throw new AgentError(BAD_SCHEDULE); };
  if (!s || typeof s !== 'object' || Array.isArray(s)) bad();
  switch (s.kind) {
    case 'daily': case 'weekdays':
      if (!TIME_RE.test(s.time)) bad();
      return { kind: s.kind, time: s.time };
    case 'weekly': {
      const day = Number(s.day);
      if (!Number.isInteger(day) || day < 1 || day > 7 || !TIME_RE.test(s.time)) bad();
      return { kind: 'weekly', day, time: s.time };
    }
    case 'hours': {
      const every = Number(s.every);
      if (![1, 2, 3, 4].includes(every) || !HOUR_RE.test(s.from) || !HOUR_RE.test(s.to)) bad();
      if (s.weekdaysOnly !== undefined && typeof s.weekdaysOnly !== 'boolean') bad();
      if (s.from >= s.to) throw new AgentError('Время «до» должно быть позже времени «с».');
      return { kind: 'hours', every, from: s.from, to: s.to, weekdaysOnly: s.weekdaysOnly === true };
    }
    default: return bad();
  }
}

// Поля агента от помощника. partial — правка: проверяются только присланные поля.
function validate(body, { partial = false } = {}) {
  const b = body && typeof body === 'object' ? body : {};
  const out = {};
  if (!partial || b.name !== undefined) {
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name || name.length > 60 || /[\r\n]/.test(name)) throw new AgentError('Назовите агента.');
    out.name = name;
  }
  if (!partial || b.instruction !== undefined) {
    const text = typeof b.instruction === 'string' ? b.instruction.trim() : '';
    if (text.length < 10 || text.length > 2000) throw new AgentError('Опишите, что нужно делать.');
    out.instruction = text;
  }
  if (!partial || b.schedule !== undefined) out.schedule = cleanSchedule(b.schedule);
  if (b.model !== undefined || !partial) {
    const model = b.model === undefined || b.model === null ? defaultModel() : b.model;
    if (typeof model !== 'string' || !allowedModels().includes(model)) throw new AgentError('Эта модель недоступна для агентов.');
    out.model = model;
  }
  if (b.email !== undefined && b.email !== null) {
    if (!EMAIL.has(b.email)) throw new AgentError('Отчёты на почту: off, important или all.');
    out.email = b.email;
  }
  return out;
}

const NOT_FOUND = 'Агент не найден.';
// Как plural() в public/static/agent-text.js: 1 агент, 2 агента, 5 агентов
function plural(n, [one, few, many]) {
  const d = n % 10, h = n % 100;
  if (d === 1 && h !== 11) return one;
  return d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
}
// Та же фраза, что у страницы (limitText в portal.js)
const LIMIT_TEXT = () => `У вас уже ${P.maxPerUser} ${plural(P.maxPerUser, ['агент', 'агента', 'агентов'])} — это предел. Удалите ненужного, чтобы добавить нового.`;
const HOURS_TEXT = 'Агент «несколько раз в день» может быть только один.';
function checkLimits(items, schedule, exceptId = null) {
  if (!exceptId && items.length >= P.maxPerUser) throw new AgentError(LIMIT_TEXT(), 409);
  if (schedule?.kind === 'hours' && items.filter(i => i.id !== exceptId && i.schedule.kind === 'hours').length >= P.hoursPerUser) {
    throw new AgentError(HOURS_TEXT, 409);
  }
}

// ─── Причины пропусков и неудач: тексты для страницы и помощника ────────────
const modelName = (key) => MODELS[key]?.name || key;
const dot = (s) => String(s || '').replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, ''); // в одну строку
function reasonInfo(reason, { model, until, detail } = {}) {
  switch (reason) {
    case 'server_busy': return { headline: 'Сервер был занят', reasonText: 'Пропущено: два часа на сервере не было свободного места — работали другие сотрудники.' };
    case 'assistant_busy': return { headline: 'Noos AI был занят', reasonText: 'Пропущено: два часа Noos AI был занят в вашем разговоре.' };
    case 'missed': return { headline: 'Портал обновлялся', reasonText: 'Пропущено: портал в это время обновлялся.' };
    case 'timeout': return {
      headline: `Не уложился в ${P.runTimeoutMin} минут`,
      reasonText: `Не уложился в ${P.runTimeoutMin} минут и был остановлен. Попробуйте упростить задачу агента или разбить её на части.`
    };
    case 'model_limit': return {
      headline: 'Лимит модели',
      reasonText: `У модели ${modelName(model)} исчерпан лимит запросов по тарифу${until ? `, снова заработает около ${timeOf(until)}` : ''}. `
        + 'Можно выбрать другую модель — кнопка «Изменить».'
    };
    case 'model_balance': return {
      headline: 'У модели закончился запас',
      reasonText: `У модели ${modelName(model)} закончился оплаченный запас. Можно выбрать другую модель — кнопка «Изменить».`
    };
    case 'sandbox_start': return { headline: 'Не запустилось рабочее место', reasonText: 'Не получилось подготовить рабочее место Noos AI. Попробуем в следующий раз.' };
    case 'interrupted': return { headline: 'Прервался при обновлении', reasonText: 'Запуск прервался из-за обновления портала. Следующий пройдёт как обычно.' };
    case 'account': return { headline: 'Аккаунт не найден', reasonText: 'Ваш аккаунт не найден в Task Manager.' };
    case 'no_report': return {
      headline: 'Нет отчёта',
      reasonText: 'Noos AI закончил работу, но не написал отчёт. Нажмите «Обсудить», чтобы посмотреть, что он сделал.'
    };
    case 'daily_limit': return { headline: 'Предел запусков на день', reasonText: `Сегодня уже было ${P.maxRunsPerUserDay} запусков — это предел на день.` };
    case 'stopped': return { headline: 'Остановлено вами', reasonText: 'Остановлено вами.' };
    default: { // error
      const why = dot(detail).slice(0, 300);
      return why
        ? { headline: why.slice(0, 90), reasonText: `Не получилось: ${why}.` }
        : { headline: 'Что-то пошло не так', reasonText: 'Что-то пошло не так. Попробуем в следующий раз — или нажмите «Запустить сейчас».' };
    }
  }
}
const SKIP_REASONS = new Set(['server_busy', 'assistant_busy', 'missed', 'daily_limit']);

// Запись о запуске. cur — current агента (или заготовка для пропуска без очереди).
function makeRecord(item, cur, fields, now = Date.now()) {
  const startedAt = cur.startedAt || null;
  return {
    id: cur.runId, trigger: cur.trigger || 'schedule', slotAt: cur.slotAt ?? null, startedAt, finishedAt: now,
    status: 'failed', headline: '', summary: '', needs: null, reason: null, reasonText: null,
    model: item.model, sessionId: cur.sessionId || null, discussedAt: null, sessionDeletedAt: null,
    ms: startedAt ? Math.max(0, now - startedAt) : 0,
    ...fields
  };
}
// Пропуск или неудача по причине: статус и тексты по таблице
function reasonRecord(item, cur, reason, extra = {}, now = Date.now()) {
  if (reason === 'stopped') return makeRecord(item, cur, { status: 'stopped', ...reasonInfo('stopped') }, now);
  return makeRecord(item, cur, {
    status: SKIP_REASONS.has(reason) ? 'skipped' : 'failed', reason,
    ...reasonInfo(reason, { model: item.model, ...extra }), ...(extra.summary ? { summary: extra.summary } : {})
  }, now);
}

// ─── Хранилище ──────────────────────────────────────────────────────────────
const users = new Map();     // uid → { v, owner, items, pendingDelete }
const runsCache = new Map(); // 'uid/pid' → RunRecord[] (новые первыми)
const hidden = new Map();    // uid → Set(sessionId) — скрытые разговоры запусков
const fresh = new Map();     // uid → Set(sessionId) — разговор уже создан, но ещё не записан на диск
const rk = (uid, pid) => `${uid}/${pid}`;
const userFile = (uid) => path.join(DIR, `u${uid}.json`);
const runsFile = (uid, pid) => path.join(DIR, `u${uid}`, `${pid}.runs.json`);
const blank = () => ({ v: 1, owner: null, items: [], pendingDelete: [] });

async function writeJson(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(`${file}.tmp`, JSON.stringify(data));
  await fsp.rename(`${file}.tmp`, file);
}

// Все изменения одного человека идут по очереди: такт, запуск и запросы страницы не перемешают записи
const queues = new Map();
function inQueue(key, job) {
  const next = (queues.get(key) || Promise.resolve()).then(job, job);
  queues.set(key, next.catch(() => {}));
  return next;
}

function rebuildHidden(uid) {
  const data = users.get(uid);
  const set = new Set();
  const known = new Set();
  for (const it of data?.items || []) {
    if (it.current?.sessionId) { set.add(it.current.sessionId); known.add(it.current.sessionId); }
    for (const r of runsCache.get(rk(uid, it.id)) || []) {
      if (!r.sessionId) continue;
      known.add(r.sessionId);
      if (!r.discussedAt && !r.sessionDeletedAt) set.add(r.sessionId);
    }
  }
  for (const sid of data?.pendingDelete || []) { set.add(sid); known.add(sid); }
  const f = fresh.get(uid);
  if (f) for (const sid of f) { if (known.has(sid)) f.delete(sid); else set.add(sid); }
  hidden.set(uid, set);
}

fs.mkdirSync(DIR, { recursive: true });
for (const entry of fs.readdirSync(DIR, { withFileTypes: true })) {
  const m = /^u(\d{1,9})\.json$/.exec(entry.name);
  if (!entry.isFile() || !m) continue;
  const uid = Number(m[1]);
  try {
    const data = JSON.parse(fs.readFileSync(path.join(DIR, entry.name), 'utf8'));
    if (!Array.isArray(data?.items)) throw new Error('нет списка агентов');
    data.pendingDelete = Array.isArray(data.pendingDelete) ? data.pendingDelete : [];
    users.set(uid, data);
    for (const it of data.items) {
      try { runsCache.set(rk(uid, it.id), JSON.parse(fs.readFileSync(runsFile(uid, it.id), 'utf8'))); } catch (e) {
        if (e.code !== 'ENOENT') console.error(`[агенты] u${uid}: запуски «${it.id}» не прочитаны:`, e.message);
      }
    }
    rebuildHidden(uid);
  } catch (e) {
    console.error(`[агенты] ${entry.name} не прочитан — пропускаю:`, e.message);
  }
}

// Изменить данные человека: fn получает tx — копии данных и запусков; что fn изменила, записывается
// (сначала запуски, потом список агентов: запись о запуске появляется раньше, чем пропадает current).
// Бросила ошибку — ничего не записано.
function change(uid, fn) {
  uid = Number(uid);
  return inQueue(`u${uid}`, async () => {
    const data = structuredClone(users.get(uid) || blank());
    const loaded = new Map(); // pid → { list, before }
    const dropped = new Set();
    const tx = {
      data,
      item: (pid) => data.items.find(i => i.id === pid),
      runs: (pid) => {
        if (!loaded.has(pid)) {
          const list = structuredClone(runsCache.get(rk(uid, pid)) || []);
          loaded.set(pid, { list, before: JSON.stringify(list) });
        }
        return loaded.get(pid).list;
      },
      drop: (pid) => dropped.add(pid)
    };
    const out = await fn(tx);
    for (const [pid, { list, before }] of loaded) {
      if (dropped.has(pid) || !tx.item(pid)) continue;
      // Старые запуски уходят из истории; их скрытые разговоры — в уборку, иначе после перезапуска шлюза они станут видны
      for (const r of list.splice(P.keepRuns)) {
        if (r.sessionId && !r.discussedAt && !r.sessionDeletedAt && !data.pendingDelete.includes(r.sessionId)) data.pendingDelete.push(r.sessionId);
      }
      if (JSON.stringify(list) === before) continue;
      await writeJson(runsFile(uid, pid), list);
      runsCache.set(rk(uid, pid), list);
    }
    await writeJson(userFile(uid), data);
    users.set(uid, data);
    for (const pid of dropped) {
      runsCache.delete(rk(uid, pid));
      await fsp.rm(runsFile(uid, pid), { force: true });
    }
    rebuildHidden(uid);
    return out;
  });
}

const uids = () => [...users.keys()];
const itemsOf = (uid) => users.get(Number(uid))?.items || [];
const itemOf = (uid, pid) => itemsOf(uid).find(i => i.id === pid) || null;
const ownerOf = (uid) => users.get(Number(uid))?.owner || null;
const pendingOf = (uid) => users.get(Number(uid))?.pendingDelete || [];
const runsOf = (uid, pid) => runsCache.get(rk(Number(uid), pid)) || [];
const isHidden = (uid, sid) => !!hidden.get(Number(uid))?.has(sid);
const hiddenOf = (uid) => new Set(hidden.get(Number(uid)) || []);
// Разговор запуска только что создан: скрыть сразу, ещё до записи на диск
function hideNow(uid, sid) {
  uid = Number(uid);
  if (!fresh.has(uid)) fresh.set(uid, new Set());
  fresh.get(uid).add(sid);
  if (!hidden.has(uid)) hidden.set(uid, new Set());
  hidden.get(uid).add(sid);
}

// Имя и почта человека — чтобы разбудить его среду, когда его нет на портале (если список людей недоступен)
function setOwner(data, owner, now = Date.now()) {
  if (!owner) return;
  const o = { name: String(owner.name || ''), email: String(owner.email || '') };
  if (data.owner && data.owner.name === o.name && data.owner.email === o.email && now - data.owner.at < 3600e3) return;
  data.owner = { ...o, at: now };
}

// Запуски человека за сегодняшние московские сутки (начатые; пропуски не считаются)
function runsToday(uid, now = Date.now()) {
  const from = dayStart(now);
  let n = 0;
  for (const it of itemsOf(uid)) {
    if (it.current?.state === 'running' && it.current.startedAt >= from) n++;
    for (const r of runsOf(uid, it.id)) if (r.startedAt && r.startedAt >= from) n++;
  }
  return n;
}

const queuedCurrent = (fields, now = Date.now()) => ({
  runId: newId(), trigger: 'schedule', slotAt: now, dueAt: now, enqueuedAt: now, state: 'queued', waitReason: null, waitUntil: 0,
  startedAt: null, sessionId: null, promptAt: 0, seenActive: false, woke: false, report: null, attempt: 1, ...fields
});
const manualCurrent = (now = Date.now()) => queuedCurrent({ trigger: 'manual' }, now);

// Новый агент (его создаёт помощник). Проверки и пределы — внутри очереди человека.
async function create(uid, body, { via = 'chat', owner = null, now = Date.now() } = {}) {
  const fields = validate(body);
  return change(uid, (tx) => {
    checkLimits(tx.data.items, fields.schedule);
    let id; do id = newId(); while (tx.item(id));
    const item = {
      id, email: 'off', ...fields, paused: false, pausedReason: null, pausedAt: null, createdAt: now, updatedAt: now, instructionAt: now,
      createdVia: via, nextSlotAt: nextAfter(fields.schedule, now), seenAt: now, failStreak: 0, lastManualAt: 0, last: null, current: null
    };
    tx.data.items.push(item);
    setOwner(tx.data, owner, now);
    return item;
  });
}

// Правка агента помощником: любые из name, instruction, schedule, model. → агент после правки и что поменялось
async function update(uid, pid, body, { owner = null, now = Date.now() } = {}) {
  const f = validate(body, { partial: true });
  if (!Object.keys(f).length) throw new AgentError('Нечего менять: передайте name, instruction, schedule, model или email.');
  return change(uid, (tx) => {
    const it = tx.item(pid);
    if (!it) throw new AgentError(NOT_FOUND, 404);
    if (f.schedule) checkLimits(tx.data.items, f.schedule, it.id);
    const changed = [];
    if (f.name !== undefined && f.name !== it.name) { it.name = f.name; changed.push('name'); }
    // Новая задача: следующие запуски видят только отчёты после правки
    if (f.instruction !== undefined && f.instruction !== it.instruction) { it.instruction = f.instruction; it.instructionAt = now; changed.push('instruction'); }
    if (f.model !== undefined && f.model !== it.model) { it.model = f.model; changed.push('model'); }
    if (f.email !== undefined && f.email !== (it.email || 'off')) { it.email = f.email; changed.push('email'); }
    if (f.schedule && JSON.stringify(f.schedule) !== JSON.stringify(it.schedule)) {
      it.schedule = f.schedule; it.nextSlotAt = nextAfter(f.schedule, now); changed.push('schedule');
    }
    it.updatedAt = now;
    setOwner(tx.data, owner, now);
    return { item: it, changed };
  });
}

// Отчёты на почту со страницы: off / important / all. → агент после правки
function setEmail(uid, pid, email, { now = Date.now() } = {}) {
  if (!EMAIL.has(email)) throw new AgentError('Отчёты на почту: off, important или all.');
  return change(uid, (tx) => {
    const it = tx.item(pid);
    if (!it) throw new AgentError(NOT_FOUND, 404);
    if ((it.email || 'off') !== email) Object.assign(it, { email, updatedAt: now });
    return it;
  });
}

// Пауза и возобновление (страница и помощник). Пауза снимает запуск из очереди, идущий доходит до конца;
// возобновление обнуляет счёт неудач и пересчитывает следующий запуск. → агент после правки
function setPaused(uid, pid, paused, { owner = null, now = Date.now() } = {}) {
  return change(uid, (tx) => {
    const it = tx.item(pid);
    if (!it) throw new AgentError(NOT_FOUND, 404);
    if (paused && !it.paused) {
      Object.assign(it, { paused: true, pausedReason: 'user', pausedAt: now, updatedAt: now });
      if (it.current?.state === 'queued') it.current = null;
    } else if (!paused && it.paused) {
      Object.assign(it, { paused: false, pausedReason: null, pausedAt: null, failStreak: 0, nextSlotAt: nextAfter(it.schedule, now), updatedAt: now });
    }
    setOwner(tx.data, owner, now);
    return it;
  });
}

// Записать итог запуска в tx: запись о запуске, затем current, last, счёт неудач и автопауза. Повторный вызов ничего не меняет.
function finishInTx(tx, pid, rec, now = Date.now()) {
  const item = tx.item(pid);
  if (!item) return null;
  const runs = tx.runs(pid);
  const known = runs.some(r => r.id === rec.id);
  if (!known) runs.unshift(rec);
  if (item.current?.runId === rec.id) item.current = null;
  return known ? item : applyResult(item, rec, now);
}

// Итог записанного запуска в самом агенте: last, счёт неудач, автопауза. Один раз на запуск: его зовут, только когда
// запись о запуске появилась (finishInTx) или когда шлюз упал между записью запусков и списка агентов (recover).
function applyResult(item, rec, now = Date.now()) {
  if (REPORT.has(rec.status)) {
    item.last = { runId: rec.id, status: rec.status, headline: rec.headline, finishedAt: rec.finishedAt };
    if (rec.status === 'failed') { if (COUNTED.has(rec.reason)) item.failStreak = (item.failStreak || 0) + 1; } else item.failStreak = 0;
  }
  item.updatedAt = now;
  if (!item.paused && item.failStreak >= P.failPause) Object.assign(item, { paused: true, pausedReason: 'failures', pausedAt: now });
  return item;
}

// ─── Как это видит страница ─────────────────────────────────────────────────
function currentView(c) {
  if (!c) return null;
  const queued = c.state === 'queued';
  return {
    runId: c.runId, state: c.state, trigger: c.trigger,
    since: queued ? c.enqueuedAt : c.startedAt,
    waitReason: queued ? c.waitReason || null : null,
    waitUntil: queued ? (c.waitReason === 'model' && c.waitUntil ? c.waitUntil : c.enqueuedAt + P.waitMaxMin * 60000) : 0
  };
}

const unreadOf = (it) => !!((it.last && it.last.status !== 'ok' && it.last.finishedAt > it.seenAt)
  || (it.paused && it.pausedReason === 'failures' && it.pausedAt > it.seenAt));

function itemView(it) {
  const manualReadyAt = it.lastManualAt ? it.lastManualAt + MANUAL_COOLDOWN_MS : 0;
  return {
    id: it.id, name: it.name, instruction: it.instruction, schedule: it.schedule, scheduleText: scheduleText(it.schedule), model: it.model,
    email: it.email || 'off',
    paused: !!it.paused, pausedReason: it.pausedReason || null, pausedAt: it.pausedAt || null,
    state: it.current ? it.current.state : it.paused ? 'paused' : it.last ? it.last.status : 'never',
    unread: unreadOf(it),
    current: currentView(it.current),
    last: it.last ? { runId: it.last.runId, status: it.last.status, headline: it.last.headline, finishedAt: it.last.finishedAt } : null,
    nextRunAt: it.paused ? null : it.nextSlotAt ?? null,
    manualReadyAt: manualReadyAt > Date.now() ? manualReadyAt : 0,
    createdAt: it.createdAt, updatedAt: it.updatedAt
  };
}

function runView(r) {
  return {
    id: r.id, trigger: r.trigger, slotAt: r.slotAt ?? null, startedAt: r.startedAt ?? null, finishedAt: r.finishedAt,
    status: r.status, headline: r.headline || '', summary: r.summary || '', needs: r.needs || null,
    reason: r.reason || null, reasonText: r.reasonText || null, model: r.model,
    canDiscuss: !!r.summary || (!!r.sessionId && !r.sessionDeletedAt),
    discussed: !!r.discussedAt && !r.sessionDeletedAt
  };
}

const limitsView = () => ({ max: P.maxPerUser, hoursMax: P.hoursPerUser, models: allowedModels() });

module.exports = {
  AgentError, NOT_FOUND, MODELS, modelBody, allowedModels, MSK, REPORT, COUNTED, EMAIL, mailWanted, setEmail, HIDDEN_MAX, MANUAL_COOLDOWN_MS, ID_RE,
  nextAfter, lastAtOrBefore, slotsOfDay, jitterOf, scheduleText, validate, cleanSchedule, checkLimits,
  timeOf, stamp, dayShort, dayStart, whenPhrase, reasonInfo, makeRecord, reasonRecord,
  change, create, update, setPaused, finishInTx, applyResult, setOwner, queuedCurrent, manualCurrent, newId,
  uids, itemsOf, itemOf, ownerOf, pendingOf, runsOf, runsToday, isHidden, hiddenOf, hideNow,
  itemView, runView, currentView, unreadOf, limitsView
};
