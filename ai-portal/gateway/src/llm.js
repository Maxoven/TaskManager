// Прокси моделей для сред: /deepseek/v1/chat/completions, /zai/v1/chat/completions и /giga/v1/chat/completions (GigaChat, через gigachat.js),
// а также /mcp/taskmanager (Task Manager и почта), /mcp/web (поиск в интернете через DeepSeek), /mcp/sites (правка и выкладка
// сайтов — только тем, кому включил администратор), /mcp/agents (агенты по расписанию), /mcp/images (картинки OpenAI) и выход сред на сайты (egress.js):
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
const { handleAgentsMcp } = require('./agentsMcp');
const { handleImagesMcp } = require('./imagesMcp');
const egress = require('./egress');
const gigachat = require('./gigachat');
const { isSuggest } = require('./suggest');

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

// Картинку, нарисованную моделью, кладём человеку в «Мои файлы/Картинки»; возвращаем путь от рабочей папки.
// Скобок и разметки в названии быть не должно: путь попадает в ![подпись](путь). Картинки, готовые в одну секунду, нумеруем.
const savedNames = new Map(); // название → когда выдали
function imageName(userId, name, ext) {
  const d = new Date(Date.now() + 3 * 3600 * 1000).toISOString(); // московское время в названии
  const title = String(name).normalize('NFC').replace(/[\u0000-\u001f\u007f/\\()[\]<>*_`~:"|?!#%]+/g, ' ').replace(/\s+/g, ' ').replace(/^[ .]+/, '').slice(0, 60).trim() || 'Картинка';
  const stem = `${title} ${d.slice(0, 10)} ${d.slice(11, 19).replace(/:/g, '-')}`;
  for (const [k, at] of savedNames) if (Date.now() - at > 5000) savedNames.delete(k);
  let file = `${stem}.${ext}`;
  for (let n = 2; savedNames.has(`${userId}/${file}`); n++) file = `${stem}-${n}.${ext}`;
  savedNames.set(`${userId}/${file}`, Date.now());
  return file;
}
async function saveImage(userId, buffer, { name = 'Картинка', ext = 'jpg' } = {}) {
  const ep = await containers.endpoint(userId);
  if (!ep) throw new Error('среда не запущена');
  const where = `Мои файлы/Картинки/${imageName(userId, name, ext)}`;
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
  if (!empty) { limitedUntil.delete(providerId); return void emptySince.delete(providerId); }
  if (!emptySince.has(providerId)) console.error(`[llm] у «${providerId}» закончился оплаченный запас — нужно пополнить баланс`);
  emptySince.set(providerId, Date.now());
}

// Лимит запросов тарифа на окно времени: Z.ai отвечает 429 с кодом 1308 «Usage limit reached for 5 hour. Your limit will
// reset at 2026-12-11 03:17:29». Деньги есть, модель вернётся сама — страница говорит человеку, когда, и предлагает другую.
// Время сброса Z.ai пишет по Пекину (UTC+8): по журналу окно открылось в 14:17 UTC, сброс назначен на «03:17».
const LIMIT_RE = /usage limit reached|"code"\s*:\s*"?1308/i;
const LIMIT_TEXT = 'У этой модели исчерпан лимит запросов по тарифу. Попросите человека выбрать другую модель рядом с полем ввода.';
const limitedUntil = new Map(); // поставщик → { until: когда лимит снимется (мс, 0 — неизвестно), seen: когда узнали }
const isLimit = (status, text) => status === 429 && LIMIT_RE.test(text || '');
function noteLimit(providerId, text) {
  const m = /reset at (\d{4}-\d\d-\d\d)[ T](\d\d:\d\d(?::\d\d)?)/i.exec(text || '');
  const at = m ? Date.parse(`${m[1]}T${m[2]}+08:00`) : NaN;
  const until = Number.isFinite(at) && at > Date.now() && at - Date.now() < 7 * 24 * 3600e3 ? at : 0;
  if (!limitedUntil.has(providerId)) console.error(`[llm] у «${providerId}» исчерпан лимит тарифа до ${until ? new Date(until).toISOString() : '?'}`);
  limitedUntil.set(providerId, { until, seen: Date.now() });
}
// Поставщик → время снятия лимита (0 — неизвестно). Без времени запись гаснет, как и запись о запасе, через NO_BALANCE_TTL
function limitedProviders() {
  const now = Date.now();
  for (const [id, l] of limitedUntil) if (l.until ? now >= l.until : now - l.seen > NO_BALANCE_TTL) limitedUntil.delete(id);
  return [...limitedUntil].map(([id, l]) => [id, l.until]);
}

function emptyProviders() {
  const now = Date.now();
  for (const [id, at] of emptySince) if (now - at > NO_BALANCE_TTL) emptySince.delete(id);
  return [...emptySince.keys()];
}

const bearer = (req) => verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));

async function handle(req, res) {
  if (egress.handleHttp(req, res)) return; // среда открывает сайт по http:// через прокси
  if (req.url === '/mcp/taskmanager' || req.url === '/mcp/web' || req.url === '/mcp/sites' || req.url === '/mcp/agents' || req.url === '/mcp/images') {
    const uid = bearer(req);
    if (uid === null) return send(res, 401, 'Неверный токен среды');
    containers.touch(uid);
    let raw;
    try { raw = await readBody(req); } catch (e) { return send(res, e.status || 400, e.message); }
    if (req.url === '/mcp/sites') return handleSitesMcp(req, res, uid, raw);
    if (req.url === '/mcp/agents') return handleAgentsMcp(req, res, uid, raw);
    if (req.url === '/mcp/images') return handleImagesMcp(req, res, uid, raw, { log: logUsage, saveImage });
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
  // Уровень по умолчанию — low, как на странице. OpenCode присылает запрос без уровня, когда у разговора вариант «default»:
  // разговор начат на странице, открытой до появления уровней (вкладку не перезагружали, приложение на телефоне), а также
  // подручные и заголовки. Без уровня GLM думает по-своему долго: шаг 30–45 с и 3–4 тыс. знаков размышлений вместо 3–10 с.
  if (provider.adapter !== 'gigachat' && !body.reasoning_effort && body.thinking?.type !== 'disabled') body.reasoning_effort = 'low';
  // Уровень размышлений, который OpenCode поставил по варианту модели у разговора (low / high), — в журнал расхода
  const effort = body.thinking?.type === 'disabled' ? { effort: 'none' } : body.reasoning_effort ? { effort: body.reasoning_effort } : {};
  // Подсказка следующего сообщения (suggest.js): помечаем в журнале и ограничиваем длину. Остальное в запросе не меняем:
  // с другим уровнем размышлений модель не узнаёт разговор и читает его мимо кеша
  if (isSuggest(body)) { effort.kind = 'suggest'; body.max_tokens = 3000; }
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

  let upstream;
  try {
    upstream = await fetch(`${provider.base}/${apiPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.key}` },
      body: JSON.stringify(body),
      signal: ac.signal
    });
  } catch (e) {
    logUsage({ user: userId, provider: providerId, model: body.model, error: e.message });
    return send(res, 502, `Модель недоступна: ${e.message}`);
  }

  // Отказ поставщика короткий — читаем его целиком, чтобы понять причину
  if (upstream.status >= 400) {
    const text = await upstream.text().catch(() => '');
    const empty = isNoBalance(upstream.status, text);
    const limit = !empty && isLimit(upstream.status, text);
    if (empty) noteBalance(providerId, true);
    if (limit) noteLimit(providerId, text);
    logUsage({ user: userId, provider: providerId, model: body.model, status: upstream.status, ms: Date.now() - started, ...effort,
      error: empty ? 'нет оплаченного запаса' : text.replace(/\s+/g, ' ').slice(0, 300) });
    // 402 вместо 429: агент не повторяет такой запрос по нескольку раз, и человек сразу видит причину
    if (empty) return send(res, 402, NO_BALANCE_TEXT);
    if (limit) return send(res, 402, LIMIT_TEXT);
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
      user: userId, provider: providerId, model: body.model, status: upstream.status, ms: Date.now() - started, ...effort,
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

module.exports = { startLlmProxy, emptyProviders, limitedProviders };
