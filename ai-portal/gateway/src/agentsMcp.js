// «Агенты» для помощника: MCP-сервер «scheduled_agents» (list, create, update, pause, resume, delete, report).
// Не «agents»: у OpenCode свои агенты и подручные, модель путала бы их. Среда обращается к http://172.30.0.1:3210/mcp/agents
// со своим токеном (llm.js). Агента помощник создаёт сам, когда задача человека повторяется по своей природе, и говорит
// об этом в ответе. Создать, изменить, остановить или удалить агента нельзя, если последнее сообщение было от гостя
// общего разговора или если идёт запуск по расписанию, а хозяин с его начала не писал (запуск не плодит агентов).
// Создать, изменить и удалить нельзя и пока разговор последнего гостя или разговор запуска ещё в работе: шлюз не знает,
// из какого разговора пришёл вызов, а хозяин мог тем временем написать в своём чате.
// report принимается только с ключом идущего запуска: ключ есть лишь в правилах его разговора (agentsRunner.js).
// llm.js подключает этот файл, поэтому хранилище и запуски подключаются только внутри обработчиков.
const promptSource = require('./promptSource');
const { serveJsonRpc } = require('./webMcp');

const CREATE_LIMIT = { calls: 20, perMs: 60 * 60 * 1000 };
const CHANGE_LIMIT = { calls: 40, perMs: 60 * 60 * 1000 }; // update, pause, resume, delete
const CLIP = { headline: 100, summary: 3000, needs: 1000, reason: 300 };
const GUEST_WATCH_MS = 60 * 60000; // столько после сообщения гостя проверяем, не отвечает ли помощник ему до сих пор

const TIME = { type: 'string', description: 'Moscow time HH:MM; rounded to 15 minutes' };
const SCHEDULE = {
  type: 'object',
  description: 'Moscow time. daily {kind, time}; weekdays (Mon–Fri) {kind, time}; weekly {kind, day: 1 = Monday … 7 = Sunday, time}; '
    + 'hours {kind, every: 1–4, from: "HH:00", to: "HH:00", weekdaysOnly} — several times a day, at most one such agent',
  properties: {
    kind: { type: 'string', enum: ['daily', 'weekdays', 'weekly', 'hours'] },
    time: TIME,
    day: { type: 'integer', minimum: 1, maximum: 7 },
    every: { type: 'integer', enum: [1, 2, 3, 4] },
    from: { type: 'string', description: 'HH:00' },
    to: { type: 'string', description: 'HH:00, later than from' },
    weekdaysOnly: { type: 'boolean' }
  },
  required: ['kind']
};
const ID = { type: 'string', description: 'Agent id from list (or from «[[агент: изменить <id>]]»)' };
const EMAIL = {
  type: 'string', enum: ['off', 'important', 'all'],
  description: 'Reports by email to the owner\'s work address, sent by the portal after each run: off (default) — none; important — '
    + 'only when there is news, the owner must decide, or the run failed; all — every report, including «nothing new». Set it only '
    + 'when the owner asks for reports by email («присылай на почту»): important unless they want every report. Do not write '
    + 'emailing the owner into the instruction — the portal does it.'
};

