// Экран «Noos AI»: простой чат поверх OpenCode. Ни моделей, ни терминала, ни настроек — человек пишет задачу
// обычными словами, видит ответ, шаги работы простым языком, экран облачного браузера и свои файлы.
import { renderMarkdown } from './md.js';

const $ = (id) => document.getElementById(id);
const WORKSPACE = '/home/user/workspace';
const UPLOAD_DIR = 'Мои файлы';
const ATTACH_HEAD = 'К сообщению приложены файлы (лежат в рабочей папке):';

// ─── Иконки (набор Task Manager) ────────────────────────────────────────────
const ICONS = {
  sparkles: '<path d="M10 4l1.6 4.4L16 10l-4.4 1.6L10 16l-1.6-4.4L4 10l4.4-1.6z"/><path d="M18 14l.8 2.2L21 17l-2.2.8L18 20l-.8-2.2L15 17l2.2-.8z"/>',
  send: '<path d="M4.5 12L20 4.5l-5 15.5-3.2-6.3zM11.8 13.7L20 4.5"/>',
  paperclip: '<path d="M20 11.5l-7.8 7.8a5 5 0 0 1-7-7l8.3-8.3a3.3 3.3 0 0 1 4.7 4.7l-8.2 8.2a1.7 1.7 0 0 1-2.4-2.4l7.4-7.4"/>',
  file: '<path d="M6.5 3.5h7L18 8v11a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M13.5 3.5V8H18"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14"/>',
  upload: '<path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 19.5h14"/>',
  screen: '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M8.5 20h7M12 16.5V20"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12M10 11v5.5M14 11v5.5"/>',
  logout: '<path d="M10 4.5H6.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2H10M15 8l4 4-4 4M19 12H9.5"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.2v.2"/>',
  mic: '<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  share: '<circle cx="6.5" cy="12" r="2.5"/><circle cx="17.5" cy="6" r="2.5"/><circle cx="17.5" cy="18" r="2.5"/><path d="M8.7 10.8l6.6-3.6M8.7 13.2l6.6 3.6"/>',
  grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
  expand: '<path d="M14.5 4.5h5v5M19.5 4.5l-6 6M9.5 19.5h-5v-5M4.5 19.5l6-6"/>',
  collapse: '<path d="M19 10h-5V5M14 10l5.5-5.5M5 14h5v5M10 14l-5.5 5.5"/>',
  back: '<path d="M10.5 6l-6 6 6 6M4.5 12h15"/>'
};
const icon = (name, size = 16) =>
  `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'html') node.innerHTML = v;
    else if (k === 'on') for (const [evt, fn] of Object.entries(v)) node.addEventListener(evt, fn);
    else if (k === 'attrs') for (const [a, val] of Object.entries(v)) node.setAttribute(a, val);
    else node[k] = v;
  }
  node.append(...children.filter(c => c !== null && c !== undefined));
  return node;
}

// ─── Модели ─────────────────────────────────────────────────────────────────
// Человек выбирает, кто отвечает ему в разговоре; первая в списке — та, что стоит, пока он не выбрал сам.
// Подручные помощника всегда работают на DeepSeek. was — прежние имена модели: по ним узнаём старые разговоры.
const MODELS = [
  { key: 'deepseek', id: 'deepseek-flash', providerID: 'portal-deepseek', name: 'DeepSeek Flash', short: 'DeepSeek', hint: 'Быстрый. Для повседневных задач' },
  { key: 'glm', id: 'glm-5.4', providerID: 'portal-glm', name: 'GLM-5.4', was: ['glm-5.3'], short: 'GLM', hint: 'Умнее. Для сложных задач и документов' },
  { key: 'giga', id: 'GigaChat-3-Ultra', providerID: 'portal-giga', name: 'GigaChat 3 Ultra', short: 'GigaChat', hint: 'Хорошо работает с русским языком. Умеет рисовать картинки' }
];
const modelByKey = (key) => MODELS.find(m => m.key === key) || MODELS[0];
const modelOfSession = (s) => MODELS.find(m => m.providerID === s?.model?.providerID && (m.id === s?.model?.id || m.was?.includes(s?.model?.id)));
function savedModel() {
  try { return modelByKey(localStorage.getItem('aip_model')).key; } catch { return MODELS[0].key; }
}
// «Глубокое размышление» — штатные уровни размышлений OpenCode (варианты модели): обычно разговор идёт на low,
// переключатель ставит high. Уровень хранится у каждого разговора вместе с моделью; новый разговор начинается на low.
// У GigaChat переключателя нет: уровней размышлений у него нет.
const EFFORT = { normal: 'low', deep: 'high' };
const canDeep = (model) => model.key !== 'giga';
const isDeep = (session) => session?.model?.variant === EFFORT.deep;

// ─── Состояние ──────────────────────────────────────────────────────────────
const state = {
  me: null,
  sessions: [],
  currentId: null,
  messages: [],
  busy: false,
  status: '',
  pendingUser: null,        // сообщение, которое уже отправили, но сервер ещё не вернул
  live: { msgId: null, texts: new Map() },
  toolNames: new Map(),     // id вызова → имя инструмента (для подписи шага до завершения)
  asks: [],
  limitedModels: new Map(), // ключ модели → когда снимется лимит запросов тарифа (мс, 0 — неизвестно)
  emptyModels: new Set(),   // ключи моделей, у которых закончился оплаченный запас
  attachments: [],
  expanded: new Set(),
  // max — развёрнута на всю ширину; width — ширина, выбранная человеком (0 — обычная); unread — помощник закончил, пока переписку не было видно
  panel: { open: false, tab: 'screen', autoOpened: false, max: false, width: 0, unread: false },
  filesDir: '',
  filesView: 'talk',        // панель «Файлы» в своём разговоре: 'talk' — файлы этого разговора, 'all' — вся рабочая папка
  shares: { mine: [], inbox: [] }, // чем делюсь я и чем поделились со мной
  people: [],               // люди портала — с кем можно поделиться
  // Открыт чужой разговор: { id, title, ownerName, updatedAt, canWrite, sessionId, live }.
  // canWrite — автор разрешил в нём писать; live — он открыт вживую из рабочего места автора (см. «Чужой разговор вживую»)
  shared: null,
  asleep: false,            // рабочее место уснуло от простоя; разбудит первое действие человека
  model: savedModel(),     // выбранная модель; у открытого разговора — та, что в нём
  deep: false              // «Глубокое размышление» в открытом разговоре
};

// ─── Запросы ────────────────────────────────────────────────────────────────
let toastTimer;
function toast(text) {
  document.querySelector('.toast')?.remove();
  clearTimeout(toastTimer);
  const node = el('div', { className: 'toast', textContent: text, attrs: { role: 'status' } });
  document.body.append(node);
  toastTimer = setTimeout(() => node.remove(), 4500);
}

const toLogin = () => { location.href = '/login'; };

// ─── Чужой разговор вживую ──────────────────────────────────────────────────
// Разговор, в котором автор разрешил писать, живёт в его рабочем месте. Пока человек в нём работает, запросы страницы —
// сообщения, события, экран помощника, файлы — идут туда, а не в своё рабочее место. Шлюз пускает только в этот разговор.
const guest = () => !!state.shared?.live;
const canWriteShared = () => !!(state.shared?.canWrite && state.shared.sessionId); // право есть и разговор уже загрузился
const sharedBase = () => `/api/shared/${state.shared.id}`;
const ocBase = () => (guest() ? `${sharedBase()}/oc` : '/api/oc');
const screenBase = () => (guest() ? `/shared-screen/${state.shared.id}` : '/screen');

// Подготовить рабочее место: своё или (own = false) автора чужого разговора
async function start(own = !guest()) {
  // Заголовок говорит шлюзу, что это действие человека: фоновые запросы уснувшее рабочее место не будят
  const r = await fetch(own ? '/api/start' : `${sharedBase()}/start`, { method: 'POST', headers: { 'X-Portal-Wake': 'user' } });
  if (r.status === 401) { toLogin(); throw new Error('Нужно войти'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Не получилось запустить Noos AI.');
}

// ─── Присутствие человека ───────────────────────────────────────────────────
// Рабочее место засыпает через полчаса простоя и освобождает память. Открытая вкладка сама его не будит и не держит:
// будит только действие человека (нажатие, клавиша), а «не спать» просим, пока он что-то делает на странице.
let lastAction = Date.now();  // нажатие или клавиша
let lastSeen = Date.now();    // любое движение на странице
let screenPaused = false;     // экран помощника отключён, пока человека нет
const ACTION_MS = 20000, PRESENT_MS = 5 * 60000;
const isPresent = () => !document.hidden && Date.now() - lastSeen < PRESENT_MS;

function onAction() {
  lastAction = lastSeen = Date.now();
  if (state.asleep) wake().catch((e) => toast(e.message));
  else if (screenPaused) { screenPaused = false; connectScreen(); }
}

// Рабочее место уснуло — будим один раз для всех ждущих запросов
let waking = null;
function wake() {
  if (!waking) {
    toast('Продолжаем с того же места…');
    waking = start().finally(() => { waking = null; });
    waking.then(() => {
      state.asleep = false; screenPaused = false;
      connectEvents();
      if (state.currentId) scheduleRefetch(0);
      connectScreen();
    }, () => {});
  }
  return waking;
}

// Запрос наткнулся на уснувшее рабочее место. Если человек только что что-то сделал — будим; фоновый запрос оставляет его спать.
function onAsleep() {
  if (Date.now() - lastAction < ACTION_MS) return wake();
  // Уснуло рабочее место автора чужого разговора — возвращаемся к копии; оно проснётся, когда человек снова напишет
  if (guest()) { dropLive(); return Promise.reject(new Error('Noos AI спит')); }
  state.asleep = true;
  events?.close();
  disconnectScreen();
  return Promise.reject(new Error('Noos AI спит'));
}

// own — запрос к своему рабочему месту, даже когда открыт чужой разговор (список своих разговоров)
async function oc(path, { method = 'GET', body, raw, full, own } = {}, retried = false) {
  const r = await fetch(`${own ? '/api/oc' : ocBase()}${path}`, {
    method,
    headers: body && !raw ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? (raw ? body : JSON.stringify(body)) : undefined
  });
  if (r.status === 401) { toLogin(); throw new Error('Нужно войти'); }
  if (r.status === 409 && !retried) {
    // Своё рабочее место уснуло, пока человек работал в чужом: будим его только по действию человека
    if (own && guest()) { if (Date.now() - lastAction >= ACTION_MS) throw new Error('Noos AI спит'); await start(true); }
    else await onAsleep();
    return oc(path, { method, body, raw, full, own }, true);
  }
  if (!r.ok) throw new Error(`Ошибка ${r.status}`);
  if (r.status === 204) return null;
  const data = await r.json().catch(() => null);
  return !full && data && typeof data === 'object' && 'data' in data ? data.data : data;
}

// Запрос к API шлюза (сервисы, «поделиться»): ошибку отдаём готовой фразой для человека
async function api(path, { method = 'GET', body } = {}, retried = false) {
  const r = await fetch(path, {
    method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined
  });
  if (r.status === 401) { toLogin(); throw new Error('Нужно войти'); }
  // 409 здесь — всегда про своё рабочее место (сервисы, «поделиться»), даже когда открыт чужой разговор
  if (r.status === 409 && !retried) { if (guest()) await start(true); else await onAsleep(); return api(path, { method, body }, true); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Не получилось. Попробуйте ещё раз.');
  return data;
}

// ─── Подписи шагов простым языком ───────────────────────────────────────────
const host = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
const base = (p) => String(p || '').split('/').filter(Boolean).pop() || '';

const searchLabel = (query) => (query ? `Ищу в интернете: «${String(query).slice(0, 80)}»` : 'Ищу в интернете');
const pageLabel = (url) => (host(url) ? `Читаю страницу ${host(url)}` : 'Читаю страницу в интернете');

// Навык «Сайты»: правка сайтов на сервере (сами файлы помощник правит напрямую, здесь — версии и перезапуск)
function siteLabel(tool, site) {
  const name = String(site || '').replace(/-program$/, '');
  const of = name ? ` ${name}` : '';
  if (/\.rollback$/.test(tool)) return `Возвращаю прежнюю версию сайта${of}`;
  if (/\.restart$/.test(tool)) return `Перезапускаю программу сайта${of}`;
  if (/\.history$/.test(tool)) return `Смотрю версии сайта${of}`;
  return 'Работаю с сайтом';
}

function serviceCallLabel(call) {
  const tool = String(call?.tool || '');
  const input = call?.input || {};
  if (tool.startsWith('browser.')) {
    const url = input.url || input.href;
    if (url && host(url)) return `Открываю сайт ${host(url)}`;
    if (/click/.test(tool)) return 'Нажимаю на странице';
    if (/type|fill|select|press/.test(tool)) return 'Заполняю поля на странице';
    if (/snapshot|screenshot|evaluate|console|network/.test(tool)) return 'Читаю страницу';
    return 'Работаю в браузере';
  }
  if (tool === 'web.search') return searchLabel(input.query);
  if (tool === 'web.read') return pageLabel(input.url);
  if (/\.mail_(send|reply|forward)/.test(tool)) return 'Отправляю письмо';
  if (/\.mail_save_draft/.test(tool)) return 'Сохраняю черновик письма';
  if (/\.mail_/.test(tool)) return 'Работаю с почтой';
  if (tool.startsWith('taskmanager.')) return 'Работаю с Task Manager';
  if (tool.startsWith('sites.')) return siteLabel(tool, input.site);
  return 'Пользуюсь подключённым сервисом';
}

// Команда оболочки простыми словами — по тому, с чем она работает. Сайты команда правит прямо в /sites/<сайт>.
const WRITES_RE = /\bsed\s+-i|(^|[^0-9&])>{1,2}\s*(?!\/dev\/null)[^&|\s]|\btee\b|\b(cp|mv|rm|mkdir|touch|patch|unzip|tar)\b|write_text|\.write\(|writeFileSync|open\([^)]*['"][wa]/;
function shellLabel(command = '', workdir = '') {
  const cmd = String(command || '');
  const site = /\/sites\/([A-Za-z0-9._-]+)/.exec(`${workdir || ''} ${cmd}`)?.[1];
  if (site) return WRITES_RE.test(cmd) ? `Правлю сайт ${site}` : `Смотрю сайт ${site}`;
  const url = /https?:\/\/[^\s"'`)]+/.exec(cmd)?.[0];
  if (/\b(curl|wget)\b/.test(cmd) && url && host(url)) return `Проверяю сайт ${host(url)}`;
  if (/\b(pip3?|npm|npx|apt(-get)?)\s+(install|i)\b/.test(cmd)) return 'Устанавливаю нужное';
  if (/\b(python3?|node)\b/.test(cmd)) return 'Обрабатываю данные';
  if (/^\s*(cd\s+\S+\s*&&\s*)?(ls|find|cat|head|tail|grep|rg|wc|stat|du|tree|file|diff)\b/.test(cmd)) return 'Смотрю файлы';
  return 'Выполняю команду';
}

