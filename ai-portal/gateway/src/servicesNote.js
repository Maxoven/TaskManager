// «Что подключено сейчас» — часть инструкции помощника, которую шлюз ведёт сам.
// Постоянная инструкция (portal.md) называет инструменты, но не знает, что есть у этого человека
// в эту минуту: почту подключают и отключают, навык «Сайты» включает администратор, сервисы человек добавляет сам.
// Список — штатная запись инструкций OpenCode у разговора (PUT /api/experimental/session/:id/instructions/entries/
// portal.connected): модель видит его в инструкции блоком <context key="portal.connected">, а изменение получает на
// следующем шаге короткой пометкой, не трогая начало разговора (кэш у поставщика модели не сбрасывается).
// Перед каждым сообщением (guestRoutes.js → attach) шлюз ставит разговору текущий список, если тот в разговоре другой.
// Раз в 20 секунд сверяем работающие среды; изменился список — сразу обновляем его в разговорах, которые сейчас отвечают.
// Подручные помощника (дочерние разговоры OpenCode) этого списка не видят: инструменты у них те же.
// На список попадает только подключённое: пока человек входит в новый сервис, он не меняется.
const config = require('./config');
const containers = require('./containers');
const services = require('./services');
const access = require('./sitesAccess');
const { taskmanagerTools } = require('./taskmanagerMcp');

const KEY = 'portal.connected';
const EVERY_MS = 20000;
const MAIL_TTL_MS = 60000;            // как часто спрашиваем у Task Manager, есть ли у человека инструменты почты

const { oc, mcpList, readJson, signedIn, BUILTIN, CATALOG_BY_ID, NAMES_FILE } = services.inner;
const entryPath = (sid) => `/api/experimental/session/${encodeURIComponent(sid)}/instructions/entries`;
const one = (s, max = 120) => String(s || '').replace(/[\s`]+/g, ' ').trim().slice(0, max);
const when = (iso) => new Date(iso).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

// Текст страницы. mcp — список сервисов OpenCode ({ name, status: { status } }), names — названия сервисов, добавленных вручную,
// sites — сайты, разрешённые человеку ([{ id, until }]), mail — true / false / null (не узнали).
function build({ mcp, names = {}, sites = [], mail = null }) {
  const on = (name) => mcp.find(s => s.name === name)?.status?.status === 'connected';
  const yes = []; const no = [];

  if (on('taskmanager')) {
    yes.push('`taskmanager` — Task Manager under the user\'s own account: teams, projects, tasks, inbox, files.');
    if (mail === true) yes.push('`mail_…` tools inside `taskmanager` — their work mail.');
    else if (mail === false) no.push('Work mail — the user connects it: «Сервисы» → «Рабочая почта».');
  } else {
    no.push('Task Manager and work mail are not answering right now.');
  }
  if (on('web')) yes.push('`web` — internet search.');
  else no.push('Internet search (`web`) is not answering right now.');
  if (on('browser')) yes.push('`browser` — the cloud browser shown on «Экран Noos AI».');
  else no.push('The cloud browser is not answering right now.');

  if (sites.length && on('sites')) {
    yes.push(`\`sites\` — the team's websites, live folders in /sites/ (edit them directly; versions, rollback, restart): ${
      sites.map(s => s.until ? `${one(s.id)} (until ${when(s.until)} Moscow time)` : one(s.id)).join(', ')}.`);
  } else {
    no.push('Editing the team\'s websites — only the administrator (Максим) switches it on.');
  }
  if (on('scheduled_agents')) yes.push('`scheduled_agents` — the owner\'s agents that run on a schedule: list, create, update, pause, resume, delete.');

  if (on('images') && config.images.key) yes.push('`images` — draw a picture, change a photo, make a short GIF animation (no real video).');

  for (const s of mcp) {
    const known = CATALOG_BY_ID.get(s.name);
    if (known?.google && s.status?.status === 'needs_auth') no.push(`${known.name} — added, but the user has not signed in yet: «Сервисы» → «Войти».`);
    if (BUILTIN.has(s.name) || s.status?.status !== 'connected') continue;
    yes.push(`\`${s.name}\` — ${known ? `${known.name}: ${known.about}` : `«${one(names[s.name]?.name || s.name, 60)}», added by the user`}.`);
  }
  no.push('Other services — the user adds them with the «Сервисы» button.');

  return [
    '## What is connected right now',
    '',
    'The portal keeps this list current.',
    '',
    'Connected:',
    ...yes.map(l => `- ${l}`),
    '',
    'Not connected:',
    ...no.map(l => `- ${l}`),
    ''
  ].join('\n');
}

const state = new Map(); // человек → { text: текущий список, sent: Map(разговор → что в нём стоит), mail, mailAt }
let busy = false;