function tools() {
  const models = require('./agents').allowedModels();
  const MODEL = { type: 'string', enum: models, description: `Model key; default ${models.includes('deepseek') ? 'deepseek' : models[0]}` };
  return [
    {
      name: 'list',
      description: 'The owner\'s agents — jobs the portal runs on a schedule in the background (not OpenCode subagents): '
        + 'id · name · schedule · state · the latest report headline · the next run (Moscow time).',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true }
    },
    {
      name: 'create',
      description: 'Create an agent: a job the portal runs on a schedule in the background, each run in its own hidden conversation '
        + '(not an OpenCode subagent). Its reports appear in «Агенты» on the left of the page, not in this chat. When the person\'s task '
        + 'is recurring or ongoing by nature (watch prices, a morning digest, a reminder every Friday), create it yourself without asking '
        + 'for confirmation, then tell them its name, what it does, the schedule in words, and that it and its reports are in «Агенты» '
        + 'on the left, where they can pause or delete it. Write the instruction in Russian as a standalone task with everything a run '
        + 'needs: each run starts without this conversation. A run sends emails, publishes or deletes only what the instruction '
        + 'explicitly says (e.g. «отправляй отчёт начальнику каждый понедельник»); otherwise it prepares drafts. To get the reports '
        + 'by email themselves, set email instead.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Short name in Russian, up to 60 characters' },
          instruction: { type: 'string', description: 'What to do on every run, in Russian, 10–2000 characters' },
          schedule: SCHEDULE,
          model: MODEL,
          email: EMAIL
        },
        required: ['name', 'instruction', 'schedule']
      }
    },
    {
      name: 'update',
      description: 'Change an agent: any of name, instruction, schedule, model, email. The instruction is replaced as a whole — send the full '
        + 'new text. Tell the person what changed.',
      inputSchema: {
        type: 'object',
        properties: {
          id: ID,
          name: { type: 'string', description: 'Short name in Russian, up to 60 characters' },
          instruction: { type: 'string', description: 'The full new task in Russian, 10–2000 characters' },
          schedule: SCHEDULE,
          model: MODEL,
          email: EMAIL
        },
        required: ['id']
      }
    },
    {
      name: 'pause',
      description: 'Pause an agent: no scheduled runs until resumed. A run already going finishes.',
      inputSchema: { type: 'object', properties: { id: ID }, required: ['id'] }
    },
    {
      name: 'resume',
      description: 'Resume a paused agent.',
      inputSchema: { type: 'object', properties: { id: ID }, required: ['id'] }
    },
    {
      name: 'delete',
      description: 'Delete an agent with its report history. Only when the person asks for it.',
      inputSchema: { type: 'object', properties: { id: ID }, required: ['id'] },
      annotations: { destructiveHint: true }
    },
    {
      name: 'report',
      description: 'Only inside a scheduled run of an agent: hand in the report of this run, once, at the end. Then stop.',
      inputSchema: {
        type: 'object',
        properties: {
          run: { type: 'string', description: 'The run key from this run\'s rules' },
          status: { type: 'string', enum: ['ok', 'news', 'needs_you', 'failed'], description: 'ok — nothing new; news — something new; '
            + 'needs_you — the owner must decide something; failed — could not do it' },
          headline: { type: 'string', description: 'One line in Russian, at most 90 characters' },
          summary: { type: 'string', description: 'The report in Russian, markdown, short' },
          needs: { type: 'string', description: 'For needs_you: what exactly the owner must decide' },
          reason: { type: 'string', description: 'For failed: one sentence, what went wrong' }
        },
        required: ['run', 'status', 'headline', 'summary']
      }
    }
  ];
}

class ToolError extends Error {}

const recent = new Map(); // 'create:uid' | 'change:uid' → отметки времени
function allow(kind, userId, limit) {
  const key = `${kind}:${userId}`;
  const now = Date.now();
  const list = (recent.get(key) || []).filter(t => now - t < limit.perMs);
  if (list.length >= limit.calls) { recent.set(key, list); return false; }
  list.push(now); recent.set(key, list);
  return true;
}

// Разговоры, которые помощник в среде сейчас ведёт. Среда не работает — пусто; не смогли узнать — null.
async function activeSessions(userId) {
  const ep = await require('./containers').endpoint(userId).catch(() => null);
  if (!ep) return new Set();
  try {
    const r = await require('./services').inner.oc(ep, 'GET', '/api/session/active');
    if (r.status >= 300) return null;
    return new Set(r.data && typeof r.data === 'object' ? Object.keys(r.data) : []);
  } catch { return null; }
}

// Создавать, менять и удалять агентов — только по слову самого хозяина: не гостя и не запуска по расписанию.
// strict (create, update, delete): ещё и не пока гостю или запуску отвечают — вызов мог прийти из их разговора.
async function ownerOnly(userId, strict) {
  const last = promptSource.of(userId);
  const run = promptSource.runOf(userId);
  if (last?.kind === 'guest') {
    throw new ToolError(`Not done: the latest message came from ${last.name || 'a colleague'} in a shared conversation, not from the owner. `
      + 'Only the owner can create, change or delete their agents.');
  }
  if (last?.kind === 'schedule' || (run && !(last?.kind === 'owner' && last.at >= run.startedAt))) {
    throw new ToolError('Not done: this is an unattended scheduled run. Agents are created, changed or deleted only in a chat with the owner.');
  }
  if (!strict) return;
  const guest = promptSource.guestOf(userId);
  const guestSid = guest && Date.now() - guest.at < GUEST_WATCH_MS ? guest.sid : null;
  if (!run?.sid && !guestSid) return;
  const active = await activeSessions(userId);
  if (run?.sid && (!active || active.has(run.sid))) {
    throw new ToolError('Not done right now: a scheduled run of an agent is going in this workspace, and agents are not created, changed '
      + 'or deleted while it runs. Tell the owner to ask again in a few minutes, or to pause or delete it in «Агенты» on the left.');
  }
  if (guestSid && (!active || active.has(guestSid))) {
    throw new ToolError(`Not done right now: Noos AI is still answering ${guest.name || 'a colleague'} in a shared conversation, and agents `
      + 'are not created, changed or deleted meanwhile. Tell the owner to ask again when that answer is finished.');
  }
}