function stepLabel(name, input = {}, metadata = {}) {
  switch (name) {
    case 'execute': {
      const calls = (metadata.toolCalls || []).filter(c => c.tool !== 'search' && c.tool !== 'describe');
      if (calls.length) return serviceCallLabel(calls[calls.length - 1]);
      const code = String(input.code || '');
      const url = /https?:\/\/[^\s"'`)]+/.exec(code)?.[0];
      if (/browser\./.test(code)) return url && host(url) ? `Открываю сайт ${host(url)}` : 'Работаю в браузере';
      if (/\bweb\.search\b/.test(code)) return 'Ищу в интернете';
      if (/\bweb\.read\b/.test(code)) return pageLabel(url);
      if (/mail_/.test(code)) return 'Работаю с почтой';
      if (/taskmanager\./.test(code)) return 'Работаю с Task Manager';
      if (/\bsites\.rollback\b/.test(code)) return 'Возвращаю прежнюю версию сайта';
      if (/\bsites\./.test(code)) return 'Работаю с сайтом';
      return 'Пользуюсь подключённым сервисом';
    }
    case 'shell': return shellLabel(input.command, input.workdir);
    case 'read': return base(input.path || input.filePath) ? `Читаю файл «${base(input.path || input.filePath)}»` : 'Читаю файл';
    case 'write': case 'edit': case 'patch': {
      const name = base(input.path || input.filePath);
      // Служебные файлы (скрипты, черновики) человеку называть незачем
      const internal = !name || /\.(py|js|ts|sh|json|ya?ml|toml|log|tmp)$/i.test(name) || String(input.path || input.filePath).includes('/.work/');
      return internal ? 'Готовлю результат' : `Записываю файл «${name}»`;
    }
    case 'glob': case 'grep': case 'list': return 'Ищу в файлах';
    case 'webfetch': return pageLabel(input.url);
    case 'websearch': return searchLabel(input.query);
    case 'subagent': return input.description ? `Поручил подручному: ${String(input.description).slice(0, 90)}` : 'Поручил часть работы подручному';
    case 'todowrite': return 'Составляю план';
    case 'skill': return 'Вспоминаю, как это делается';
    default: return 'Работаю';
  }
}
// Помощник работает с сайтом (а не просто выясняет, какие у него есть инструменты)
const isBrowserStep = (name, input, metadata) => name === 'execute' && (
  (metadata?.toolCalls || []).some(c => String(c.tool).startsWith('browser.')) || /tools\.browser\./.test(String(input?.code || '')));
// Служебный шаг: помощник смотрит список своих инструментов — человеку это знать незачем
const isInternalStep = (name, input, metadata) => name === 'execute' && (
  Array.isArray(metadata?.toolCalls) && metadata.toolCalls.length
    ? metadata.toolCalls.every(c => c.tool === 'search' || c.tool === 'describe')
    : !/tools\.[a-z_]+\./i.test(String(input?.code || '')));

// ─── Список разговоров ──────────────────────────────────────────────────────
const titleOf = (s) => (!s.title || /^new session/i.test(s.title) ? 'Новый разговор' : s.title);

async function loadSessions() {
  try {
    const list = await oc('/session?parentID=null&limit=100', { own: true });
    state.sessions = (Array.isArray(list) ? list : [])
      .filter(s => !s.parentID)
      .sort((a, b) => (b.time?.updated || 0) - (a.time?.updated || 0));
    renderSessions();
  } catch { /* покажем то, что было */ }
}

function renderSessions() {
  // Чужие разговоры, которыми поделились, — отдельным списком сверху
  const inbox = state.shares.inbox;
  $('shared-label').hidden = $('shared-list').hidden = !inbox.length;
  $('shared-list').replaceChildren(...inbox.map(s => el('li', { className: `chat-item${s.id === state.shared?.id ? ' active' : ''}${s.unread ? ' unread' : ''}` },
    el('button', { className: 'chat-item-open chat-item-from-other', type: 'button', title: `${s.title} — ${s.ownerName}`, on: { click: () => openShared(s.id) } },
      el('span', { className: 'chat-item-title', textContent: s.title }),
      el('span', { className: 'chat-item-from', textContent: s.canWrite ? `${s.ownerName} · можно писать` : s.ownerName })),
    s.unread ? el('span', { className: 'unread-dot', title: 'Новое', attrs: { role: 'img', 'aria-label': 'Новое' } }) : null)));

  const list = $('chat-list');
  if (!state.sessions.length) {
    list.replaceChildren(el('li', { className: 'chat-list-empty', textContent: 'Здесь появятся ваши разговоры' }));
    return;
  }
  list.replaceChildren(...state.sessions.map(s => {
    const title = titleOf(s);
    const shared = !!shareOf(s.id);
    return el('li', { className: `chat-item${s.id === state.currentId ? ' active' : ''}${shared ? ' shared' : ''}` },
      el('button', { className: 'chat-item-open', type: 'button', title, on: { click: () => openSession(s.id) } }, el('span', { textContent: title })),
      el('button', {
        className: 'btn-icon chat-item-share', type: 'button', html: icon('share', 15), title: shared ? 'Вы делитесь этим разговором' : 'Поделиться',
        attrs: { 'aria-label': shared ? `Вы делитесь разговором «${title}». Изменить` : `Поделиться разговором «${title}»` }, on: { click: () => openShare(s) }
      }),
      el('button', {
        className: 'btn-icon chat-item-delete', type: 'button', html: icon('trash', 15),
        attrs: { 'aria-label': `Удалить разговор «${title}»` }, on: { click: () => deleteSession(s) }
      }));
  }));
}

async function deleteSession(s) {
  if (!confirm(`Удалить разговор «${titleOf(s)}»? Вернуть его будет нельзя.`)) return;
  try {
    await oc(`/session/${s.id}`, { method: 'DELETE', own: true });
    if (shareOf(s.id)) {
      // Удалённым разговором больше не делимся
      state.shares.mine = state.shares.mine.filter(x => x.sessionId !== s.id);
      api(`/api/shares/session/${s.id}`, { method: 'DELETE' }).catch(() => {});
    }
    if (s.id === state.currentId) newChat();
    await loadSessions();
  } catch { toast('Не получилось удалить. Попробуйте ещё раз.'); }
}

function resetTurn() {
  state.messages = []; state.pendingUser = null; state.asks = []; state.status = '';
  state.live = { msgId: null, texts: new Map() };
  state.toolNames.clear(); state.expanded.clear(); state.panel.autoOpened = false;
}

function newChat() {
  closeShared();
  state.currentId = null; state.busy = false;
  state.model = savedModel(); state.deep = false;
  renderModel();
  resetTurn();
  if (state.panel.open && state.panel.tab === 'files') loadFiles();
  renderSessions(); render(); closeSidebar();
  $('input').focus();
}

async function openSession(id) {
  closeShared();
  state.currentId = id; state.busy = false;
  const session = state.sessions.find(x => x.id === id);
  state.model = (modelOfSession(session) || modelByKey(savedModel())).key;
  state.deep = isDeep(session);
  renderModel();
  resetTurn();
  if (state.panel.open && state.panel.tab === 'files') loadFiles();
  renderSessions(); closeSidebar();
  $('feed-inner').replaceChildren(el('div', { className: 'working' }, el('span', { className: 'spinner' }), el('span', { textContent: 'Открываем разговор…' })));
  try {
    const [, active, asks] = await Promise.all([
      loadMessages(),
      oc('/session/active').catch(() => ({})),
      oc(`/session/${id}/permission`).catch(() => [])
    ]);
    if (state.currentId !== id) return;
    state.busy = !!active?.[id];
    state.asks = Array.isArray(asks) ? asks : [];
    maybeShowScreen();
    // Разговор мог дописаться, пока страница была закрыта, — освежаем копию у получателей
    if (!state.busy) refreshShare(id);
  } catch { toast('Не получилось открыть разговор.'); }
  render(true);
}

// ─── Сообщения ──────────────────────────────────────────────────────────────
async function loadMessages() {
  const id = state.currentId;
  if (!id) return;
  // Сервер отдаёт не больше 200 сообщений за раз — длинный разговор дочитываем страницами
  const list = [];
  let cursor = '';
  for (let page = 0; page < 25; page++) {
    // Курсор уже помнит порядок — вместе с order сервер его не принимает
    const res = await oc(`/session/${id}/message?limit=200&${cursor ? `cursor=${encodeURIComponent(cursor)}` : 'order=asc'}`, { full: true });
    const chunk = Array.isArray(res?.data) ? res.data : [];
    list.push(...chunk);
    cursor = res?.cursor?.next;
    if (!cursor || chunk.length < 200) break;
  }
  if (state.currentId !== id) return;
  state.messages = list;
  // Текст, который шёл «вживую», уже пришёл в сообщении — живую копию убираем
  if (state.live.msgId && state.messages.some(m => m.id === state.live.msgId && (m.content || []).some(p => p.type === 'text'))) {
    for (const [k, v] of state.live.texts) if (v.ended) state.live.texts.delete(k);
  }
  if (state.pendingUser && state.messages.filter(m => m.type === 'user').length > state.pendingUser.count) state.pendingUser = null;
  maybeShowScreen();
}

// Помощник зашёл на сайт — показываем его экран (один раз за ответ; закрытую человеком панель не открываем снова)
function maybeShowScreen() {
  if (state.busy && !state.panel.autoOpened) {
    const tools = state.messages.slice(-6).flatMap(m => (m.content || []).filter(p => p.type === 'tool'));
    const last = tools[tools.length - 1];
    if (last && last.state?.status !== 'completed' && isBrowserStep(last.name, last.state?.input, last.state?.metadata)) {
      state.panel.autoOpened = true;
      openPanel('screen');
    }
  }
}

let refetchTimer;
function scheduleRefetch(delay = 250) {
  clearTimeout(refetchTimer);
  refetchTimer = setTimeout(async () => { try { await loadMessages(); render(); } catch { /* следующий раз */ } }, delay);
}

function splitAttachments(text) {
  const i = String(text || '').indexOf(ATTACH_HEAD);
  if (i < 0) return { text: text || '', files: [] };
  const files = text.slice(i + ATTACH_HEAD.length).split('\n').map(l => l.replace(/^\s*-\s*/, '').trim()).filter(Boolean);
  return { text: text.slice(0, i).trim(), files };
}

// В разговоре, где пишут несколько человек, сообщение гостя начинается с его имени: «[[от: Имя]]» ставит шлюз,
// а помощник по нему понимает, кто к нему обращается. На странице это подпись над репликой; свои реплики — без подписи.
const AUTHOR_RE = /^\[\[от: ([^\]\n|]{1,80})(?: \| [^\]\n]{1,160})?\]\]\n?/; // после имени может идти адрес почты — он для помощника
const markName = (name) => String(name || '').replace(/[\[\]|\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80); // как в шлюзе
function splitAuthor(fullText) {
  const text = String(fullText || '');
  const m = AUTHOR_RE.exec(text);
  const author = m ? m[1] : '';
  const me = markName(state.me?.user?.name || state.me?.user?.email);
  // С именем — того, кто назван (моё имя — значит мои). Без имени: в чужом разговоре — автора разговора, в своём — мои
  const other = author ? (author === me ? '' : author) : (state.shared ? state.shared.ownerName || 'Автор разговора' : '');
  return { other, text: m ? text.slice(m[0].length) : text };
}

// Реплика человека: подпись (если она не моя) и сама реплика. mine — моя, только что отправленная
// Время сообщения: сегодня — «14:05», вчера — «вчера, 14:05», раньше — «10 дек., 14:05» (с годом, если не этот).
// Под сообщением человека — когда отправлено, под последним ответом помощника в обмене — когда закончен.
function stamp(ms) {
  const d = new Date(ms), now = new Date();
  const hm = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return hm;
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return `вчера, ${hm}`;
  const day = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
  return `${day}, ${hm}`;
}
const timeNode = (ms, side) => el('time', {
  className: `message-time message-time-${side}`, textContent: stamp(ms),
  dateTime: new Date(ms).toISOString(), title: new Date(ms).toLocaleString('ru-RU')
});

function userNodes(fullText, mine = false) {
  const { other, text: body } = splitAuthor(fullText);
  const { text, files } = splitAttachments(body);
  const node = el('div', { className: `message message-user${other && !mine ? ' message-other' : ''}` }, text);
  if (files.length) {
    // В копии чужого разговора приложенный файл можно скачать — если он попал в копию
    node.append(el('div', { className: 'file-chips' }, ...files.map(f => (copyFile(f)
      ? el('a', { className: 'file-chip file-chip-link', href: copyHref(f), download: base(f), title: 'Скачать', html: icon('download', 14) }, el('span', { textContent: base(f) }))
      : el('span', { className: 'file-chip', html: icon('file', 14) }, el('span', { textContent: base(f) }))))));
  }
  return other && !mine ? [el('div', { className: 'message-author', textContent: other }), node] : [node];
}

function stepsBlock(steps) {
  const key = steps[0].id;
  const LIMIT = 4;
  const collapsed = steps.length > LIMIT && !state.expanded.has(key);
  const shown = collapsed ? steps.slice(-LIMIT + 1) : steps;
  const block = el('div', { className: 'steps' });
  if (collapsed) {
    block.append(el('button', {
      className: 'steps-more', type: 'button', textContent: `Показать все шаги (${steps.length})`,
      on: { click: () => { state.expanded.add(key); render(); } }
    }));
  }
  for (const s of shown) {
    block.append(el('div', {
      className: `step ${s.status}`,
      html: (s.status === 'running' ? '<span class="spinner" aria-hidden="true"></span>' : icon(s.status === 'failed' ? 'alert' : 'check', 14))
    }, el('span', { textContent: s.label })));
  }
  return block;
}

function buildFeed() {
  const nodes = [];
  let steps = null;
  const flush = () => { if (steps) { nodes.push(stepsBlock(steps)); steps = null; } };

  // Время ответа ставим под последним его текстом, когда обмен закончен: начался следующий вопрос или помощник свободен
  let lastText = -1, answeredAt = 0;
  const endTurn = () => {
    if (lastText >= 0 && answeredAt) nodes.splice(lastText + 1, 0, timeNode(answeredAt, 'assistant'));
    lastText = -1; answeredAt = 0;
  };

  let failures = []; // сообщения о неудаче после последнего вопроса человека
  for (const m of state.messages) {
    if (m.type === 'user') {
      flush();
      endTurn();
      failures = [];
      nodes.push(...userNodes(m.text));
      if (Number(m.time?.created)) nodes.push(timeNode(Number(m.time.created), 'user'));
    } else if (m.type === 'assistant') {
      answeredAt = Number(m.time?.completed || m.time?.created) || answeredAt;
      for (const part of m.content || []) {
        if (part.type === 'text' && part.text?.trim()) {
          flush();
          nodes.push(el('div', { className: 'message message-assistant md', html: renderMarkdown(part.text) }));
          lastText = nodes.length - 1;
        } else if (part.type === 'tool') {
          const st = part.state || {};
          if (isInternalStep(part.name, st.input, st.metadata)) continue;
          let status = st.status === 'completed' ? 'done' : st.status === 'error' ? 'failed' : 'running';
          if (status === 'running' && !state.busy) status = 'done';
          (steps ||= []).push({ id: part.id, label: stepLabel(part.name, st.input, st.metadata), status });
        }
      }
      if (m.finish === 'error' && m.error && m.error.type !== 'aborted') {
        flush();
        nodes.push(failures[failures.push(el('div', { className: 'message-error', textContent: 'Не получилось. Попробуйте ещё раз.' })) - 1]);
      }
    } else if (m.type === 'idle') {
      flush();
      if (m.outcome === 'interrupted') nodes.push(el('div', { className: 'message-note', textContent: 'Остановлено' }));
      else if (m.outcome === 'failed') nodes.push(failures[failures.push(el('div', { className: 'message-error', textContent: 'Не получилось довести до конца. Напишите «продолжай» или попробуйте ещё раз.' })) - 1]);
    }
  }
  flush();
  if (!state.busy) endTurn();
  // Последняя неудача случилась на модели, у которой кончился оплаченный запас, — говорим это прямо и советуем другую модель
  const spent = failures.length && (!state.shared || canWriteShared()) && spentModel();
  if (spent) {
    const chosen = modelByKey(state.model);
    const choose = chosen.key === spent.key ? `Выберите другую модель — кнопка «${chosen.short}» рядом с полем ввода — и повторите вопрос.` : `Теперь выбрана ${chosen.name} — повторите вопрос.`;
    failures.at(-1).textContent = spent.limited
      ? `У модели ${spent.name} исчерпан лимит запросов по тарифу${spent.until ? `, снова заработает ${resumeAt(spent.until)}` : ''}. ${choose}`
      : `У модели ${spent.name} закончился оплаченный запас. ${choose} Администратор уже занимается пополнением.`;
    for (const extra of failures.slice(0, -1)) nodes.splice(nodes.indexOf(extra), 1);
  }

  if (state.pendingUser) nodes.push(...userNodes(state.pendingUser.text, true));
  for (const [, v] of [...state.live.texts].sort((a, b) => a[0] - b[0])) {
    if (v.text.trim()) nodes.push(el('div', { className: 'message message-assistant md', html: renderMarkdown(v.text) }));
  }
  for (const ask of state.asks) nodes.push(askCard(ask));
  if (state.busy) {
    nodes.push(el('div', { className: 'working', attrs: { role: 'status' } },
      el('span', { className: 'typing', html: '<i></i><i></i><i></i>' }),
      el('span', { textContent: state.status || 'Noos AI думает…' })));
  }
  return nodes;
}

const ASK_ACTIONS = { shell: 'выполнить действие', edit: 'изменить файл', read: 'прочитать файл', webfetch: 'открыть страницу в интернете', external_directory: 'открыть папку вне рабочей' };
function askCard(ask) {
  const what = ASK_ACTIONS[ask.action] || 'продолжить работу';
  const reply = async (decision) => {
    try {
      await oc(`/session/${ask.sessionID}/permission/${ask.id}/reply`, { method: 'POST', body: { decision } });
      state.asks = state.asks.filter(a => a.id !== ask.id); render();
    } catch { toast('Не получилось. Попробуйте ещё раз.'); }
  };
  return el('div', { className: 'ask' },
    el('p', { textContent: `Noos AI просит разрешения ${what}. Разрешить?` }),
    el('div', { className: 'ask-actions' },
      el('button', { className: 'btn-primary', type: 'button', textContent: 'Да', on: { click: () => reply('once') } }),
      el('button', { className: 'btn-secondary', type: 'button', textContent: 'Нет', on: { click: () => reply('reject') } })));
}

const SUGGESTIONS = [
  'Покажи мои задачи на эту неделю',
  'Какие письма пришли сегодня?',
  'Найди в интернете и сравни…',
  'Составь письмо клиенту…',
  'Разбери документ, который я приложу'
];

function welcome() {
  const first = (state.me?.user?.name || '').split(' ')[0];
  return el('div', { className: 'welcome' },
    el('div', { className: 'welcome-mark', html: icon('sparkles', 28) }),
    el('h1', { textContent: first ? `Здравствуйте, ${first}!` : 'Здравствуйте!' }),
    el('p', { textContent: 'Напишите, что нужно сделать. Noos AI работает с вашими задачами и почтой, ищет в интернете, заходит на сайты, готовит документы и таблицы.' }),
    el('div', { className: 'suggestions' }, ...SUGGESTIONS.map(text => el('button', {
      className: 'suggestion', type: 'button', textContent: text,
      on: { click: () => {
        if (text.endsWith('…') || text.includes('приложу')) {
          $('input').value = text.replace(/…$/, ' '); autosize(); $('input').focus();
        } else send(text);
      } }
    }))));
}

function render(forceBottom = false) {
  const feed = $('feed');
  const nearBottom = forceBottom || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
  const empty = !state.currentId && !state.shared && !state.messages.length && !state.pendingUser;
  $('feed-inner').replaceChildren(...(empty ? [welcome()] : buildFeed()));
  showImages();
  if (nearBottom) feed.scrollTop = feed.scrollHeight;
  $('stop-btn').hidden = !state.busy;
  $('send-btn').hidden = state.busy;
  renderShareBar();
  renderBack();
}

function setBusy(on, status) {
  state.busy = on;
  if (status !== undefined) state.status = status;
  if (!on) { state.status = ''; state.panel.autoOpened = false; }
}

// ─── Выбор модели ───────────────────────────────────────────────────────────
function renderModel() {
  const current = modelByKey(state.model);
  const deep = state.deep && canDeep(current);
  $('model-btn').innerHTML = `<span>${current.short}<span class="model-name-long">${current.name.slice(current.short.length)}</span></span>`
    + `${deep ? '<span class="model-deep-mark">глубоко</span>' : ''}${icon('chevron', 14)}`;
  $('model-btn').setAttribute('aria-label', `Модель: ${current.name}${deep ? ', глубокое размышление' : ''}. Сменить`);
  $('model-menu').replaceChildren(
    el('div', { className: 'model-menu-label', textContent: 'Кто отвечает' }),
    ...MODELS.map(m => el('button', {
      className: 'model-option', type: 'button', html: icon('check', 16),
      attrs: { role: 'menuitemradio', 'aria-checked': String(m.key === current.key) },
      on: { click: () => chooseModel(m.key) }
    }, el('span', { className: 'model-option-text' },
      el('span', { className: 'model-option-name', textContent: m.name }),
      el('span', { className: `model-option-hint${state.emptyModels.has(m.key) || state.limitedModels.has(m.key) ? ' model-option-spent' : ''}`,
        textContent: state.emptyModels.has(m.key) ? 'Закончился оплаченный запас — пока не отвечает'
          : state.limitedModels.has(m.key) ? `Исчерпан лимит запросов${state.limitedModels.get(m.key) ? ` — заработает ${resumeAt(state.limitedModels.get(m.key))}` : ' — пока не отвечает'}`
          : m.hint })))),
    canDeep(current) ? el('label', { className: 'model-deep' },
      el('span', { className: 'model-option-text' },
        el('span', { className: 'model-option-name', textContent: 'Глубокое размышление' }),
        el('span', { className: 'model-option-hint', textContent: 'Для очень сложных задач: думает глубже, отвечает дольше' })),
      el('input', { type: 'checkbox', className: 'switch', checked: state.deep, attrs: { role: 'switch' },
        on: { change: (e) => setDeep(e.target.checked) } })) : '');  // replaceChildren(null) вывел бы текст «null»
}

// Режим относится к открытому разговору и уходит в него со следующим сообщением (вместе с моделью, в send)
function setDeep(on) {
  state.deep = on;
  if (state.shared) state.shared.picked = true;
  renderModel();
  $('model-menu').querySelector('.switch')?.focus();
}

// У каких моделей закончился оплаченный запас. Спрашиваем у шлюза, когда ответ не получился и когда человек открывает выбор модели
async function loadModelState() {
  try {
    const { empty, limited } = await api('/api/models');
    const next = new Set(Array.isArray(empty) ? empty : []);
    const nextLimited = new Map(Object.entries(limited && typeof limited === 'object' ? limited : {}).map(([k, v]) => [k, Number(v) || 0]));
    const same = next.size === state.emptyModels.size && [...next].every(k => state.emptyModels.has(k))
      && nextLimited.size === state.limitedModels.size && [...nextLimited].every(([k, v]) => state.limitedModels.get(k) === v);
    if (same) return;
    state.emptyModels = next;
    state.limitedModels = nextLimited;
    renderModel(); render();
  } catch { /* не узнали — покажем обычное сообщение */ }
}
// Модель, на которой шёл открытый разговор, если у неё сейчас нет запаса или исчерпан лимит тарифа
function spentModel() {
  const model = (!state.shared && modelOfSession(state.sessions.find(s => s.id === state.currentId))) || modelByKey(state.model);
  if (state.limitedModels.has(model.key)) return { ...model, limited: true, until: state.limitedModels.get(model.key) };
  return state.emptyModels.has(model.key) ? model : null;
}
// Когда модель снова заработает: «около 22:17», «завтра около 03:17» или дата
function resumeAt(ms) {
  const d = new Date(ms), now = new Date();
  const hm = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  if (d.toDateString() === now.toDateString()) return `около ${hm}`;
  if (d.toDateString() === tomorrow.toDateString()) return `завтра около ${hm}`;
  return `около ${stamp(ms)}`;
}

function toggleModelMenu(open) {
  const menu = $('model-menu');
  const show = open ?? menu.hidden;
  if (show) loadModelState();
  menu.hidden = !show;
  $('model-btn').setAttribute('aria-expanded', String(show));
}

function chooseModel(key) {
  state.model = key;
  // В чужом разговоре выбор относится только к нему; в своих — запоминается и для следующих разговоров
  if (state.shared) state.shared.picked = true;
  else { try { localStorage.setItem('aip_model', key); } catch { /* приватный режим */ } }
  renderModel();
  render(); // подсказка про закончившийся запас зависит от выбранной модели
  toggleModelMenu(false);
  $('input').focus();
}

// ─── Голосовой ввод ─────────────────────────────────────────────────────────
// Страница записывает микрофон (mic-worklet.js: 16 кГц, моно) и отдаёт запись шлюзу; речь в текст переводит DeepSeek
// (src/dictate.js). Текст появляется в поле после остановки записи. За раз распознаётся до двух минут, поэтому длинную
// диктовку режем сами: после CUT_AFTER секунд — на первой паузе, самое позднее на CUT_AT.
const MIC_RATE = 16000;
const CUT_AFTER = 90;
const CUT_AT = 110;
const QUIET = 250;          // средняя громкость куска (из 32767), ниже которой человек молчит
const MIC_MAX_MS = 600000;  // забытый микрофон выключаем сами
const canDictate = !!(navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode);
let dictation = null;            // идущая запись
let hearing = Promise.resolve(); // очередь распознавания: куски дописываются в поле по порядку
let hearingCount = 0;
let sendWhenHeard = false;       // человек нажал «Отправить» во время записи — отправляем, как только текст распознан

function micState() {
  const btn = $('mic-btn');
  btn.setAttribute('aria-pressed', String(!!dictation));
  btn.setAttribute('aria-busy', String(!dictation && hearingCount > 0));
  btn.title = dictation ? 'Остановить запись' : 'Надиктовать';
  $('input').placeholder = dictation ? 'Говорите…' : hearingCount ? (sendWhenHeard ? 'Распознаю и отправлю…' : 'Распознаю…')
    : 'Напишите задачу обычными словами…';
}

// Всё распознано — отправляем, если человек уже нажал «Отправить»
function sendIfHeard() {
  if (!sendWhenHeard || dictation || hearingCount) return;
  sendWhenHeard = false;
  send($('input').value);
}

function wav(chunks, length) {
  const out = new DataView(new ArrayBuffer(44 + length * 2));
  const str = (at, text) => { for (let i = 0; i < text.length; i++) out.setUint8(at + i, text.charCodeAt(i)); };
  str(0, 'RIFF'); out.setUint32(4, 36 + length * 2, true); str(8, 'WAVEfmt '); out.setUint32(16, 16, true);
  out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, MIC_RATE, true); out.setUint32(28, MIC_RATE * 2, true);
  out.setUint16(32, 2, true); out.setUint16(34, 16, true); str(36, 'data'); out.setUint32(40, length * 2, true);
  let at = 44;
  for (const chunk of chunks) for (const value of chunk) { out.setInt16(at, value, true); at += 2; }
  return out.buffer;
}