async function mailOf(id, st) {
  if (st.mailAt && Date.now() - st.mailAt < MAIL_TTL_MS) return st.mail;
  const tools = await taskmanagerTools(id).catch(() => null);
  st.mail = tools ? tools.some(n => n.startsWith('mail_')) : null;
  st.mailAt = Date.now();
  return st.mail;
}

const stateOf = (id) => {
  if (!state.has(id)) state.set(id, { sent: new Map() });
  return state.get(id);
};

// Поставить разговору текущий список, если в нём стоит другой. После перезапуска шлюза сначала спрашиваем, что стоит:
// одинаковое значение не ставим повторно, иначе модель получит пометку «изменилось» без изменений.
async function put(ep, st, sid) {
  if (!st.text || st.sent.get(sid) === st.text) return;
  if (!st.sent.has(sid)) {
    const now = await oc(ep, 'GET', entryPath(sid));
    const have = Array.isArray(now.data) ? now.data.find(e => e.key === KEY)?.value : undefined;
    if (have === st.text) return void st.sent.set(sid, have);
  }
  const r = await oc(ep, 'PUT', `${entryPath(sid)}/${KEY}`, { value: st.text });
  if (r.status >= 300) throw new Error(`запись списка в разговор: ${r.status}`);
  st.sent.set(sid, st.text);
}

async function sync(id) {
  const ep = await containers.endpoint(id);
  if (!ep) return;
  // Сервис Google без сохранённого входа отвечает, но работать не даст (см. services.js, signedIn) — для помощника он не подключён
  const mcp = await Promise.all((await mcpList(ep)).map(async s =>
    CATALOG_BY_ID.get(s.name)?.google && s.status?.status === 'connected' && !(await signedIn(ep, s.integrationID).catch(() => true))
      ? { ...s, status: { status: 'needs_auth' } } : s));
  if (!mcp.length || mcp.some(s => s.status?.status === 'pending')) return; // ещё подключается — решим на следующем круге
  const st = stateOf(id);
  const custom = mcp.some(s => !BUILTIN.has(s.name) && !CATALOG_BY_ID.has(s.name));
  const text = build({
    mcp,
    names: custom ? await readJson(id, NAMES_FILE).catch(() => ({})) : {},
    sites: access.grantsOf(id).map(g => ({ id: g.site, until: g.until })),
    mail: mcp.find(s => s.name === 'taskmanager')?.status?.status === 'connected' ? await mailOf(id, st) : null
  });
  if (text === st.text) return;
  const first = st.text === undefined;
  st.text = text;
  if (!first) console.log(`[services] u${id}: список подключённого обновлён — ${mcp.filter(s => s.status?.status === 'connected').map(s => s.name).join(', ') || 'ничего'}`
    + `${st.mail ? ', почта' : ''}`);
  // Разговоры, которые сейчас отвечают, получают новый список на следующем шаге; остальные — перед следующим сообщением
  const active = await oc(ep, 'GET', '/api/session/active').catch(() => null);
  for (const sid of Object.keys(active?.data || {})) await put(ep, st, sid).catch(e => console.error(`[services] u${id}:`, e.message));
}

// Перед сообщением в разговор: поставить ему текущий список. Сообщение не держим дольше ATTACH_MS — даже если среда
// только запустилась и первая сверка затянулась; тогда список придёт в разговор со следующей сверкой или сообщением.
const ATTACH_MS = 5000;
async function attach(id, sid) {
  id = Number(id);
  const work = (async () => {
    const st = stateOf(id);
    if (st.text === undefined) await sync(id);
    const ep = await containers.endpoint(id);
    if (ep && st.text) await put(ep, st, sid);
  })();
  let timer;
  try {
    await Promise.race([work, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`нет ответа за ${ATTACH_MS / 1000} с`)), ATTACH_MS); })]);
  } catch (e) {
    console.error(`[services] u${id}: список подключённого в разговор:`, e.message);
    work.catch(() => {}); // запоздавшая сверка доделается сама, без необработанной ошибки
  } finally { clearTimeout(timer); }
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const running = new Set(await containers.listRunning());
    for (const id of state.keys()) if (!running.has(id)) state.delete(id);
    for (const id of running) {
      try { await sync(id); } catch (e) {
        if (!/fetch failed|ECONNREFUSED|aborted|timeout/i.test(String(e.message))) console.error(`[services] u${id}:`, e.message);
      }
    }
  } catch (e) {
    console.error('[services] сверка:', e.message);
  } finally { busy = false; }
}

// Почту только что подключили или отключили — не ждём, пока устареет то, что мы о ней помним
function touch(id) {
  const st = state.get(Number(id));
  if (st) st.mailAt = 0;
}

function start() {
  setInterval(tick, EVERY_MS).unref();
}

module.exports = { start, tick, touch, attach, build, KEY };