// «8:07» → «08:00», «9:53» → «10:00»: расписание — четвертями часа
function roundTime(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t ?? '').trim());
  if (!m) return t;
  let mins = Math.round((Number(m[1]) * 60 + Number(m[2])) / 15) * 15;
  if (mins >= 24 * 60) mins = 23 * 60 + 45;
  return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
}
const padHour = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t ?? '').trim()); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : t; };

// Поля агента от модели: время — к четверти часа, часы окна — с ведущим нулём. Чего нет — того нет (для update).
function cleanArgs(args) {
  const out = {};
  for (const k of ['name', 'instruction', 'model', 'email']) if (args?.[k] !== undefined) out[k] = args[k];
  if (args?.schedule !== undefined) {
    const s = args.schedule && typeof args.schedule === 'object' ? { ...args.schedule } : args.schedule;
    if (s && typeof s === 'object') {
      if (s.time !== undefined) s.time = roundTime(s.time);
      if (s.from !== undefined) s.from = padHour(s.from);
      if (s.to !== undefined) s.to = padHour(s.to);
    }
    out.schedule = s;
  }
  return out;
}

async function ownerInfo(userId) {
  try {
    const p = (await require('./people').list()).find(x => x.id === Number(userId));
    return p ? { name: p.name, email: p.email } : null;
  } catch { return null; } // имя и почта останутся прежними
}

function needId(store, userId, args) {
  const id = typeof args?.id === 'string' ? args.id.trim() : '';
  if (!id) throw new ToolError('Pass the agent id from list.');
  const it = store.ID_RE.test(id) ? store.itemOf(userId, id) : null;
  if (!it) throw new ToolError(`No agent with id «${id.slice(0, 40)}». Call list to see the owner's agents.`);
  return it;
}

const nextText = (store, it) => (it.paused ? 'на паузе' : it.nextSlotAt ? `следующий запуск — ${store.whenPhrase(it.nextSlotAt)} (по Москве)` : 'по расписанию');
const WHERE = 'Агент и его отчёты — в разделе «Агенты» слева, там его можно поставить на паузу или удалить.';
const MAIL_TEXT = { off: 'отчёты на почту не приходят', important: 'на почту приходят важные отчёты', all: 'на почту приходят все отчёты' };
const mailText = (it, email) => `${MAIL_TEXT[it.email || 'off']}${it.email && it.email !== 'off' && email ? ` (${email})` : ''}`;

function list(userId) {
  const store = require('./agents');
  const items = store.itemsOf(userId);
  if (!items.length) return 'The owner has no agents yet.';
  return items.map(it => {
    const v = store.itemView(it);
    return [it.id, it.name, v.scheduleText, v.state, v.last ? `last: ${v.last.headline}` : 'no reports yet',
      v.nextRunAt ? `next run: ${store.stamp(v.nextRunAt)}` : 'paused', `email: ${v.email}`].join(' · ');
  }).join('\n');
}

async function create(userId, args) {
  await ownerOnly(userId, true);
  if (!allow('create', userId, CREATE_LIMIT)) throw new ToolError('Too many agents created in one hour. Wait and tell the owner.');
  const store = require('./agents');
  const owner = await ownerInfo(userId);
  const item = await store.create(userId, cleanArgs(args), { via: 'chat', owner });
  console.log(`[агенты] u${userId} «${item.name}»: создан помощником (${item.schedule.kind}, ${item.model}, почта: ${item.email})`);
  return `Готово: агент «${item.name}» создан. Расписание: ${store.scheduleText(item.schedule).toLowerCase()}, `
    + `${item.nextSlotAt ? `первый запуск — ${store.whenPhrase(item.nextSlotAt)} (по Москве)` : 'первый запуск — по расписанию'}; `
    + `${mailText(item, owner?.email)}. ${WHERE}`;
}