// Кусок записи — в текст и в конец поля
function hear(chunks, length) {
  if (length < MIC_RATE / 2) return; // короче полсекунды — случайное нажатие
  const body = wav(chunks, length);
  hearingCount++;
  micState();
  hearing = hearing.then(async () => {
    try {
      const r = await fetch('/api/dictate', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body });
      if (r.status === 401) return toLogin();
      const data = await r.json().catch(() => ({}));
      // Кусок не распознан — недосказанное не отправляем, человек решит сам
      if (!r.ok) { sendWhenHeard = false; return toast(data.error || 'Не получилось распознать речь. Попробуйте ещё раз.'); }
      if (!data.text) { sendWhenHeard = false; return toast('Не расслышал. Попробуйте ещё раз, ближе к микрофону.'); }
      const input = $('input');
      input.value = `${input.value.trimEnd()} ${data.text}`.trimStart();
      autosize();
      input.scrollTop = input.scrollHeight;
    } catch {
      sendWhenHeard = false;
      toast('Нет связи с порталом — запись не распознана.');
    } finally {
      hearingCount--;
      micState();
      sendIfHeard();
    }
  });
}

function closeMic(rec) {
  clearTimeout(rec.timer);
  rec.stream?.getTracks().forEach(track => track.stop());
  rec.context?.close().catch(() => {});
}

