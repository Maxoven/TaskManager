// «Что подключено сейчас» — страница инструкции помощника, которую шлюз пишет сам.
// Постоянная инструкция (ultra-code.md) рассказывает, как пользоваться инструментами, но не знает, что есть у этого человека
// в эту минуту: почту подключают и отключают, навык «Сайты» включает администратор, сервисы человек добавляет сам.
// Раз в 20 секунд сверяем работающие среды и, если набор подключённого изменился, переписываем страницу
// ~/.config/opencode/portal-connected.md (она стоит в instructions образа). Новые разговоры видят её сразу,
// уже идущие — после перезагрузки настроек OpenCode; её делаем, когда помощник не занят ответом.
// На страницу попадает только подключённое: пока человек входит в новый сервис, она не меняется и вход не сбивается.
const config = require('./config');
const containers = require('./containers');
const services = require('./services');
const access = require('./sitesAccess');
const { taskmanagerTools } = require('./taskmanagerMcp');

const FILE = '/home/user/.config/opencode/portal-connected.md';
const EVERY_MS = 20000;
const MAIL_TTL_MS = 60000;            // как часто спрашиваем у Task Manager, есть ли у человека инструменты почты
const SIGNIN_WAIT_MS = 10 * 60 * 1000; // столько не трогаем настройки, пока какой-то сервис ждёт входа

const { oc, mcpList, writeFile, readJson, BUILTIN, CATALOG_BY_ID, NAMES_FILE } = services.inner;
const one = (s, max = 120) => String(s || '').replace(/[\s`]+/g, ' ').trim().slice(0, max);
const when = (iso) => new Date(iso).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

// Текст страницы. mcp — список сервисов OpenCode ({ name, status: { status } }), names — названия сервисов, добавленных вручную,
// sites — сайты, разрешённые человеку ([{ id, until }]), mail — true / false / null (не узнали).
function build({ mcp, names = {}, sites = [], mail = null }) {
  const on = (name) => mcp.find(s => s.name === name)?.status?.status === 'connected';
  const yes = []; const no = [];

  if (on('taskmanager')) {
    yes.push('Task Manager — the `taskmanager` tools: the user\'s teams, projects, tasks, deadlines, inbox and files, under their own account.');
    if (mail === true) yes.push('Work mail — the tools named `mail_…` among the `taskmanager` tools: search, read, send, reply, attachments.');
    else if (mail === false) no.push('Work mail. The user connects it themselves: the «Сервисы» button at the top of the page → «Рабочая почта». If that line is not there, their address is not a corporate one — they should ask the administrator (Максим).');
    else yes.push('Work mail — only if you see tools named `mail_…` among the `taskmanager` tools. If there are none, mail is not connected: the user connects it with the «Сервисы» button.');
  } else {
    no.push('Task Manager and work mail are not answering right now. Say so plainly and suggest trying again in a few minutes; do not look for another way in.');
  }
  if (on('web')) yes.push('Internet — the `web` tools: `web.search` and `web.read`.');
  else no.push('Internet search (`web` tools) is not answering right now; use the cloud browser instead.');
  if (on('browser')) yes.push('Cloud browser — the `browser` tools; the user watches it in the «Экран Noos AI» panel.');
  else no.push('The cloud browser is not answering right now.');

  if (sites.length && on('sites')) {
    yes.push(`Editing and publishing the team's websites — the \`sites\` tools. Sites this person may edit: ${
      sites.map(s => s.until ? `${one(s.id)} (until ${when(s.until)} Moscow time)` : one(s.id)).join(', ')}. Start with \`sites.list\`.`);
  } else {
    no.push('Editing websites (vakulenko.club, ecosana.club and other team sites). Only the administrator (Максим) switches it on, person by person; '
      + 'the user cannot connect it and neither can you. Do not try to change a site through the browser or any other way.');
  }

  for (const s of mcp) {
    if (BUILTIN.has(s.name) || s.status?.status !== 'connected') continue;
    const known = CATALOG_BY_ID.get(s.name);
    yes.push(known
      ? `${known.name} — the \`${s.name}\` tools: ${known.about}.`
      : `«${one(names[s.name]?.name || s.name, 60)}» — the \`${s.name}\` tools; a service the user added themselves.`);
  }
  no.push('Any other service (a calendar, a CRM, a design tool, a company system…). The user adds it with the «Сервисы» button at the top of the page; '
    + 'after that its tools appear for you by themselves.');

  return [
    '## What is connected right now',
    '',
    'The portal rewrites this page by itself whenever something is connected or disconnected. It is the current state: trust it over',
    'earlier messages in the conversation and over your own guesses. If the user says they have just connected something and it is not',
    'here yet, look at your tools once more before answering.',
    '',
    'Connected:',
    ...yes.map(l => `- ${l}`),
    '',
    'Not connected:',
    ...no.map(l => `- ${l}`),
    '',
    'When a request needs something from «Not connected», do not hunt for workarounds: say in one or two plain sentences that it is',
    'not connected and how to get it connected.',
    ''
  ].join('\n');
}

const state = new Map(); // человек → { text: что лежит в среде, dirty: с какого времени ждём перезагрузки настроек, mail, mailAt }
let busy = false;

async function mailOf(id, st) {
  if (st.mailAt && Date.now() - st.mailAt < MAIL_TTL_MS) return st.mail;
  const tools = await taskmanagerTools(id).catch(() => null);
  st.mail = tools ? tools.some(n => n.startsWith('mail_')) : null;
  st.mailAt = Date.now();
  return st.mail;
}

async function sync(id) {
  const ep = await containers.endpoint(id);
  if (!ep) return;
  const mcp = await mcpList(ep);
  if (!mcp.length || mcp.some(s => s.status?.status === 'pending')) return; // ещё подключается — решим на следующем круге
  const st = state.get(id) || {};
  state.set(id, st);
  const custom = mcp.some(s => !BUILTIN.has(s.name) && !CATALOG_BY_ID.has(s.name));
  const text = build({
    mcp,
    names: custom ? await readJson(id, NAMES_FILE).catch(() => ({})) : {},
    sites: access.grantsOf(id).map(g => ({ id: g.site, until: g.until })),
    mail: mcp.find(s => s.name === 'taskmanager')?.status?.status === 'connected' ? await mailOf(id, st) : null
  });
  if (st.text === undefined) {
    const now = await containers.exec(id, ['cat', FILE]).catch(() => null);
    st.text = now && now.code === 0 ? now.stdout : '';
  }
  if (text !== st.text) {
    await writeFile(ep, FILE, text);
    st.text = text;
    st.dirty = st.dirty || Date.now();
    console.log(`[services] u${id}: список подключённого обновлён — ${mcp.filter(s => s.status?.status === 'connected').map(s => s.name).join(', ') || 'ничего'}`
      + `${st.mail ? ', почта' : ''}`);
  }
  if (!st.dirty) return;
  // Идущие разговоры держат прежнюю инструкцию до перезагрузки настроек. Не делаем её посреди ответа и посреди входа в сервис.
  const active = await oc(ep, 'GET', '/api/session/active').catch(() => null);
  if (!active || (active.data && Object.keys(active.data).length)) return;
  if (mcp.some(s => s.status?.status === 'needs_auth') && Date.now() - st.dirty < SIGNIN_WAIT_MS) return;
  await oc(ep, 'POST', '/api/location/reload');
  st.dirty = 0;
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

module.exports = { start, tick, touch, build, FILE };
