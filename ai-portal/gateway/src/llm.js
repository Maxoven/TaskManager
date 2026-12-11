// Прокси моделей для сред: /deepseek/v1/chat/completions, /zai/v1/chat/completions и /giga/v1/chat/completions (GigaChat, через gigachat.js),
// а также /mcp/taskmanager (Task Manager и почта), /mcp/web (поиск в интернете через DeepSeek), /mcp/sites (правка и выкладка
// сайтов — только тем, кому включил администратор) и выход сред на сайты (egress.js):
// среды используют этот же порт как обычный веб-прокси.
// Проверяет токен среды и модель из разрешённого списка, подставляет настоящий ключ, пишет расход по людям.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const config = require('./config');
const { verifyToken } = require('./tokens');
const containers = require('./containers');
const { handleTaskmanagerMcp } = require('./taskmanagerMcp');
const { handleWebMcp } = require('./webMcp');
const { handleSitesMcp } = require('./sitesMcp');
const egress = require('./egress');
const gigachat = require('./gigachat');

const MAX_BODY = 30 * 1024 * 1024;
const ALLOWED_PATHS = new Set(['chat/completions']);

function send(res, status, error) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message: error, type: 'aiportal' } }));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Запрос слишком большой'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

fs.mkdirSync(path.dirname(config.llm.usageLog), { recursive: true });
function logUsage(entry) {
  fs.appendFile(config.llm.usageLog, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', () => {});
}

// Ищем usage в потоке SSE (последний чанк при stream_options.include_usage) или в обычном JSON
function usageScanner() {
  let tail = ''; let usage = null;
  return {
    push(text) {
      tail = (tail + text).slice(-20000);
      const re = /"usage"\s*:\s*(\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})/g;
      let m; while ((m = re.exec(tail))) { try { usage = JSON.parse(m[1]); } catch { /* неполный */ } }
    },
    get usage() { return usage; }
  };
}