function stopDictation() {
  const rec = dictation;
  if (!rec) return;
  dictation = null;
  if (!rec.node) return micState(); // микрофон ещё включается — startDictation закроет его сам
  // Остаток звука микрофон отдаёт отдельным сообщением; не пришло за полсекунды — берём что есть
  hearingCount++;
  micState();
  rec.finish = () => {
    if (rec.done) return;
    rec.done = true;
    closeMic(rec);
    hear(rec.chunks, rec.length);
    hearingCount--;
    micState();
    $('input').focus();
    sendIfHeard(); // запись была слишком короткой для распознавания — отправляем то, что уже в поле
  };
  rec.node.port.postMessage('end');
  setTimeout(rec.finish, 500);
}

async function startDictation() {
  sendWhenHeard = false;
  const rec = { chunks: [], length: 0 };
  dictation = rec;
  micState();
  try {
    rec.context = new AudioContext();
    rec.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    await rec.context.audioWorklet.addModule(import.meta.url.replace('portal.js', 'mic-worklet.js'));
    await rec.context.resume();
    if (dictation !== rec) return closeMic(rec); // остановили, пока браузер спрашивал разрешение
    rec.node = new AudioWorkletNode(rec.context, 'mic', { numberOfOutputs: 0 });
  } catch (e) {
    closeMic(rec);
    if (dictation === rec) dictation = null;
    micState();
    return toast(e.name === 'NotAllowedError' || e.name === 'SecurityError'
      ? 'Браузер не дал доступ к микрофону. Разрешите его в настройках сайта (значок слева от адреса).'
      : e.name === 'NotFoundError' ? 'Микрофон не найден.'
      : 'Не получилось включить микрофон. Попробуйте ещё раз.');
  }
  rec.node.port.onmessage = ({ data }) => {
    if (!data) return rec.finish?.();
    rec.chunks.push(data);
    rec.length += data.length;
    const seconds = rec.length / MIC_RATE;
    const quiet = data.reduce((sum, value) => sum + Math.abs(value), 0) / data.length < QUIET;
    if (seconds >= CUT_AT || (seconds >= CUT_AFTER && quiet)) {
      hear(rec.chunks, rec.length);
      rec.chunks = []; rec.length = 0;
    }
  };
  rec.context.createMediaStreamSource(rec.stream).connect(rec.node);
  rec.stream.getAudioTracks()[0].onended = () => { if (dictation === rec) stopDictation(); };
  rec.timer = setTimeout(() => { if (dictation === rec) { stopDictation(); toast('Запись остановлена: прошло десять минут.'); } }, MIC_MAX_MS);
}

// ─── Отправка ───────────────────────────────────────────────────────────────
function autosize() {
  const input = $('input');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 176)}px`;
}

// Поле после отправки пустеет. Голосовой ввод системы (диктовка macOS, клавиатуры iPhone и Android) продолжает слушать
// и возвращает свой текст в очищенное поле, поэтому сначала снимаем с поля фокус — это его выключает — а если текст
// всё же вернулся в первые секунды, убираем его ещё раз. На компьютере фокус сразу возвращаем, чтобы писать дальше.
function clearSent(sent) {
  const input = $('input');
  const focused = document.activeElement === input;
  if (focused) input.blur();
  input.value = ''; autosize();
  if (focused && matchMedia('(pointer: fine)').matches) setTimeout(() => input.focus(), 0);
  if (!sent) return;
  const until = Date.now() + 4000;
  const strip = () => {
    input.removeEventListener('input', strip);
    if (Date.now() > until) return;
    const now = input.value.trimStart();
    if (!now.startsWith(sent)) return; // человек пишет новое
    input.value = now.slice(sent.length).trimStart(); autosize();
    input.addEventListener('input', strip);
  };
  input.addEventListener('input', strip);
  setTimeout(() => input.removeEventListener('input', strip), 4000);
}

async function send(text) {
  // Идёт запись или распознавание — текста в поле ещё нет: заканчиваем запись и отправляем, когда текст распознан
  if (dictation || hearingCount) { sendWhenHeard = true; stopDictation(); return micState(); }
  sendWhenHeard = false;
  text = String(text || '').trim();
  if ((state.shared && !canWriteShared()) || state.busy || (!text && !state.attachments.length)) return;
  const files = state.attachments.slice();
  const full = files.length
    ? `${text || 'Посмотри приложенные файлы.'}\n\n${ATTACH_HEAD}\n${files.map(p => `- ${p}`).join('\n')}`
    : text;
  state.pendingUser = { text: full, count: state.messages.filter(m => m.type === 'user').length };
  state.attachments = []; renderAttachments();
  clearSent(text);
  setBusy(true, 'Noos AI думает…');
  render(true);
  try {
    const model = modelByKey(state.model);
    const wanted = { id: model.id, providerID: model.providerID,
      ...(canDeep(model) ? { variant: state.deep ? EFFORT.deep : EFFORT.normal } : {}) };
    if (state.shared) {
      // Чужой разговор: переходим в рабочее место автора (если оно спит — будим).
      // Модель там та, что стоит в разговоре; выбрал другую сам — переключаем разговор на неё перед отправкой
      if (!guest()) await joinShared(true);
      if (state.shared.picked || state.shared.outdated) {
        await oc(`/session/${state.currentId}/model`, { method: 'POST', body: { model: wanted } });
        state.shared.outdated = false;
      }
    } else if (!state.currentId) {
      const session = await oc('/session', { method: 'POST', body: { location: { directory: WORKSPACE }, model: wanted } });
      state.currentId = session.id;
      loadSessions();
    } else {
      // Модель сменили посреди разговора (или разговор начат на прежней версии модели) — переключаем его перед отправкой
      const session = state.sessions.find(x => x.id === state.currentId);
      if (session && (session.model?.id !== model.id || session.model?.providerID !== model.providerID
        || (session.model?.variant || '') !== (wanted.variant || ''))) {
        await oc(`/session/${state.currentId}/model`, { method: 'POST', body: { model: wanted } });
        session.model = wanted;
      }
    }
    await oc(`/session/${state.currentId}/prompt`, { method: 'POST', body: { text: full } });
    scheduleRefetch(600);
  } catch (e) {
    setBusy(false); state.pendingUser = null;
    $('input').value = text; autosize();
    state.attachments = files; renderAttachments();
    render();
    toast(e.forPerson || 'Не получилось отправить. Попробуйте ещё раз.');
    if (state.shared) loadShares(); // в чужом разговоре: вдруг автор уже забрал право писать
  }
}

async function stop() {
  if (!state.currentId) return;
  $('stop-btn').disabled = true;
  try { await oc(`/session/${state.currentId}/interrupt`, { method: 'POST' }); } catch { /* событие придёт или нет — обновимся ниже */ }
  $('stop-btn').disabled = false;
  scheduleRefetch(500);
}

// ─── События (поток с сервера) ──────────────────────────────────────────────
let events = null, eventsRetry = 1000;

function connectEvents() {
  events?.close();
  events = new EventSource(`${ocBase()}/event`);
  events.onopen = () => { eventsRetry = 1000; };
  events.onmessage = (e) => { try { handleEvent(JSON.parse(e.data)); } catch { /* незнакомое событие */ } };
  events.onerror = () => {
    events.close();
    setTimeout(async () => {
      try { await oc('/session/active'); } catch {
        if (state.asleep) return; // спит — подключимся, когда человек вернётся
        if (guest()) loadShares(); // в чужом разговоре: возможно, автор забрал право писать — тогда покажем копию
      }
      connectEvents();
    }, eventsRetry);
    eventsRetry = Math.min(eventsRetry * 2, 15000);
  };
}

let sessionsTimer;
const refreshSessionsSoon = () => { clearTimeout(sessionsTimer); sessionsTimer = setTimeout(loadSessions, 400); };

function handleEvent(ev) {
  const d = ev.data || {};
  const type = ev.type;
  if (type === 'server.connected') {
    loadSessions();
    if (state.currentId) scheduleRefetch(0);
    return;
  }
  if (type === 'session.created' || type === 'session.renamed' || type === 'session.deleted') refreshSessionsSoon();
  // Помощник закончил ответ в разговоре, которым делятся, — обновляем копию у получателей
  if (/^session\.execution\.(succeeded|interrupted|failed)$/.test(type)) refreshShare(d.sessionID);
  if (!state.currentId || d.sessionID !== state.currentId) return;

  switch (type) {
    case 'session.execution.started':
      setBusy(true, 'Noos AI думает…'); render(); break;
    case 'session.step.started':
      state.live = { msgId: d.assistantMessageID, texts: new Map() };
      setBusy(true, 'Noos AI думает…'); render(); break;
    case 'session.text.started':
      state.live.texts.set(d.ordinal, { text: '', ended: false }); break;
    case 'session.text.delta': {
      const cur = state.live.texts.get(d.ordinal) || { text: '', ended: false };
      cur.text += d.delta || '';
      state.live.texts.set(d.ordinal, cur);
      state.status = 'Noos AI пишет…';
      render(); break;
    }
    case 'session.text.ended':
      state.live.texts.set(d.ordinal, { text: d.text || state.live.texts.get(d.ordinal)?.text || '', ended: true });
      scheduleRefetch(); break;
    case 'session.tool.input.started':
      state.toolNames.set(d.id, d.name);
      if (d.name !== 'execute') { state.status = `${stepLabel(d.name)}…`; render(); }
      break;
    case 'session.tool.called': {
      const name = state.toolNames.get(d.id) || d.name;
      if (!isInternalStep(name, d.input)) state.status = `${stepLabel(name, d.input)}…`;
      if (isBrowserStep(name, d.input) && !state.panel.autoOpened) { state.panel.autoOpened = true; openPanel('screen'); }
      scheduleRefetch(); break;
    }
    case 'session.tool.success': case 'session.tool.failed': case 'session.tool.progress':
    case 'session.step.ended': case 'session.step.failed': case 'session.synthetic':
      scheduleRefetch(); break;
    case 'session.execution.succeeded': case 'session.execution.interrupted': case 'session.execution.failed':
      loadModelState(); // не получилось — возможно, у модели кончился запас; получилось — значит, запас снова есть
      setBusy(false);
      state.live = { msgId: null, texts: new Map() };
      state.asks = [];
      // Переписка закрыта развёрнутой панелью — говорим, что там появился ответ
      if (chatHidden()) { state.panel.unread = true; toast('Noos AI закончил. Ответ — в переписке.'); }
      loadMessages().then(() => render(), () => render());
      refreshSessionsSoon();
      if (state.panel.open && state.panel.tab === 'files') loadFiles();
      break;
    case 'permission.asked':
      if (!state.asks.some(a => a.id === d.id)) {
        state.asks.push(d);
        if (chatHidden()) toast('Noos AI ждёт вашего ответа в переписке.');
      }
      render(true); break;
    case 'permission.replied':
      state.asks = state.asks.filter(a => a.id !== d.requestID); render(); break;
    default:
  }
}

// ─── Правая панель: экран помощника ─────────────────────────────────────────
let RFB = null, rfb = null, screenTimer;

function screenStatus(text, spinning = true) {
  const node = $('screen-status');
  node.hidden = !text;
  if (text) node.replaceChildren(...(spinning ? [el('span', { className: 'spinner' })] : []), el('span', { textContent: text }));
}

const screenWanted = () => state.panel.open && state.panel.tab === 'screen' && !document.hidden && !screenPaused && !state.asleep;

async function connectScreen() {
  clearTimeout(screenTimer);
  if (rfb || !screenWanted()) return;
  screenStatus('Подключаем экран…');
  try {
    if (!RFB) {
      const probe = await fetch(`${screenBase()}/core/rfb.js`, { method: 'GET' });
      if (probe.status === 409) await onAsleep();
      RFB = (await import(`${screenBase()}/core/rfb.js`)).default;
    }
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const conn = new RFB($('screen-view'), `${proto}://${location.host}${screenBase()}/websockify`);
    conn.scaleViewport = true; conn.resizeSession = false; conn.focusOnClick = true;
    conn.background = 'transparent';
    conn.addEventListener('connect', () => screenStatus(''));
    conn.addEventListener('disconnect', () => {
      if (rfb === conn) rfb = null;
      if (screenWanted()) { screenStatus('Подключаем экран…'); screenTimer = setTimeout(connectScreen, 2500); }
    });
    rfb = conn;
  } catch {
    if (state.asleep) return;
    screenStatus('Подключаем экран…');
    screenTimer = setTimeout(connectScreen, 4000);
  }
}

function disconnectScreen() {
  clearTimeout(screenTimer);
  const conn = rfb; rfb = null;
  try { conn?.disconnect(); } catch { /* уже закрыт */ }
}