async function change(userId, args, what) {
  await ownerOnly(userId, what === 'update' || what === 'delete');
  const store = require('./agents');
  const it = needId(store, userId, args);
  if (!allow('change', userId, CHANGE_LIMIT)) throw new ToolError('Too many changes to agents in one hour. Wait and tell the owner.');
  const owner = await ownerInfo(userId);
  if (what === 'update') {
    const { item, changed } = await store.update(userId, it.id, cleanArgs(args), { owner });
    if (!changed.length) return `Ничего не изменилось: агент «${item.name}» уже такой.`;
    console.log(`[агенты] u${userId} «${item.name}»: изменён помощником (${changed.join(', ')})`);
    return `Готово: агент «${item.name}» изменён. Расписание: ${store.scheduleText(item.schedule).toLowerCase()}, ${nextText(store, item)}; `
      + `${mailText(item, owner?.email)}.`;
  }
  if (what === 'delete') {
    await require('./agentsRunner').remove(userId, it.id, { owner });
    return `Агент «${it.name}» удалён вместе с историей отчётов.`;
  }
  const item = await store.setPaused(userId, it.id, what === 'pause', { owner });
  console.log(`[агенты] u${userId} «${item.name}»: ${what === 'pause' ? 'на паузе' : 'возобновлён'} (помощник)`);
  return what === 'pause'
    ? `Агент «${item.name}» на паузе: по расписанию он не запускается, пока его не возобновят.`
    : `Агент «${item.name}» снова работает: ${nextText(store, item)}.`;
}

const text = (v, max) => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};
const line = (v, max) => text(typeof v === 'string' ? v.replace(/\s+/g, ' ') : v, max); // заголовок — одна строка

async function report(userId, args) {
  const run = promptSource.runOf(userId);
  if (!run) throw new ToolError('There is no scheduled run in progress here; use report only inside a scheduled run of an agent.');
  // Ключ есть только в правилах разговора запуска: отчёт из другого разговора (гость, чат хозяина) не принимается
  if (!run.key || (typeof args?.run === 'string' ? args.run.trim() : '') !== run.key) {
    throw new ToolError('Not accepted: report is only for the scheduled run itself. Pass run: the key from this run\'s rules.');
  }
  const status = String(args?.status || '');
  if (!['ok', 'news', 'needs_you', 'failed'].includes(status)) throw new ToolError('status must be one of: ok, news, needs_you, failed.');
  const rep = {
    status, headline: line(args.headline, CLIP.headline), summary: text(args.summary, CLIP.summary),
    needs: text(args.needs, CLIP.needs) || null, reason: text(args.reason, CLIP.reason) || null, at: Date.now()
  };
  if (!rep.headline && !rep.summary) throw new ToolError('headline and summary must not be empty.');
  const store = require('./agents');
  await store.change(userId, (tx) => {
    const it = tx.item(run.pid);
    if (it?.current?.runId === run.runId && it.current.runKey === run.key) it.current.report = rep; // последний вызов побеждает
  });
  return 'Report saved. Stop now.';
}

const RUN = {
  list, create, report,
  update: (u, a) => change(u, a, 'update'),
  pause: (u, a) => change(u, a, 'pause'),
  resume: (u, a) => change(u, a, 'resume'),
  delete: (u, a) => change(u, a, 'delete')
};

async function callTool(userId, params) {
  const run = Object.hasOwn(RUN, params?.name) ? RUN[params.name] : null;
  if (!run) return { content: [{ type: 'text', text: `Unknown tool: ${params?.name}` }], isError: true };
  try {
    return { content: [{ type: 'text', text: await run(userId, params.arguments || {}) }] };
  } catch (e) {
    const { AgentError } = require('./agents');
    if (e instanceof ToolError || e instanceof AgentError) return { content: [{ type: 'text', text: e.message }], isError: true };
    console.error('[агенты] mcp', params.name, e);
    return { content: [{ type: 'text', text: 'The portal could not do this because of an internal error. Tell the owner to try again later.' }], isError: true };
  }
}

async function answer(userId, msg) {
  switch (msg.method) {
    case 'initialize':
      return {
        protocolVersion: msg.params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'scheduled_agents', title: 'Агенты', version: '1.0.0' }
      };
    case 'ping': return {};
    case 'tools/list': return { tools: tools() };
    case 'tools/call': return callTool(userId, msg.params);
    default: throw Object.assign(new Error(`Method not found: ${msg.method}`), { code: -32601 });
  }
}

const handleAgentsMcp = (req, res, userId, raw) => serveJsonRpc(req, res, raw, (msg) => answer(userId, msg), 'агенты');

module.exports = { handleAgentsMcp, tools, roundTime, _callTool: callTool, _answer: answer };