// Картинку, нарисованную моделью, кладём человеку в «Мои файлы/Картинки»; возвращаем путь от рабочей папки
async function saveImage(userId, buffer) {
  const ep = await containers.endpoint(userId);
  if (!ep) throw new Error('среда не запущена');
  const d = new Date(Date.now() + 3 * 3600 * 1000).toISOString(); // московское время в названии
  const where = `Мои файлы/Картинки/Картинка ${d.slice(0, 10)} ${d.slice(11, 19).replace(/:/g, '-')}.jpg`;
  const r = await fetch(`http://${ep.ip}:4096/api/experimental/fs/write?path=${encodeURIComponent(`/home/user/workspace/${where}`)}`, {
    method: 'POST', body: buffer, signal: AbortSignal.timeout(30000),
    headers: { Authorization: 'Basic ' + Buffer.from(`opencode:${ep.password}`).toString('base64'), 'Content-Type': 'application/octet-stream' }
  });
  if (!r.ok) throw new Error(`запись файла: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return where;
}

// ─── Закончился оплаченный запас у поставщика модели ────────────────────────
// Поставщик отвечает на это по-разному (Z.ai — 429 «Insufficient balance or no resource package», DeepSeek и GigaChat — 402).
// Запоминаем, у кого запас кончился: страница по этому объясняет человеку, почему помощник не ответил, и предлагает другую модель.
// Первый удачный ответ запись снимает; если модель никто не пробует, запись гаснет сама — вдруг запас уже пополнили.
const NO_BALANCE_TTL = 30 * 60 * 1000;
const NO_BALANCE_RE = /insufficient balance|no resource package|余额不足|payment required|arrearage|billing/i;
const NO_BALANCE_TEXT = 'У этой модели закончился оплаченный запас. Попросите человека выбрать другую модель рядом с полем ввода.';
const emptySince = new Map(); // поставщик → когда он ответил, что запас кончился
const isNoBalance = (status, text) => status === 402 || (status === 429 && NO_BALANCE_RE.test(text || ''));
function noteBalance(providerId, empty) {
  if (!empty) return void emptySince.delete(providerId);
  if (!emptySince.has(providerId)) console.error(`[llm] у «${providerId}» закончился оплаченный запас — нужно пополнить баланс`);
  emptySince.set(providerId, Date.now());
}
function emptyProviders() {
  const now = Date.now();
  for (const [id, at] of emptySince) if (now - at > NO_BALANCE_TTL) emptySince.delete(id);
  return [...emptySince.keys()];
}

// ─── Размышления по шагам ───────────────────────────────────────────────────
// OpenCode не передаёт моделям, сколько думать, и GLM с DeepSeek размышляют перед каждым шагом — даже когда шаг рутинный:
// открыть следующую страницу, нажать кнопку, сохранить файл. Каждый шаг проходит через этот прокси, и он решает сам:
// думать — на первом шаге после сообщения человека (план), после ошибки инструмента и раз в thinkEvery шагов
// (свериться, туда ли идёт работа); остальные шаги — без размышлений. Запросы без инструментов (названия разговоров,
// сжатие истории) не трогаем. Если поставщик откажет в запросе с выключенными размышлениями, повторяем его как был
// и час больше не переключаем у этого поставщика. «Глубокое размышление» — вариант модели deep у разговора
// (opencode.json): шаги такого разговора OpenCode шлёт с заголовком X-Aiportal-Deep: 1, и модель думает на каждом шаге,
// а к её инструкции добавляется DEEP_NOTE.
const THINK_PROVIDERS = new Set(['deepseek', 'zai']);
const TOOL_ERROR_RE = /\b(error|errors|failed|failure|exception|traceback|timed? ?out|not found|denied|refused|invalid)\b|ошибк|не удалось|не получилось|не найден/i;
const NO_SWITCH_MS = 60 * 60 * 1000;
const noSwitchUntil = new Map(); // поставщик → до какого времени не переключаем
const partsText = (c) => typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => p?.text || '').join(' ') : '';

const DEEP_NOTE = '\n\nThe person switched on deep thinking for this task. Work thoroughly: compare several sources, '
  + 'think through the options, check the result before you answer.';

function thinkingPlan(providerId, body, deep = false) {
  if (!THINK_PROVIDERS.has(providerId)) return null;
  if (body.thinking !== undefined || !Array.isArray(body.tools) || !body.tools.length || !Array.isArray(body.messages)) return null;
  if (deep) return 'deep';
  if (!config.llm.adaptiveThinking) return null;
  if ((noSwitchUntil.get(providerId) || 0) > Date.now()) return null;
  const msgs = body.messages;
  let start = msgs.length - 1;
  while (start >= 0 && msgs[start].role !== 'user') start--;
  const steps = msgs.slice(start + 1).filter(m => m.role === 'assistant').length;
  if (steps === 0) return 'plan';
  const results = [];
  for (let i = msgs.length - 1; i > start && msgs[i].role === 'tool'; i--) results.push(msgs[i]);
  if (!results.length) return 'plan';
  if (results.some(m => TOOL_ERROR_RE.test(partsText(m.content).slice(0, 600)))) return 'error';
  if (steps % config.llm.thinkEvery === 0) return 'check';
  return 'fast';
}

// Указание работать тщательно — в конец инструкции модели (первое системное сообщение)
function addDeepNote(messages) {
  const sys = messages.find(m => m.role === 'system');
  if (!sys) return void messages.unshift({ role: 'system', content: DEEP_NOTE.trim() });
  if (typeof sys.content === 'string') sys.content += DEEP_NOTE;
  else if (Array.isArray(sys.content)) sys.content.push({ type: 'text', text: DEEP_NOTE.trim() });
}

const bearer = (req) => verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));

async function handle(req, res) {
  if (egress.handleHttp(req, res)) return; // среда открывает сайт по http:// через прокси
  if (req.url === '/mcp/taskmanager' || req.url === '/mcp/web' || req.url === '/mcp/sites') {
    const uid = bearer(req);
    if (uid === null) return send(res, 401, 'Неверный токен среды');
    containers.touch(uid);
    let raw;
    try { raw = await readBody(req); } catch (e) { return send(res, e.status || 400, e.message); }
    if (req.url === '/mcp/sites') return handleSitesMcp(req, res, uid, raw);
    return req.url === '/mcp/web' ? handleWebMcp(req, res, uid, raw, logUsage) : handleTaskmanagerMcp(req, res, uid, raw);
  }
  const m = /^\/(deepseek|zai|giga)\/v1\/(.+?)(\?.*)?$/.exec(req.url);
  if (!m) return send(res, 404, 'Not found');
  const [, providerId, apiPath] = m;
  const provider = config.llm.providers[providerId];
  if (req.method !== 'POST' || !ALLOWED_PATHS.has(apiPath)) return send(res, 404, 'Not found');

  const userId = bearer(req);
  if (userId === null) return send(res, 401, 'Неверный токен среды');
  if (!provider.key) return send(res, 503, `Ключ ${providerId} не настроен`);

  let body;
  try {
    body = JSON.parse((await readBody(req)).toString('utf8'));
  } catch (e) {
    return send(res, e.status || 400, e.status ? e.message : 'Некорректный JSON');
  }
  if (provider.aliases?.[body.model]) body.model = provider.aliases[body.model];
  if (!provider.models.includes(body.model)) {
    return send(res, 403, `Модель ${body.model} недоступна. Разрешены: ${provider.models.join(', ')}`);
  }
  if (body.stream) body.stream_options = { ...(body.stream_options || {}), include_usage: true };

  containers.touch(userId);
  const started = Date.now();
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ac.abort(); });

  if (provider.adapter === 'gigachat') {
    // У GigaChat свой формат и очередь по одному запросу; пока человек ждёт очереди, среду не усыпляем
    const waiting = setInterval(() => containers.touch(userId), 30000);
    try {
      return await gigachat.handle({
        provider, body, res, signal: ac.signal,
        onChunk: () => containers.touch(userId),
        saveImage: (buffer) => saveImage(userId, buffer),
        onDone: ({ status, usage, error }) => {
          if (status === 200 || status === 402) noteBalance(providerId, status === 402);
          logUsage({
            user: userId, provider: providerId, model: body.model, status, error, ms: Date.now() - started,
            prompt_tokens: usage?.prompt_tokens, completion_tokens: usage?.completion_tokens, cached_tokens: usage?.precached_prompt_tokens
          });
        }
      });
    } finally { clearInterval(waiting); }
  }

  const think = thinkingPlan(providerId, body, req.headers['x-aiportal-deep'] === '1');
  if (think === 'fast') body.thinking = { type: 'disabled' };
  if (think === 'deep') addDeepNote(body.messages);
  const ask = () => fetch(`${provider.base}/${apiPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.key}` },
    body: JSON.stringify(body),
    signal: ac.signal
  });
  let upstream;
  try {
    upstream = await ask();
    if (think === 'fast' && upstream.status === 400) {
      // Поставщик не принял выключенные размышления — повторяем запрос как был
      const refusal = (await upstream.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
      delete body.thinking;
      upstream = await ask();
      if (upstream.ok) {
        noSwitchUntil.set(providerId, Date.now() + NO_SWITCH_MS);
        console.error(`[llm] «${providerId}» не принимает выключенные размышления, час думает на каждом шаге: ${refusal}`);
      }
    }
  } catch (e) {
    logUsage({ user: userId, provider: providerId, model: body.model, error: e.message });
    return send(res, 502, `Модель недоступна: ${e.message}`);
  }
  const thinkNote = think ? { think: think === 'fast' ? (body.thinking ? 'off' : 'refused') : think } : {};

  // Отказ поставщика короткий — читаем его целиком, чтобы понять причину
  if (upstream.status >= 400) {
    const text = await upstream.text().catch(() => '');
    const empty = isNoBalance(upstream.status, text);
    if (empty) noteBalance(providerId, true);
    logUsage({ user: userId, provider: providerId, model: body.model, status: upstream.status, ms: Date.now() - started, ...thinkNote,
      error: empty ? 'нет оплаченного запаса' : text.replace(/\s+/g, ' ').slice(0, 300) });
    // 402 вместо 429: агент не повторяет такой запрос по нескольку раз, и человек сразу видит причину
    if (empty) return send(res, 402, NO_BALANCE_TEXT);
    res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') || 'application/json' });
    return res.end(text);
  }
  noteBalance(providerId, false);

  const headers = { 'Content-Type': upstream.headers.get('content-type') || 'application/json' };
  if (body.stream) Object.assign(headers, { 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  res.writeHead(upstream.status, headers);

  const scan = usageScanner();
  const decoder = new TextDecoder();
  const stream = Readable.fromWeb(upstream.body);
  stream.on('data', chunk => {
    scan.push(decoder.decode(chunk, { stream: true }));
    containers.touch(userId);
    res.write(chunk);
  });
  stream.on('end', () => {
    res.end();
    const u = scan.usage || {};
    logUsage({
      user: userId, provider: providerId, model: body.model, status: upstream.status, ms: Date.now() - started, ...thinkNote,
      prompt_tokens: u.prompt_tokens, completion_tokens: u.completion_tokens,
      cached_tokens: u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens
    });
  });
  stream.on('error', e => {
    if (!res.headersSent) send(res, 502, e.message); else res.end();
  });
}

function startLlmProxy() {
  const server = http.createServer((req, res) => {
    handle(req, res).catch(e => {
      console.error('[llm]', e);
      if (!res.headersSent) send(res, 500, 'Ошибка прокси моделей'); else res.end();
    });
  });
  egress.startEgress(server); // выход сред в интернет: CONNECT на этом же порту
  server.requestTimeout = 0;
  server.headersTimeout = 60000;
  server.listen(config.llm.port, config.llm.host, () =>
    console.log(`[llm] прокси моделей на ${config.llm.host}:${config.llm.port}`));
  server.on('error', e => {
    // Сеть aiportal поднимает Docker; если шлюз стартовал раньше — пробуем снова
    console.error('[llm] не удалось открыть порт:', e.message, '— повтор через 5 с');
    setTimeout(() => server.listen(config.llm.port, config.llm.host), 5000);
  });
}

module.exports = { startLlmProxy, emptyProviders, thinkingPlan };