// Вставка текста из буфера в облачный браузер: кладём в его буфер, дальше — обычное Ctrl+V там
document.addEventListener('paste', (e) => {
  if (!rfb || !$('screen-view').contains(document.activeElement)) return;
  const text = e.clipboardData?.getData('text');
  if (text) rfb.clipboardPasteFrom(text);
});

// ─── Правая панель: файлы ───────────────────────────────────────────────────
const encPath = (p) => p.split('/').filter(Boolean).map(encodeURIComponent).join('/');

// ─── Картинки в ответах ─────────────────────────────────────────────────────
// Ответ ссылается на файл человека; забираем его один раз и держим в памяти — лента перерисовывается часто
const imageCache = new Map(); // путь → адрес картинки | 'loading' | 'failed'
const IMAGE_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };
function showImages() {
  // В чужом разговоре картинки лежат в его копии на сервере; в своём и в чужом, открытом вживую, — в файлах рабочего места
  const live = guest();
  const shared = live ? null : state.shared?.id;
  for (const img of $('feed-inner').querySelectorAll('img.md-image[data-file]')) {
    const file = img.dataset.file;
    const key = live ? `${state.shared.id}\n~\n${file}` : shared ? `${shared}\n${file}` : file;
    const known = imageCache.get(key);
    if (known === 'failed') {
      img.replaceWith(el('span', { className: 'md-image-missing', textContent: shared ? `Картинка «${base(file)}» недоступна` : `Картинка «${base(file)}» — откройте её в «Файлах»` }));
      continue;
    }
    if (known && known !== 'loading') { if (!img.src) img.src = known; continue; }
    if (known) continue;
    imageCache.set(key, 'loading');
    fetch(shared ? `/api/shares/${shared}/file?path=${encodeURIComponent(file)}` : `${ocBase()}/fs/read/${encPath(file)}`)
      .then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(buf => imageCache.set(key, URL.createObjectURL(new Blob([buf], { type: IMAGE_TYPES[file.split('.').pop().toLowerCase()] || 'image/jpeg' }))))
      .catch(() => imageCache.set(key, 'failed'))
      .then(showImages);
  }
}
// Нажатие на картинку сохраняет её на устройство
document.addEventListener('click', (e) => {
  const img = e.target.closest?.('img.md-image[src]');
  if (img) el('a', { href: img.src, download: base(img.dataset.file) }).click();
});

// Файлы копии чужого разговора: то, что приложили к сообщениям и что названо в разговоре. Лежат на сервере вместе с копией
const reading = () => !!state.shared && !guest(); // чужой разговор открыт как копия (а не вживую, в рабочем месте автора)
const copyFile = (file) => (reading() ? (state.shared.files || []).find(f => f.path === file && !f.big) : null);
const copyHref = (file) => `/api/shares/${state.shared.id}/file?path=${encodeURIComponent(file)}`;
const sizeText = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1).replace('.', ',')} МБ` : bytes >= 1024 ? `${Math.round(bytes / 1024)} КБ` : `${bytes || 0} Б`);

function renderCopyFiles() {
  const files = state.shared.files;
  $('crumbs').replaceChildren(el('strong', { textContent: 'Файлы разговора' }));
  if (!files) return $('file-list').replaceChildren(el('div', { className: 'working' }, el('span', { className: 'spinner' }), el('span', { textContent: 'Смотрим файлы…' })));
  if (!files.length) {
    return $('file-list').replaceChildren(el('div', { className: 'files-empty', textContent:
      'В этом разговоре нет файлов. Сюда попадает то, что автор приложил к сообщениям, и то, что Noos AI для него подготовил.' }));
  }
  $('file-list').replaceChildren(...[...files].sort((a, b) => base(a.path).localeCompare(base(b.path), 'ru')).map(f => el('div', { className: 'file-row', html: icon('file', 18) },
    ...(f.big
      ? [el('span', { className: 'file-name file-name-big', title: f.path },
          el('span', { textContent: base(f.path) }),
          el('span', { className: 'file-sub', textContent: 'Слишком большой для копии — попросите у автора' }))]
      : [el('span', { className: 'file-name', textContent: base(f.path), title: f.path }),
          el('span', { className: 'file-note', textContent: sizeText(f.size) }),
          el('a', { className: 'btn-small', href: copyHref(f.path), download: base(f.path), html: `${icon('download', 14)}Скачать` })]))));
}

// Свой разговор, вид «Этот разговор»: рабочая папка у человека одна на все разговоры, поэтому показываем из неё только то,
// что к разговору относится, — приложенное к сообщениям, записанное помощником и названное в разговоре (шлюз, shares.js)
async function loadTalkFiles(seq) {
  const id = state.currentId;
  const box = $('file-list');
  const empty = (text) => { box.dataset.shown = ''; box.replaceChildren(el('div', { className: 'files-empty', textContent: text })); };
  $('crumbs').replaceChildren(el('strong', { textContent: 'Файлы разговора' }));
  if (!id) return empty('В новом разговоре файлов пока нет. Всё, что вы загружали и что Noos AI готовил раньше, — на вкладке «Все файлы».');
  if (box.dataset.shown !== id) box.replaceChildren(el('div', { className: 'working' }, el('span', { className: 'spinner' }), el('span', { textContent: 'Смотрим файлы…' })));
  try {
    const { files } = await api(`/api/files/talk/${id}`);
    if (seq !== filesSeq) return;
    if (!files.length) return empty('В этом разговоре пока нет файлов. Сюда попадает то, что вы приложили к сообщениям, и то, что Noos AI для вас подготовил. Остальное — на вкладке «Все файлы».');
    box.dataset.shown = id;
    box.replaceChildren(...files.sort((a, b) => base(a).localeCompare(base(b), 'ru')).map(file => el('div', { className: 'file-row', html: icon('file', 18) },
      el('span', { className: 'file-name file-name-big', title: file },
        el('span', { textContent: base(file) }),
        ...(file.includes('/') ? [el('span', { className: 'file-sub', textContent: file.slice(0, file.lastIndexOf('/')) })] : [])),
      el('a', { className: 'btn-small', href: `/api/oc/fs/read/${encPath(file)}`, download: base(file), html: `${icon('download', 14)}Скачать` }))));
  } catch {
    if (seq === filesSeq) empty('Не получилось показать файлы. Попробуйте ещё раз.');
  }
}

let filesSeq = 0;
async function loadFiles() {
  const seq = ++filesSeq;
  const own = !state.shared; // в чужом разговоре выбора нет: там либо его копия, либо рабочая папка автора
  $('upload-btn').hidden = reading(); // в копию чужого разговора ничего не загружают
  $('files-view').hidden = !own;
  $('files-talk').setAttribute('aria-selected', String(state.filesView === 'talk'));
  $('files-all').setAttribute('aria-selected', String(state.filesView === 'all'));
  if (reading()) return renderCopyFiles();
  if (own && state.filesView === 'talk') return loadTalkFiles(seq);
  $('file-list').dataset.shown = '';
  const dir = state.filesDir;
  renderCrumbs();
  try {
    const list = await oc(`/fs/list${dir ? `?path=${encodeURIComponent(dir)}` : ''}`);
    if (seq !== filesSeq || dir !== state.filesDir) return;
    const entries = (Array.isArray(list) ? list : [])
      .map(e => ({ path: e.path.replace(/\/$/, ''), dir: e.type === 'directory' }))
      .map(e => ({ ...e, name: base(e.path) }))
      .filter(e => e.name && !e.name.startsWith('.') && e.name !== 'node_modules')
      .sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, 'ru'));
    const box = $('file-list');
    if (!entries.length) {
      box.replaceChildren(el('div', { className: 'files-empty', textContent: dir
        ? 'В этой папке пока пусто.'
        : 'Здесь пока пусто. Сюда попадают ваши документы и то, что подготовил Noos AI.' }));
      return;
    }
    box.replaceChildren(...entries.map(e => e.dir
      ? el('div', { className: 'file-row', html: icon('folder', 18) },
          el('button', { className: 'file-name', type: 'button', textContent: e.name, on: { click: () => { state.filesDir = e.path; loadFiles(); } } }))
      : el('div', { className: 'file-row', html: icon('file', 18) },
          el('span', { className: 'file-name', textContent: e.name, title: e.name }),
          el('a', { className: 'btn-small', href: `${ocBase()}/fs/read/${encPath(e.path)}`, download: e.name, html: `${icon('download', 14)}Скачать` }))));
  } catch {
    if (seq !== filesSeq) return;
    $('file-list').replaceChildren(el('div', { className: 'files-empty', textContent: 'Не получилось показать файлы. Попробуйте ещё раз.' }));
  }
}

function renderCrumbs() {
  const parts = state.filesDir.split('/').filter(Boolean);
  const nodes = [];
  const go = (p) => () => { state.filesDir = p; loadFiles(); };
  if (!parts.length) nodes.push(el('strong', { textContent: 'Файлы' }));
  else nodes.push(el('button', { type: 'button', textContent: 'Файлы', on: { click: go('') } }));
  parts.forEach((p, i) => {
    nodes.push(el('span', { textContent: '/', attrs: { 'aria-hidden': 'true' } }));
    if (i === parts.length - 1) nodes.push(el('strong', { textContent: p }));
    else nodes.push(el('button', { type: 'button', textContent: p, on: { click: go(parts.slice(0, i + 1).join('/')) } }));
  });
  $('crumbs').replaceChildren(...nodes);
}

async function uploadOne(file, dir, retried = false) {
  const r = await fetch(`${guest() ? sharedBase() : '/api'}/files/upload?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(file.name)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file
  });
  if (r.status === 401) { toLogin(); throw new Error('Нужно войти'); }
  if (r.status === 409 && !retried) { await onAsleep(); return uploadOne(file, dir, true); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Не получилось сохранить файл');
  return data.path;
}

async function uploadFiles(fileList, dir) {
  const files = [...fileList];
  if (!files.length) return [];
  toast(files.length === 1 ? `Загружаем «${files[0].name}»…` : `Загружаем файлы: ${files.length}…`);
  const done = [];
  for (const file of files) {
    try { done.push(await uploadOne(file, dir)); }
    catch (e) { toast(`«${file.name}»: ${e.message}`); }
  }
  if (done.length) toast(done.length === 1 ? 'Файл загружен' : `Загружено файлов: ${done.length}`);
  if (state.panel.open && state.panel.tab === 'files') loadFiles();
  return done;
}

// Загрузка из панели «Файлы». Загруженное в разговоре ещё не названо, поэтому показываем его во «Всех файлах»
async function uploadToPanel(files) {
  const done = await uploadFiles(files, state.filesDir);
  if (done.length && !state.shared && state.filesView === 'talk') { state.filesView = 'all'; loadFiles(); }
}

function renderAttachments() {
  const box = $('composer-files');
  box.hidden = !state.attachments.length;
  box.replaceChildren(...state.attachments.map(p => el('span', { className: 'file-chip', html: icon('file', 14) },
    el('span', { textContent: base(p) }),
    el('button', { type: 'button', html: icon('x', 12), attrs: { 'aria-label': `Убрать файл ${base(p)}` },
      on: { click: () => { state.attachments = state.attachments.filter(x => x !== p); renderAttachments(); } } }))));
}

async function attach(fileList) {
  if (state.shared && !canWriteShared()) return; // чужой разговор только читают, если автор не разрешил писать
  // Файл к сообщению в чужом разговоре кладём туда, где его увидит помощник, — в рабочее место автора
  if (state.shared && !guest()) {
    try { await joinShared(true); await syncLive(); } catch (e) { return toast(e.forPerson || 'Не получилось приложить файл. Попробуйте ещё раз.'); }
  }
  const paths = await uploadFiles(fileList, UPLOAD_DIR);
  state.attachments.push(...paths.filter(p => !state.attachments.includes(p)));
  renderAttachments();
  $('input').focus();
}

// ─── Поделиться разговором ──────────────────────────────────────────────────
// Свой разговор можно показать другим людям портала: они видят его у себя в «Поделились со мной» и читают.
// Читают они копию на сервере (рабочее место владельца для этого не нужно); копия обновляется после каждого ответа.
// Кому автор разрешил писать, тот продолжает разговор вместе с ним — уже в рабочем месте автора.
const shareOf = (sessionId) => state.shares.mine.find(s => s.sessionId === sessionId);
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';
const peopleSeen = new Map(); // все, кого страница уже видела: коллеги и найденные поиском
const remember = (list) => { for (const p of list) peopleSeen.set(p.id, p); return list; };
const namesOf = (ids) => ids.map(id => firstName(peopleSeen.get(id)?.name)).filter(Boolean).join(', ');
const when = (ts) => new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

async function loadShares() {
  try { state.shares = await api('/api/shares'); } catch { return; }
  const open = state.shared && state.shares.inbox.find(s => s.id === state.shared.id);
  if (state.shared && !open) {
    toast('Этим разговором с вами больше не делятся.');
    return newChat();
  }
  renderSessions(); renderShareBar();
  if (!open) return;
  if (open.canWrite !== !!state.shared.canWrite) return openShared(open.id); // автор дал или забрал право писать
  if (open.updatedAt > state.shared.updatedAt) {
    if (guest()) state.shared.updatedAt = open.updatedAt; // вживую и так видно всё
    else openShared(open.id, true); // владелец дописал разговор
  }
}

async function loadPeople() {
  try { state.people = remember((await api('/api/people')).people); renderShareBar(); } catch { /* имена покажем в следующий раз */ }
}

function refreshShare(sessionId) {
  // Ответ помощника в чужом разговоре: копию у остальных получателей обновляет тот, кто сейчас в нём работает
  if (guest()) {
    if (sessionId !== state.currentId) return;
    const cur = state.shared;
    api(`${sharedBase()}/refresh`, { method: 'POST' }).then(({ updatedAt }) => { if (state.shared === cur && updatedAt) cur.updatedAt = updatedAt; }, () => {});
    return;
  }
  if (!shareOf(sessionId)) return;
  api(`/api/shares/session/${sessionId}/refresh`, { method: 'POST' }).then(({ share }) => {
    if (share) state.shares.mine = state.shares.mine.map(x => (x.sessionId === sessionId ? share : x));
  }, () => {});
}

// Полоска над перепиской: кто видит мой разговор или чей разговор я читаю
function renderShareBar() {
  const bar = $('share-bar');
  const session = !state.shared && state.sessions.find(s => s.id === state.currentId);
  const share = session && shareOf(session.id);
  if (state.shared) {
    const note = guest() ? ' · вы пишете в нём вместе. Noos AI, экран и файлы здесь — автора'
      : state.shared.canWrite ? ' · вы можете писать в этом разговоре'
        : state.shared.updatedAt ? ` · обновлён ${when(state.shared.updatedAt)} · только чтение` : '';
    const files = guest() ? 0 : (state.shared.files || []).length; // вживую файлы и так в панели — все, что есть у автора
    bar.replaceChildren(...[
      el('span', { html: icon('share', 16) }),
      el('span', { className: 'share-bar-text' }, 'Автор разговора: ', el('strong', { textContent: state.shared.ownerName || '…' }), note),
      files ? smallBtn(`Файлы: ${files}`, () => openPanel('files')) : null,
      smallBtn('Убрать у себя', leaveShared)].filter(Boolean));
  } else if (share) {
    const writers = namesOf(share.writers || []);
    bar.replaceChildren(
      el('span', { html: icon('share', 16) }),
      el('span', { className: 'share-bar-text' }, 'Этот разговор видят: ', el('strong', { textContent: namesOf(share.recipients) || '…' }),
        ...(writers ? [' · пишут в нём: ', el('strong', { textContent: writers })] : [])),
      smallBtn('Изменить', () => openShare(session)));
  }
  bar.hidden = !state.shared && !share;
  $('share-btn').hidden = !session;
  $('share-btn').setAttribute('aria-pressed', String(!!share));
  $('composer-wrap').hidden = !!state.shared && !state.shared.canWrite;
  document.querySelector('.model-picker').hidden = !!state.shared && !state.shared.canWrite; // кто пишет, тот и выбирает модель
}

// Перейти в рабочее место автора чужого разговора: дальше переписка, экран и файлы — оттуда. wake — разбудить его, если спит
async function joinShared(wake) {
  const cur = state.shared;
  if (wake) {
    try { await start(false); } catch (e) { throw Object.assign(e, { forPerson: e.message }); }
    if (state.shared !== cur) throw new Error('Разговор закрыт');
  }
  cur.live = true;
  state.currentId = cur.sessionId;
  state.asleep = false; state.filesDir = '';
  connectEvents();
  disconnectScreen();
  syncPanel();
  renderShareBar();
}

// Подтянуть чужой разговор из рабочего места автора: сообщения целиком, идёт ли сейчас работа, ждёт ли помощник ответа
async function syncLive() {
  const id = state.currentId;
  const [, active, asks, session] = await Promise.all([
    loadMessages(),
    oc('/session/active').catch(() => ({})),
    oc(`/session/${id}/permission`).catch(() => []),
    oc(`/session/${id}`).catch(() => null)
  ]);
  if (!guest() || state.currentId !== id) return;
  showSharedModel(session);
  state.busy = !!active?.[id];
  state.asks = Array.isArray(asks) ? asks : [];
  maybeShowScreen();
  render();
}

// Выйти из рабочего места автора обратно в своё: его события, экран и файлы
function leaveLive() {
  if (!guest()) return;
  state.shared.live = false;
  state.asleep = false; state.filesDir = '';
  connectEvents();
  disconnectScreen();
  syncPanel();
}
function closeShared() {
  if (!state.shared) return;
  leaveLive();
  state.shared = null;
  state.filesDir = '';
  if (state.panel.open && state.panel.tab === 'files') loadFiles(); // в панели были файлы чужого разговора — возвращаем свои
}

// В чужом разговоре, где мне можно писать, кнопка модели показывает ту, что стоит в разговоре, — пока я не выбрал другую сам
function showSharedModel(session) {
  const model = modelOfSession(session);
  if (state.shared && model) state.shared.outdated = session.model.id !== model.id; // разговор начат на прежней версии модели
  if (!model || state.shared?.picked || (state.model === model.key && state.deep === isDeep(session))) return;
  state.model = model.key; state.deep = isDeep(session);
  renderModel();
}

// Рабочее место автора уснуло — показываем копию разговора, как у тех, кто только читает
function dropLive() {
  const id = state.shared.id;
  leaveLive();
  state.currentId = null; state.pendingUser = null; state.asks = [];
  setBusy(false);
  openShared(id, true);
}

// Открыть чужой разговор. quiet — тихо перечитать уже открытый (владелец его дописал)
async function openShared(id, quiet = false) {
  const item = state.shares.inbox.find(s => s.id === id);
  if (quiet && (guest() || state.busy)) return; // вживую копия не нужна; пока идёт отправка — не мешаем
  if (!quiet) {
    stopDictation();
    closeShared();
    state.currentId = null; state.busy = false;
    resetTurn();
    state.shared = { id, title: item?.title || '', ownerName: item?.ownerName || '', updatedAt: 0, canWrite: !!item?.canWrite };
    renderSessions(); renderShareBar(); closeSidebar();
    if (state.panel.open && state.panel.tab === 'files') loadFiles();
    $('feed-inner').replaceChildren(el('div', { className: 'working' }, el('span', { className: 'spinner' }), el('span', { textContent: 'Открываем разговор…' })));
  }
  try {
    const data = await api(`/api/shares/${id}`);
    if (state.shared?.id !== id || guest() || (quiet && state.busy)) return;
    const picked = quiet && state.shared.picked; // модель, которую человек здесь уже выбрал сам, при обновлении копии не сбрасываем
    state.shared = { id, title: data.title, ownerName: data.ownerName, updatedAt: data.updatedAt, canWrite: !!data.canWrite, sessionId: data.sessionId,
      files: Array.isArray(data.files) ? data.files : [], live: false, picked };
    if (data.canWrite && !picked) showSharedModel(data);
    state.messages = data.messages;
    renderShareBar();
    if (state.panel.open && state.panel.tab === 'files') loadFiles();
    if (item) item.unread = false;
    renderSessions();
    render(!quiet);
    // Рабочее место автора сейчас работает — открываем разговор вживую, не дожидаясь первого сообщения
    if (data.canWrite && data.running) {
      try { await joinShared(false); await syncLive(); } catch {
        // Не вышло — остаёмся на копии; в рабочее место автора перейдём, когда человек напишет
        if (guest() && state.shared?.id === id) { leaveLive(); state.currentId = null; setBusy(false); render(); }
      }
    }
  } catch (e) {
    if (state.shared?.id !== id || quiet) return;
    toast(e.message);
    newChat();
    loadShares();
  }
}

async function leaveShared() {
  const cur = state.shared;
  if (!cur) return;
  if (!confirm(`Убрать разговор «${cur.title}» из вашего списка? Вернуть его можно, только если ${cur.ownerName} поделится снова.`)) return;
  try {
    await api(`/api/shares/${cur.id}/recipient`, { method: 'DELETE' });
    state.shares.inbox = state.shares.inbox.filter(s => s.id !== cur.id);
    newChat();
  } catch (e) { toast(e.message); }
}

// Окно выбора, кому показать разговор. Сразу видны коллеги с рабочей почтой; остальных находят поиском по имени или адресу.
const sh = { session: null, picked: new Set(), writers: new Set(), busy: false, error: '', loaded: false, query: '', found: [], searching: false };
let searchTimer, searchSeq = 0;

async function openShare(session) {
  if (!session) return;
  Object.assign(sh, { session, busy: false, error: '', loaded: state.people.length > 0, query: '', found: [], searching: false });
  sh.picked = new Set(shareOf(session.id)?.recipients || []);
  sh.writers = new Set(shareOf(session.id)?.writers || []);
  $('share-modal').hidden = false;
  closeSidebar();
  renderShare();
  await loadPeople();
  sh.loaded = true;
  if (sh.session === session) renderPeople();
}
const closeShare = () => { $('share-modal').hidden = true; sh.session = null; clearTimeout(searchTimer); };

async function saveShare(recipients) {
  const session = sh.session;
  sh.busy = true; sh.error = '';
  renderShare();
  try {
    const writers = [...sh.writers].filter(id => recipients.includes(id));
    const { share } = await api(`/api/shares/session/${session.id}`, { method: 'PUT', body: { recipients, writers } });
    state.shares.mine = state.shares.mine.filter(x => x.sessionId !== session.id).concat(share ? [share] : []);
    closeShare();
    renderSessions(); renderShareBar();
    const who = share && namesOf(share.writers || []);
    toast(share ? `Разговор теперь видят: ${namesOf(share.recipients)}${who ? `. Пишут в нём: ${who}` : ''}` : 'Разговор больше никто не видит');
    loadPeople();
  } catch (e) {
    sh.busy = false; sh.error = e.message;
    if (sh.session === session) renderShare();
  }
}

// Поиск людей не из списка: ждём паузу в наборе и спрашиваем сервер
function searchPeople(value) {
  sh.query = value;
  clearTimeout(searchTimer);
  const q = value.trim();
  const seq = ++searchSeq;
  if (q.length < 2) { sh.found = []; sh.searching = false; return renderPeople(); }
  sh.searching = true;
  renderPeople();
  searchTimer = setTimeout(async () => {
    let found = [];
    try { found = remember((await api(`/api/people?q=${encodeURIComponent(q)}`)).people); } catch { /* покажем только коллег */ }
    if (seq !== searchSeq) return;
    sh.found = found; sh.searching = false;
    renderPeople();
  }, 250);
}

const canSubmit = () => !sh.busy && (!!shareOf(sh.session.id) || sh.picked.size > 0);

// Список людей в окне: коллеги и уже выбранные, а при поиске — ещё и найденные
function renderPeople() {
  const box = $('share-people');
  if (!box || !sh.session) return;
  if (!sh.loaded) {
    return box.replaceChildren(el('div', { className: 'services-loading' }, el('span', { className: 'spinner' }), el('span', { textContent: 'Смотрим, кто есть…' })));
  }
  const q = sh.query.trim().toLowerCase();
  const byId = new Map();
  for (const p of state.people) byId.set(p.id, p);
  for (const id of sh.picked) if (peopleSeen.has(id)) byId.set(id, peopleSeen.get(id)); // выбранных поиском не теряем
  let people = [...byId.values()];
  if (q) people = people.filter(p => p.name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q));
  for (const p of sh.found) if (!byId.has(p.id)) people.push(p);

  if (!people.length) {
    return box.replaceChildren(el('div', { className: 'people-empty', textContent: sh.searching ? 'Ищем…'
      : q ? 'Никого не нашли. Проверьте имя или адрес почты.'
      : 'Коллег в списке пока нет. Найдите человека по имени или адресу почты.' }));
  }
  box.replaceChildren(el('div', { className: 'people-list' }, ...people.map(p => {
    // Вторая галочка появляется у выбранного человека: читать могут все выбранные, писать — только отмеченные
    const write = el('label', { className: 'person-write', hidden: !sh.picked.has(p.id), title: 'Сможет продолжать этот разговор вместе с вами' },
      el('input', { type: 'checkbox', checked: sh.writers.has(p.id), disabled: sh.busy, attrs: { 'aria-label': `${p.name} может писать в разговоре` },
        on: { change: (e) => { if (e.target.checked) sh.writers.add(p.id); else sh.writers.delete(p.id); } } }),
      el('span', { textContent: 'может писать' }));
    return el('div', { className: 'person-row' },
      el('label', { className: 'person' },
        el('input', { type: 'checkbox', checked: sh.picked.has(p.id), disabled: sh.busy, on: { change: (e) => {
          if (e.target.checked) sh.picked.add(p.id); else sh.picked.delete(p.id);
          write.hidden = !e.target.checked;
          $('share-submit').disabled = !canSubmit();
        } } }),
        el('span', { className: 'avatar', textContent: (p.name.trim()[0] || '?').toUpperCase(), attrs: { 'aria-hidden': 'true' } }),
        el('span', { className: 'person-info' },
          el('div', { className: 'person-name', textContent: p.name }),
          el('div', { className: 'person-email', textContent: p.email }))),
      write);
  })));
}

function renderShare() {
  const session = sh.session;
  if (!session) return;
  const existing = shareOf(session.id);
  $('share-body').replaceChildren(...[
    el('p', { className: 'modal-description', textContent:
      `Кому показать разговор «${titleOf(session)}»? Эти люди увидят его у себя в разделе «Поделились со мной» и смогут читать. Всё, что вы напишете в нём дальше, они тоже увидят. Вместе с перепиской они получат файлы этого разговора: то, что вы приложили к сообщениям, и то, что в нём названо, — например, документы, которые подготовил Noos AI. Остальные ваши файлы им не видны.` }),
    existing?.files?.length ? el('p', { className: 'field-hint share-files-hint', textContent:
      `Сейчас с разговором передаются файлы: ${existing.files.map(f => `«${base(f.path)}»`).join(', ')}.` }) : null,
    el('p', { className: 'field-hint share-write-hint', textContent:
      'Тот, у кого отмечено «может писать», продолжает разговор вместе с вами. Noos AI при этом работает от вашего имени — с вашими задачами, почтой и файлами, — а человек видит ваш «Экран Noos AI» и ваши «Файлы». Отмечайте только тех, кому доверяете.' }),
    sh.error ? el('div', { className: 'error', textContent: sh.error, attrs: { role: 'alert' } }) : null,
    el('input', { id: 'share-search', className: 'people-search', type: 'search', value: sh.query, disabled: sh.busy, autocomplete: 'off',
      placeholder: 'Найти по имени или почте', attrs: { 'aria-label': 'Найти человека по имени или почте' },
      on: { input: (e) => searchPeople(e.target.value) } }),
    el('p', { className: 'field-hint people-hint', textContent: 'В списке — коллеги с рабочей почтой. Остальных можно найти по имени или адресу.' }),
    el('div', { id: 'share-people' }),
    el('div', { className: 'share-actions' },
      existing ? el('button', { className: 'btn-small btn-small-danger share-stop', type: 'button', textContent: 'Перестать делиться', disabled: sh.busy,
        on: { click: () => saveShare([]) } }) : null,
      el('button', { className: 'btn-secondary', type: 'button', textContent: 'Отмена', on: { click: closeShare } }),
      el('button', {
        id: 'share-submit', className: 'btn-primary', type: 'button', disabled: !canSubmit(),
        html: sh.busy ? '<span class="spinner" aria-hidden="true"></span> Сохраняем…' : '',
        on: { click: () => saveShare([...sh.picked]) }
      }, sh.busy ? null : (existing ? 'Сохранить' : 'Поделиться')))
  ].filter(Boolean));
  renderPeople();
}

// ─── Сервисы ────────────────────────────────────────────────────────────────
const svc = (path, options) => api(`/api/services${path}`, options);

const sv = { data: null, form: null, error: '', busy: null };
let signin = null; // идёт вход в сервис на «Экране Noos AI»

async function loadServices() {
  try { sv.data = await svc(''); sv.error = sv.error || ''; }
  catch (e) { if (!sv.data) sv.error = e.message; }
  renderServices();
}

function openServices() {
  sv.form = null; sv.error = '';
  $('services-modal').hidden = false;
  renderServices();
  loadServices();
}
const closeServices = () => { $('services-modal').hidden = true; };

const badge = (text, kind) => el('span', { className: `badge badge-${kind}`, html: kind === 'ok' ? icon('check', 12) : '' }, text);
const smallBtn = (text, onClick, extra = '') => el('button', { className: `btn-small ${extra}`, type: 'button', textContent: text, on: { click: onClick } });
const markClass = (name) => `service-mark m${[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % 6}`;

function tile({ name, about, mark }, ...actions) {
  return el('div', { className: 'service' },
    el('span', { className: mark || markClass(name), textContent: name.trim()[0].toUpperCase(), attrs: { 'aria-hidden': 'true' } }),
    el('div', { className: 'service-info' },
      el('div', { className: 'service-name', textContent: name }),
      el('div', { className: 'service-about', textContent: about || '', title: about || '' })),
    el('div', { className: 'service-actions' }, ...actions));
}

function field(id, label, props = {}, hint) {
  return el('div', { className: 'form-group' },
    el('label', { htmlFor: id, textContent: label }),
    el('input', { id, ...props }),
    hint ? el('p', { className: 'field-hint', textContent: hint }) : null);
}

function serviceForm(fields, submitLabel, onSubmit) {
  const error = el('p', { className: 'field-error', hidden: true, attrs: { role: 'alert' } });
  const submit = el('button', { className: 'btn-primary', type: 'submit', textContent: submitLabel });
  const form = el('form', { className: 'service-form', on: { submit: async (e) => {
    e.preventDefault();
    error.hidden = true; submit.disabled = true;
    submit.innerHTML = '<span class="spinner" aria-hidden="true"></span> Подключаем…';
    try { await onSubmit(form); }
    catch (err) { error.textContent = err.message; error.hidden = false; submit.disabled = false; submit.textContent = submitLabel; }
  } } }, ...fields, error,
    el('div', { className: 'service-form-actions' },
      el('button', { className: 'btn-secondary', type: 'button', textContent: 'Отмена', on: { click: () => { sv.form = null; renderServices(); } } }),
      submit));
  return form;
}

function serviceActions(s) {
  if (sv.busy === s.id) return [el('span', { className: 'spinner', attrs: { 'aria-label': 'Подождите' } })];
  switch (s.state) {
    case 'connected': return [badge('Подключено', 'ok'), smallBtn('Отключить', () => disconnectService(s), 'btn-small-danger')];
    case 'soon': return [badge('Скоро', 'soon')];
    case 'pending': return [badge('Подключается…', 'soon')];
    case 'signin': return [smallBtn('Войти', () => connectService(s)), smallBtn('Убрать', () => disconnectService(s), 'btn-small-danger')];
    case 'failed': return [smallBtn('Попробовать ещё раз', () => connectService(s)), smallBtn('Убрать', () => disconnectService(s), 'btn-small-danger')];
    default: return [smallBtn('Подключить', () => connectService(s))];
  }
}

function renderServices() {
  const body = $('services-body');
  if (!sv.data) {
    body.replaceChildren(sv.error
      ? el('div', { className: 'error', textContent: sv.error })
      : el('div', { className: 'services-loading' }, el('span', { className: 'spinner' }), el('span', { textContent: 'Смотрим, что подключено…' })));
    return;
  }
  const nodes = [];
  if (sv.error) nodes.push(el('div', { className: 'error', textContent: sv.error, attrs: { role: 'alert' } }));

  nodes.push(el('div', { className: 'services-section', textContent: 'Ваша работа' }));
  const own = el('div', { className: 'service-list' },
    tile({ name: 'Task Manager', about: 'Ваши задачи, проекты, сроки и «Входящие»', mark: 'service-mark m0' }, badge('Подключено', 'ok')));
  const mail = sv.data.mail;
  if (mail) {
    own.append(mail.state === 'ok'
      ? tile({ name: 'Рабочая почта', about: mail.email, mark: 'service-mark m0' }, badge('Подключено', 'ok'), smallBtn('Отключить', disconnectMail, 'btn-small-danger'))
      : tile({ name: 'Рабочая почта', about: mail.email, mark: 'service-mark m0' },
          sv.form === 'mail' ? null : smallBtn('Подключить', () => { sv.form = 'mail'; sv.error = ''; renderServices(); $('mail-password')?.focus(); })));
    if (sv.form === 'mail' && mail.state !== 'ok') {
      own.append(serviceForm(
        [field('mail-password', `Пароль от почты ${mail.email}`, { type: 'password', autocomplete: 'off', required: true },
          'Пароль хранится на сервере в зашифрованном виде и нужен, чтобы Noos AI читал и отправлял письма от вашего имени.')],
        'Подключить почту',
        async (form) => {
          await svc('/mail', { method: 'POST', body: { password: form.querySelector('#mail-password').value } });
          sv.form = null; toast('Почта подключена'); await loadServices();
        }));
    }
  }
  // Навык «Сайты» включает администратор — здесь его видно, но подключить или отключить нельзя
  const sites = sv.data.sites || [];
  if (sites.length) {
    const term = (s) => s.until ? `${s.id} (до ${new Date(s.until).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })})` : s.id;
    const on = badge('Включено', 'ok'); on.title = 'Включает и выключает администратор';
    own.append(tile({ name: 'Правка сайтов', about: sites.map(term).join(', '), mark: 'service-mark m0' }, on));
  }
  nodes.push(own);

  nodes.push(el('div', { className: 'services-section', textContent: 'Другие сервисы' }));
  nodes.push(el('div', { className: 'service-list' }, ...sv.data.services.map(s => tile(s, ...serviceActions(s)))));

  if (sv.form === 'custom') {
    nodes.push(serviceForm([
      field('custom-name', 'Название', { type: 'text', required: true, maxLength: 40, placeholder: 'Например, CRM' }),
      field('custom-url', 'Адрес сервиса', { type: 'url', required: true, placeholder: 'https://…' }, 'Адрес для подключения помощников (MCP). Его даёт сам сервис или ваш администратор.'),
      field('custom-key', 'Ключ доступа (если есть)', { type: 'password', autocomplete: 'off' }, 'Если ключа нет, Noos AI попросит войти в сервис на «Экране Noos AI».')
    ], 'Добавить', async (form) => {
      const name = form.querySelector('#custom-name').value.trim();
      const r = await svc('/custom', { method: 'POST', body: { name, url: form.querySelector('#custom-url').value.trim(), key: form.querySelector('#custom-key').value } });
      sv.form = null;
      afterConnect({ name }, r);
      await loadServices();
    }));
  } else {
    nodes.push(el('div', { className: 'services-add' },
      el('button', { className: 'btn-secondary', type: 'button', html: `${icon('plus', 16)}Добавить другой сервис`,
        on: { click: () => { sv.form = 'custom'; sv.error = ''; renderServices(); $('custom-name')?.focus(); } } })));
  }
  body.replaceChildren(...nodes);
}

function afterConnect(s, r) {
  if (r.state === 'connected') toast(`«${s.name}» подключён`);
  else if (r.state === 'signin') startSignin(s, r);
  else toast('Сервис подключается — загляните в «Сервисы» через минуту');
}

async function connectService(s) {
  sv.busy = s.id; sv.error = ''; renderServices();
  try { afterConnect(s, await svc(`/${s.id}/connect`, { method: 'POST' })); }
  catch (e) { sv.error = `${s.name}: ${e.message}`; }
  sv.busy = null;
  await loadServices();
}

async function disconnectService(s) {
  if (!confirm(`Отключить «${s.name}»? Noos AI больше не сможет им пользоваться, пока вы не подключите снова.`)) return;
  sv.busy = s.id; sv.error = ''; renderServices();
  try { await svc(`/${s.id}/disconnect`, { method: 'POST' }); toast(`«${s.name}» отключён`); }
  catch (e) { sv.error = `${s.name}: ${e.message}`; }
  sv.busy = null;
  await loadServices();
}

async function disconnectMail() {
  if (!confirm('Отключить рабочую почту? Noos AI больше не сможет читать и отправлять письма.')) return;
  try { await svc('/mail', { method: 'DELETE' }); toast('Почта отключена'); }
  catch (e) { sv.error = e.message; }
  await loadServices();
}

// Вход в сервис: страница входа уже открыта в облачном браузере — показываем экран и ждём, пока человек войдёт
function endSignin() {
  clearInterval(signin?.timer);
  signin = null;
  $('signin-banner').hidden = true;
  $('screen-hint').hidden = false;
}

function startSignin(s, r) {
  if (signin) endSignin();
  const cur = { name: s.name, integrationID: r.integrationID, attemptID: r.attemptID };
  signin = cur;
  closeServices();
  openPanel('screen');
  $('signin-text').textContent = `Войдите в «${s.name}» на этом экране и разрешите доступ. Когда закончите, сервис подключится сам.`;
  $('signin-banner').hidden = false;
  $('screen-hint').hidden = true;
  cur.timer = setInterval(async () => {
    try {
      const { status } = await svc(`/attempt/${cur.integrationID}/${cur.attemptID}`);
      if (signin !== cur) return;
      if (status === 'complete') { endSignin(); toast(`«${cur.name}» подключён`); }
      else if (status === 'failed' || status === 'expired') { endSignin(); toast(`Не получилось войти в «${cur.name}». Попробуйте ещё раз в «Сервисах».`); }
    } catch { /* попробуем на следующем круге */ }
  }, 2500);
}

function cancelSignin() {
  const cur = signin;
  if (!cur) return;
  endSignin();
  svc(`/attempt/${cur.integrationID}/${cur.attemptID}`, { method: 'DELETE' }).catch(() => {});
}

// ─── Панель и боковая колонка ───────────────────────────────────────────────
function syncPanel() {
  const { open, tab } = state.panel;
  $('panel').hidden = !open;
  $('toggle-screen').setAttribute('aria-pressed', String(open && tab === 'screen'));
  $('toggle-files').setAttribute('aria-pressed', String(open && tab === 'files'));
  $('tab-screen').setAttribute('aria-selected', String(tab === 'screen'));
  $('tab-files').setAttribute('aria-selected', String(tab === 'files'));
  $('body-screen').hidden = tab !== 'screen';
  $('body-files').hidden = tab !== 'files';
  layoutPanel();
  if (screenWanted()) connectScreen(); else disconnectScreen();
  if (open && tab === 'files') loadFiles();
}
// Панель меняет ширину переписки — возвращаем её к последнему сообщению
const stickBottom = () => requestAnimationFrame(() => { const f = $('feed'); f.scrollTop = f.scrollHeight; });
function openPanel(tab) { state.panel.open = true; state.panel.tab = tab; syncPanel(); stickBottom(); }
// Закрытая панель в следующий раз открывается обычной: открывшись сама, развёрнутая закрыла бы переписку
function closePanel() { Object.assign(state.panel, { open: false, max: false, unread: false }); syncPanel(); stickBottom(); }
function togglePanel(tab) { if (state.panel.open && state.panel.tab === tab) closePanel(); else openPanel(tab); }

// ─── Ширина панели ──────────────────────────────────────────────────────────
// Облачному браузеру тесно в половине окна: панель можно растянуть за левый край или развернуть на всю ширину.
// Выбранную ширину помним в этом браузере; «на всю ширину» не запоминаем.
// CHAT_MIN: в более узкой переписке поле ввода сжимается так, что текст в нём рвётся посреди слова
const PANEL_MIN = 360, CHAT_MIN = 420, PANEL_SNAP = 64, PANEL_KEY = 'aip_panel_w';
const panelOverlay = () => matchMedia('(max-width: 1100px)').matches; // в узком окне панель лежит поверх переписки
const chatHidden = () => state.panel.open && state.panel.max;
const feedAtBottom = () => { const f = $('feed'); return f.scrollHeight - f.scrollTop - f.clientHeight < 120; };

function savedPanelWidth() {
  try { return Math.max(0, parseInt(localStorage.getItem(PANEL_KEY), 10) || 0); } catch { return 0; }
}
function savePanelWidth() {
  try {
    if (state.panel.width) localStorage.setItem(PANEL_KEY, String(state.panel.width)); else localStorage.removeItem(PANEL_KEY);
  } catch { /* приватный режим */ }
}

// Сколько панель может занять: в широком окне переписке остаётся не меньше CHAT_MIN, в узком панель и так лежит поверх неё.
// Обычная ширина (min(46%, 760px) в portal.css) доступна всегда: иначе в окне 1100–1270 панель сужалась бы рывком, едва тронешь ручку
function panelRoom() {
  const total = document.querySelector('.layout').clientWidth;
  const beside = Math.max(total - $('sidebar').offsetWidth - CHAT_MIN, Math.min(total * 0.46, 760));
  return { total, most: Math.max(PANEL_MIN, Math.floor(panelOverlay() ? total - 96 : beside)) };
}

// Старые версии noVNC следят только за размером окна, а не панели — просим подогнать картинку под новую ширину
let refitFrame = 0;
function refitScreen() {
  cancelAnimationFrame(refitFrame);
  refitFrame = requestAnimationFrame(() => { if (rfb) rfb.scaleViewport = true; });
}

// Развёрнутая панель закрывает переписку — кнопка возврата говорит, если там ждут ответа или помощник закончил
function renderBack() {
  const news = state.asks.length ? 'ask' : state.panel.unread ? 'done' : '';
  const btn = $('panel-back');
  if (btn.dataset.news === news) return;
  btn.dataset.news = news;
  btn.innerHTML = `${icon('back', 14)}${news === 'ask' ? 'Noos AI ждёт ответа' : news === 'done' ? 'Noos AI ответил' : 'К переписке'}`;
}

// Показать панель так, как записано в state.panel. Выбранная ширина не меняется — в тесном окне её только поджимаем
function layoutPanel() {
  const panel = $('panel');
  const { open, max, width } = state.panel;
  const { total, most } = panelRoom();
  panel.classList.toggle('max', max);
  if (width) panel.style.setProperty('--panel-w', `${Math.min(Math.max(width, PANEL_MIN), most)}px`);
  else panel.style.removeProperty('--panel-w');
  // Под развёрнутой панелью переписку не видно — с клавиатуры в неё тоже не попадают
  document.querySelector('.chat').inert = $('sidebar').inert = open && max;
  const btn = $('panel-expand');
  const title = max ? 'Вернуть как было' : 'Развернуть на всю ширину';
  if (btn.title !== title) {
    btn.title = title;
    btn.innerHTML = icon(max ? 'collapse' : 'expand', 18);
    btn.setAttribute('aria-pressed', String(max));
  }
  if (open) {
    const now = Math.round(panel.getBoundingClientRect().width);
    const bar = $('panel-resizer');
    bar.setAttribute('aria-valuemin', PANEL_MIN);
    bar.setAttribute('aria-valuemax', total);
    bar.setAttribute('aria-valuenow', now);
    bar.setAttribute('aria-valuetext', max ? 'На всю ширину' : `${Math.round(now / total * 100)}% ширины окна`);
  }
  renderBack();
  refitScreen();
}

// Сменить ширину или развернуть. Переписка, прижатая к низу, остаётся у последнего сообщения
function sizePanel({ width = state.panel.width, max = state.panel.max } = {}) {
  const stick = feedAtBottom();
  Object.assign(state.panel, { width, max });
  if (!max) state.panel.unread = false;
  layoutPanel();
  if (stick) $('feed').scrollTop = $('feed').scrollHeight;
}

// «К переписке»: в широком окне сворачиваем панель до прежней ширины, в узком она и свёрнутая лежит поверх переписки — закрываем
function backToChat() {
  if (panelOverlay()) closePanel(); else sizePanel({ max: false });
  document.querySelector('.toast')?.remove(); // «ответ в переписке» — человек уже в ней
  $('input').focus();
}

function initPanelSize() {
  const bar = $('panel-resizer');
  const reset = () => { sizePanel({ width: 0, max: false }); savePanelWidth(); };
  let drag = null;

  bar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag) return;
    const box = $('panel').getBoundingClientRect();
    drag = { id: e.pointerId, x: e.clientX, grip: e.clientX - box.left, right: box.right, pin: box.left, before: state.panel.width, moved: false };
    bar.setPointerCapture(e.pointerId);
    document.body.classList.add('panel-resizing');
  });
  bar.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moved && Math.abs(e.clientX - drag.x) < 4) return; // щелчок и двойной щелчок ширину не сдвигают
    drag.moved = true;
    const { most } = panelRoom();
    const edge = e.clientX - drag.grip;
    const want = drag.right - edge;
    // Дальше упора край за рукой не идёт, и вид меняет само движение: PANEL_SNAP влево — на всю ширину, столько же обратно — снова рядом с перепиской.
    // pin — откуда считаем: упор либо самая дальняя точка, куда рука дошла в нынешнем виде. Так обратный ход короткий, где бы панель ни «прилипла»
    let max = false;
    if (want > most) {
      max = state.panel.max;
      drag.pin = max ? Math.min(drag.pin, edge) : Math.max(drag.pin, edge);
      if (Math.abs(edge - drag.pin) > PANEL_SNAP) { max = !max; drag.pin = edge; }
    } else drag.pin = drag.right - most;
    sizePanel({ width: Math.round(Math.min(Math.max(want, PANEL_MIN), most)), max });
    // У развёрнутой панели линия идёт за указателем — видно, что ручку держат
    bar.style.transform = max ? `translateX(${Math.max(0, edge)}px)` : '';
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { moved, before } = drag;
    drag = null;
    document.body.classList.remove('panel-resizing');
    bar.style.transform = '';
    if (!moved) return;
    if (state.panel.max) sizePanel({ width: before }); // «вернуть как было» — к ширине до перетаскивания
    savePanelWidth();
  };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) bar.addEventListener(type, end);
  bar.addEventListener('dblclick', reset);

  // С клавиатуры: стрелки двигают край (с Shift — крупнее), Home и End — самая узкая и на всю ширину, Enter — обычная
  bar.addEventListener('keydown', (e) => {
    const { most } = panelRoom();
    const now = $('panel').getBoundingClientRect().width;
    const step = e.shiftKey ? 96 : 24;
    if (e.key === 'ArrowLeft') sizePanel(state.panel.max || now > most - 1 ? { max: true } : { width: Math.round(Math.min(now + step, most)) });
    else if (e.key === 'ArrowRight') sizePanel(state.panel.max ? { width: most, max: false } : { width: Math.round(Math.max(now - step, PANEL_MIN)) });
    else if (e.key === 'Home') sizePanel({ width: PANEL_MIN, max: false });
    else if (e.key === 'End') sizePanel({ max: true });
    else if (e.key === 'Enter') return reset();
    else return;
    e.preventDefault();
    savePanelWidth();
  });

  $('panel-expand').addEventListener('click', () => sizePanel({ max: !state.panel.max }));
  $('panel-back').addEventListener('click', backToChat);
  // Esc сворачивает развёрнутую панель. У окон и меню свой Esc, а из облачного браузера клавиша должна уйти на сайт.
  // Слушаем на погружении: к этому моменту окно или меню ещё не успели закрыться своим обработчиком
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !chatHidden()) return;
    if (!$('services-modal').hidden || !$('share-modal').hidden || !$('model-menu').hidden) return;
    if ($('screen-view').contains(document.activeElement)) return;
    sizePanel({ max: false });
  }, true);
  window.addEventListener('resize', layoutPanel);

  state.panel.width = savedPanelWidth();
  layoutPanel();
}

function closeSidebar() { $('sidebar').classList.remove('open'); $('backdrop').classList.remove('open'); }
function toggleSidebar() { const open = $('sidebar').classList.toggle('open'); $('backdrop').classList.toggle('open', open); }

// ─── Запуск ─────────────────────────────────────────────────────────────────
function initStatic() {
  $('logo-mark').innerHTML = icon('sparkles', 20);
  $('menu-btn').innerHTML = icon('menu', 20);
  $('toggle-screen').innerHTML = `${icon('screen', 16)}<span>Экран Noos AI</span>`;
  $('toggle-files').innerHTML = `${icon('folder', 16)}<span>Файлы</span>`;
  $('logout-btn').innerHTML = `${icon('logout', 16)}<span>Выйти</span>`;
  $('new-chat').innerHTML = `${icon('plus', 16)}Новый разговор`;
  $('attach-btn').innerHTML = icon('paperclip', 20);
  $('send-btn').innerHTML = icon('send', 18);
  $('panel-close').innerHTML = icon('x', 18);
  $('upload-btn').innerHTML = `${icon('upload', 14)}Загрузить`;
  $('services-btn').innerHTML = `${icon('grid', 16)}<span>Сервисы</span>`;
  $('services-close').innerHTML = icon('x', 20);
  $('services-btn').addEventListener('click', openServices);
  $('services-close').addEventListener('click', closeServices);
  $('services-modal').addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) closeServices(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('services-modal').hidden) closeServices(); });
  $('signin-cancel').addEventListener('click', cancelSignin);
  $('share-btn').innerHTML = `${icon('share', 16)}<span>Поделиться</span>`;
  $('share-btn').addEventListener('click', () => openShare(state.sessions.find(s => s.id === state.currentId)));
  $('share-close').innerHTML = icon('x', 20);
  $('share-close').addEventListener('click', closeShare);
  $('share-modal').addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) closeShare(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('share-modal').hidden) closeShare(); });

  $('menu-btn').addEventListener('click', toggleSidebar);
  $('backdrop').addEventListener('click', closeSidebar);
  $('new-chat').addEventListener('click', newChat);
  $('toggle-screen').addEventListener('click', () => togglePanel('screen'));
  $('toggle-files').addEventListener('click', () => togglePanel('files'));
  $('tab-screen').addEventListener('click', () => openPanel('screen'));
  $('tab-files').addEventListener('click', () => openPanel('files'));
  $('panel-close').addEventListener('click', closePanel);
  initPanelSize();
  $('logout-btn').addEventListener('click', async () => { await fetch('/api/logout', { method: 'POST' }); toLogin(); });
  $('stop-btn').addEventListener('click', stop);

  if (canDictate) {
    $('mic-btn').innerHTML = icon('mic', 20);
    $('mic-btn').hidden = false;
    $('mic-btn').addEventListener('click', () => (dictation ? stopDictation() : startDictation()));
  }
  renderModel();
  $('model-btn').addEventListener('click', () => toggleModelMenu());
  document.addEventListener('mousedown', (e) => { if (!$('model-menu').hidden && !e.target.closest('.model-picker')) toggleModelMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('model-menu').hidden) { toggleModelMenu(false); $('model-btn').focus(); } });

  const input = $('input');
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(input.value); }
  });
  $('composer').addEventListener('submit', (e) => { e.preventDefault(); send(input.value); });

  $('attach-btn').addEventListener('click', () => $('attach-input').click());
  $('attach-input').addEventListener('change', (e) => { attach(e.target.files); e.target.value = ''; });
  $('upload-btn').addEventListener('click', () => $('upload-input').click());
  $('upload-input').addEventListener('change', (e) => { uploadToPanel(e.target.files); e.target.value = ''; });
  for (const view of ['talk', 'all']) $(`files-${view}`).addEventListener('click', () => { state.filesView = view; loadFiles(); });

  // Перетаскивание: на список файлов — в открытую папку, на переписку — приложить к сообщению
  const dropZone = (node, onDrop, cls) => {
    node.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); if (cls) node.classList.add(cls); } });
    node.addEventListener('dragleave', () => cls && node.classList.remove(cls));
    node.addEventListener('drop', (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault(); if (cls) node.classList.remove(cls);
      onDrop(e.dataTransfer.files);
    });
  };
  dropZone($('body-files'), (files) => { if (!reading()) uploadToPanel(files); }, 'files-drop');
  dropZone(document.querySelector('.chat'), attach);

  document.addEventListener('visibilitychange', () => {
    if (screenWanted()) connectScreen(); else disconnectScreen();
    if (!document.hidden && state.currentId) scheduleRefetch(0);
    if (!document.hidden) loadShares();
    checkVersion();
  });
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, onAction, { capture: true, passive: true });
  for (const type of ['pointermove', 'wheel', 'touchmove']) document.addEventListener(type, () => { lastSeen = Date.now(); }, { capture: true, passive: true });
  // Пока человек что-то делает на странице, рабочее место не засыпает. Ушёл — перестаём его держать и отключаем экран помощника.
  setInterval(() => {
    checkVersion();
    if (!document.hidden) loadShares(); // не поделились ли со мной чем-то новым (рабочее место это не будит)
    if (state.asleep) return;
    if (isPresent()) fetch(guest() ? `${sharedBase()}/ping` : '/api/ping', { method: 'POST', headers: { 'X-Portal-Wake': 'user' } }).catch(() => {});
    else if (rfb && !document.hidden) { screenPaused = true; disconnectScreen(); }
  }, 60000);
}

// Новая версия портала после выкладки: открытая вкладка и приложение на телефоне перезагружаются сами, как только это никому
// не мешает — помощник не отвечает и не ждёт ответа на вопрос, в поле ввода пусто, ничего не приложено, человек не диктует.
// Иначе пробуем при следующей проверке (раз в минуту и когда страницу снова открыли).
const PAGE_V = new URL(import.meta.url).searchParams.get('v');
let pageOutdated = false;
const quietForReload = () => !state.busy && !state.pendingUser && !state.asks.length && !dictation
  && !$('input').value.trim() && !state.attachments.length;
async function checkVersion() {
  if (!PAGE_V) return;
  try {
    if (!pageOutdated) {
      const { v } = await (await fetch('/api/version', { cache: 'no-store' })).json();
      pageOutdated = Boolean(v) && v !== PAGE_V;
    }
    if (pageOutdated && quietForReload()) location.reload();
  } catch { /* шлюз перезапускается — проверим в следующий раз */ }
}

async function boot() {
  const cover = $('cover');
  const fail = (title, text) => {
    cover.querySelector('.spinner').hidden = true;
    $('cover-title').textContent = title; $('cover-text').textContent = text;
    $('cover-retry').hidden = false;
  };
  $('cover-retry').onclick = () => {
    cover.querySelector('.spinner').hidden = false; $('cover-retry').hidden = true;
    $('cover-title').textContent = 'Готовим всё к работе…'; $('cover-text').textContent = 'Обычно это занимает до полминуты.';
    boot();
  };
  try {
    const r = await fetch('/api/me');
    if (r.status === 401) return toLogin();
    state.me = await r.json();
    const name = state.me.user.name || state.me.user.email;
    $('user-name').textContent = name;
    $('avatar').textContent = (name.trim()[0] || '?').toUpperCase();
    $('user-chip').hidden = false;
  } catch {
    return fail('Нет связи с сервером', 'Проверьте интернет и попробуйте ещё раз.');
  }
  try {
    await start();
  } catch (e) {
    return fail('Не получилось начать', e.message);
  }
  cover.hidden = true;
  connectEvents();
  loadPeople();
  await Promise.all([loadSessions(), loadShares()]);
  loadModelState();
  render();
  $('input').focus();
}

initStatic();
render();
boot();
