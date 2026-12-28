// Картинки для помощника: MCP-сервер «images» — нарисовать (create), изменить фото или картинку (edit), короткая
// зацикленная анимация GIF (animate). Рисует OpenAI (GPT Image 2.6) ключом шлюза OPENAI_API_KEY: в среду ключ не попадает.
// Среда обращается к http://172.30.0.1:3210/mcp/images со своим токеном. Из России OpenAI не отвечает, поэтому запрос идёт
// тем же путём, что и зарубежные сайты сред, — через туннель (egress.js). Готовый файл шлюз кладёт в «Мои файлы/Картинки».
// Видео здесь нет: OpenAI закрыла Videos API и Sora 24 сентября 2026 года, замены не предложила.
const http = require('http');
const tls = require('tls');
const config = require('./config');
const containers = require('./containers');
const egress = require('./egress');
const { serveJsonRpc } = require('./webMcp');

const PROMPT_MAX = 8000;
const FILES_MAX = 8;
const FILES_BYTES = 40 * 1024 * 1024;  // все исходные картинки одной просьбы вместе
const ANSWER_BYTES = 80 * 1024 * 1024;
const TIMEOUT_MS = 5 * 60 * 1000;      // сложная картинка рисуется до двух минут
const DAY_MS = 24 * 3600 * 1000;

const SHAPES = { square: '1024x1024', landscape: '1536x1024', portrait: '1024x1536', wide: '1536x864', tall: '864x1536' };
// Черновик рисует Flare (быстрее), остальное — Sunburst (точнее в деталях и надписях); цена у них одинаковая
const QUALITY = {
  draft: { model: 'gpt-image-2.6-flare', quality: 'low', complexity: 'low' },
  normal: { model: 'gpt-image-2.6-sunburst', quality: 'medium' },
  best: { model: 'gpt-image-2.6-sunburst', quality: 'xhigh' }
};

const NOTE = 'Takes from a few seconds to two minutes. The picture is saved to «Мои файлы/Картинки»; the answer has a line that shows it in the chat — '
  + 'copy that line into your reply unchanged. You do not see the picture yourself, so do not claim what exactly came out. Every call costs money: '
  + 'make one picture unless the person asks for several.';
const prompt = (text) => ({ type: 'string', description: text });
const shape = { type: 'string', enum: Object.keys(SHAPES), description: 'square 1:1, landscape 3:2, portrait 2:3, wide 16:9, tall 9:16' };
const quality = { type: 'string', enum: Object.keys(QUALITY), description: 'normal (default) fits almost everything; draft — a quick sketch; best — only when the person asks for top quality or print, it costs twice as much' };
const name = { type: 'string', description: 'Short file name in the person\'s language, without extension, e.g. «Логотип кафе»' };
const transparent = { type: 'boolean', description: 'Transparent background (PNG) — for logos, icons, stickers' };
const files = (text) => ({ type: 'array', items: { type: 'string' }, minItems: 1, maxItems: FILES_MAX, description: `${text} Paths inside ~/workspace, e.g. «Мои файлы/фото.jpg». PNG, JPEG or WebP.` });
const annotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };

const TOOLS = [
  {
    name: 'create', annotations,
    description: `Draw a picture from a description: illustration, photo, logo, banner, card, poster with text. ${NOTE}`,
    inputSchema: {
      type: 'object', required: ['prompt'],
      properties: {
        prompt: prompt('What to draw, in detail: subject, setting, style, light, colours, composition. Put text that must appear on the picture in quotes, exactly as it should be written.'),
        shape, quality, transparent, name
      }
    }
  },
  {
    name: 'edit', annotations,
    description: `Change existing pictures or make a new one out of them: replace the background, remove or add an object, restyle, put a product from a photo into a scene. The original files stay as they are. ${NOTE}`,
    inputSchema: {
      type: 'object', required: ['files', 'prompt'],
      properties: {
        files: files('Source pictures; the main one first.'),
        prompt: prompt('What to change and what must stay exactly as it is.'),
        shape: { ...shape, description: `${shape.description}. Omit to let the model choose by the source picture.` }, quality, transparent, name
      }
    }
  },
  {
    name: 'animate', annotations,
    description: `Make a short looping animation (GIF, up to 16 frames, no sound). This is not video: there is no video generation here, say so honestly if the person asks for a real video. ${NOTE}`,
    inputSchema: {
      type: 'object', required: ['prompt'],
      properties: {
        prompt: prompt('Subject, what moves and how, and how the loop closes.'),
        files: files('Optional still pictures to animate or to follow.'),
        frames: { type: 'integer', minimum: 2, maximum: 16, description: 'Number of frames (default 9)' },
        frame_ms: { type: 'integer', minimum: 20, maximum: 2000, description: 'How long each frame stays, milliseconds (default 200)' },
        quality, name
      }
    }
  }
];

class ToolError extends Error {}

// ─── Сколько картинок человек нарисовал за сутки ────────────────────────────
// Каждая картинка стоит денег: предел защищает от помощника, который зациклился. Место занимаем до запроса,
// иначе несколько картинок, заказанных разом, проскочат мимо предела. Счёт в памяти: перезапуск шлюза его обнуляет.
const drawn = new Map(); // человек → отметки времени
function reserve(userId) {
  const now = Date.now();
  const list = (drawn.get(userId) || []).filter(m => now - m.at < DAY_MS);
  drawn.set(userId, list);
  if (list.length >= config.images.perUserDay) {
    throw new ToolError(`The daily limit is reached: ${config.images.perUserDay} pictures per person in 24 hours. Tell the person; more will be possible later.`);
  }
  const mark = { at: now };
  list.push(mark);
  return () => { const i = list.indexOf(mark); if (i >= 0) list.splice(i, 1); };
}

// ─── Запрос к OpenAI ────────────────────────────────────────────────────────
async function post(pathname, body, signal) {
  const base = new URL(config.images.base);
  const port = Number(base.port || 443);
  const { socket, route } = await egress.open(base.hostname, port);
  // Туннель настроен, но лежит: напрямую из России OpenAI откажет, а ключ незачем показывать ему с российского адреса
  if (route === 'direct' && config.egress.sshTarget) { socket.destroy(); throw new Error('туннель не поднят'); }
  const secure = tls.connect({ socket, servername: base.hostname, ALPNProtocols: ['http/1.1'] });
  const data = Buffer.from(JSON.stringify(body));
  try {
    return await new Promise((resolve, reject) => {
      secure.once('error', reject);
      const req = http.request({
        method: 'POST', host: base.hostname, path: base.pathname.replace(/\/$/, '') + pathname, createConnection: () => secure, signal,
        headers: { Host: base.host, 'Content-Type': 'application/json', 'Content-Length': data.length, Authorization: `Bearer ${config.images.key}`, Connection: 'close' }
      });
      req.on('error', reject);
      req.on('response', (res) => {
        const chunks = []; let size = 0;
        res.on('data', c => { size += c.length; if (size > ANSWER_BYTES) req.destroy(new Error('слишком большой ответ')); else chunks.push(c); });
        res.on('error', reject);
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* не JSON: страница ошибки посредника */ }
          resolve({ status: res.statusCode, json });
        });
      });
      req.end(data);
    });
  } finally { secure.destroy(); }
}

// Отказ OpenAI — словами, по которым помощник поймёт, что сказать человеку и стоит ли повторять
function refusal(status, error) {
  const code = String(error?.code || ''), detail = String(error?.message || '').replace(/\s+/g, ' ').slice(0, 300);
  const admin = 'Do not retry. Tell the person to contact the administrator.';
  let text;
  if (code === 'moderation_blocked') text = 'OpenAI refused: the request or the result breaks its content rules. Tell the person and offer to describe the picture differently. Do not repeat the same request.';
  else if (/insufficient_quota|billing/.test(code)) text = `Pictures are unavailable: the paid OpenAI balance or spending limit is used up. ${admin}`;
  else if (status === 401) text = `Pictures are unavailable: the OpenAI key does not work. ${admin}`;
  else if (status === 403) text = `Pictures are unavailable: OpenAI denied access${detail ? ` (${detail})` : ''}. ${admin}`;
  else if (status === 429) text = 'OpenAI is getting too many requests right now. Wait a minute and try again, one picture at a time.';
  else if (status >= 500) text = 'OpenAI is having trouble right now. Try again in a minute.';
  else text = `OpenAI did not accept the request${detail ? `: ${detail}` : ` (${status})`}.`;
  return Object.assign(new ToolError(text), { status, detail: `${code} ${detail}`.trim() });
}

async function draw(pathname, body, signal) {
  for (let attempt = 0; ; attempt++) {
    let r;
    try { r = await post(pathname, body, signal); } catch (e) {
      if (signal.aborted) throw Object.assign(new ToolError('Drawing took too long or was stopped.'), { status: 504, detail: signal.reason?.message });
      // Обрыв посреди рисования не повторяем: картинка могла быть уже нарисована и оплачена
      throw Object.assign(new ToolError('Could not reach OpenAI. Try again in a minute.'), { status: 502, detail: e.message });
    }
    if (r.status === 200) {
      const image = r.json?.data?.[0]?.b64_json;
      if (!image) throw Object.assign(new ToolError('OpenAI returned no picture. Try again.'), { status: 502, detail: 'пустой ответ' });
      return { image: Buffer.from(image, 'base64'), size: r.json.size, usage: r.json.usage };
    }
    if (r.status >= 500 && attempt === 0 && !signal.aborted) { await new Promise(ok => setTimeout(ok, 2000)); continue; }
    throw refusal(r.status, r.json?.error);
  }
}

// ─── Исходные картинки ──────────────────────────────────────────────────────
// Вид файла — по первым байтам: в названии бывает что угодно
function typeOf(b) {
  if (b.length > 8 && b.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function insideWorkspace(given) {
  const file = String(given || '').trim().replace(/^(~|\/home\/user)\/workspace\//, '').replace(/^\.\//, '');
  if (!file || /^[/~]/.test(file) || file.includes('\0') || file.split('/').includes('..')) throw new ToolError(`«${given}» is not a file in ~/workspace. Copy the picture there first.`);
  return file;
}

async function sources(userId, list) {
  if (!Array.isArray(list) || !list.length) throw new ToolError('files must name at least one picture.');
  if (list.length > FILES_MAX) throw new ToolError(`At most ${FILES_MAX} pictures at a time.`);
  const ep = await containers.endpoint(userId);
  if (!ep) throw new ToolError('The workspace is not running.');
  const out = []; let room = FILES_BYTES;
  for (const given of list) {
    const file = insideWorkspace(given);
    let data = null;
    // «й» и «ё» в названиях с Mac записаны двумя знаками — пробуем оба вида
    for (const path of new Set([file, file.normalize('NFC'), file.normalize('NFD')])) {
      const r = await fetch(`http://${ep.ip}:4096/api/fs/read/${path.split('/').filter(Boolean).map(encodeURIComponent).join('/')}`, {
        headers: { Authorization: 'Basic ' + Buffer.from(`opencode:${ep.password}`).toString('base64') }, signal: AbortSignal.timeout(60000)
      });
      if (r.ok && Number(r.headers.get('content-length') || 0) <= room) { data = Buffer.from(await r.arrayBuffer()); break; }
      await r.body?.cancel().catch(() => {});
      if (r.ok) throw new ToolError(`The pictures are too large: up to ${FILES_BYTES / 1024 / 1024} MB together. Make them smaller first.`);
    }
    if (!data) throw new ToolError(`File «${file}» was not found in ~/workspace.`);
    room -= data.length;
    if (room < 0) throw new ToolError(`The pictures are too large: up to ${FILES_BYTES / 1024 / 1024} MB together. Make them smaller first.`);
    const type = typeOf(data);
    if (!type) throw new ToolError(`«${file}» is not a PNG, JPEG or WebP picture. Convert it first.`);
    out.push({ image_url: `data:${type};base64,${data.toString('base64')}` });
  }
  return out;
}

// ─── Инструменты ────────────────────────────────────────────────────────────
const pick = (table, value, fallback) => (Object.hasOwn(table, String(value)) ? table[value] : fallback);
const whole = (value, min, max, fallback) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Math.min(max, Math.max(min, Math.round(Number(value)))) : fallback);

function request(tool, args) {
  const text = String(args.prompt || '').trim();
  if (!text) throw new ToolError('prompt must not be empty.');
  if (text.length > PROMPT_MAX) throw new ToolError(`prompt is too long: up to ${PROMPT_MAX} characters.`);
  const body = { ...pick(QUALITY, args.quality, QUALITY.normal), prompt: text };
  if (tool === 'animate') {
    return { ...body, size: 'auto', output_format: 'gif', frame_count: whole(args.frames, 2, 16, 9), frame_duration_ms: whole(args.frame_ms, 20, 2000, 200) };
  }
  body.size = pick(SHAPES, args.shape, tool === 'edit' ? 'auto' : SHAPES.square);
  return args.transparent === true ? { ...body, background: 'transparent', output_format: 'png' } : { ...body, output_format: 'jpeg', output_compression: 90 };
}

async function callTool(userId, params, { log, saveImage, signal }) {
  const tool = params?.name, args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
  const fail = (text) => ({ content: [{ type: 'text', text }], isError: true });
  if (!TOOLS.some(t => t.name === tool)) return fail(`Unknown tool: ${tool}`);
  const started = Date.now();
  const entry = { user: userId, provider: 'openai', kind: `image-${tool}` };
  const awake = setInterval(() => containers.touch(userId), 30000); // пока рисуется, среду не усыпляем
  let release = () => {};
  try {
    if (!config.images.key) throw new ToolError('Pictures are not configured on the server. Tell the person to contact the administrator.');
    const body = request(tool, args);
    entry.model = body.model;
    const withFiles = tool === 'edit' || (tool === 'animate' && args.files?.length);
    if (withFiles) body.images = await sources(userId, args.files);
    release = reserve(userId);
    const { image, size, usage } = await draw(withFiles ? '/images/edits' : '/images/generations', body, signal);
    release = () => {}; // нарисовано и оплачено — в счёт идёт, даже если сохранить не выйдет
    log({ ...entry, status: 200, ms: Date.now() - started, quality: body.quality, size, prompt_tokens: usage?.input_tokens, completion_tokens: usage?.output_tokens });
    let where;
    try { where = await saveImage(image, { name: args.name || (tool === 'animate' ? 'Анимация' : 'Картинка'), ext: body.output_format === 'jpeg' ? 'jpg' : body.output_format }); } catch (e) {
      console.error('[images] сохранение:', e.message);
      return fail('The picture was drawn but could not be saved to the workspace. Check the free space, then try again.');
    }
    const title = where.split('/').pop().replace(/ \d{4}-\d\d-\d\d .*$/, '');
    return { content: [{ type: 'text', text: `Done${size ? `, ${size}` : ''}. Saved to ~/workspace/${where}\nTo show it, put this line in your reply as is:\n![${title}](${where})` }] };
  } catch (e) {
    release();
    if (!(e instanceof ToolError)) throw e;
    log({ ...entry, status: e.status || 400, error: e.detail || e.message, ms: Date.now() - started });
    return fail(e.message);
  } finally { clearInterval(awake); }
}

// saveImage(userId, buffer, { name, ext }) → путь от рабочей папки (llm.js)
function handleImagesMcp(req, res, userId, raw, { log, saveImage }) {
  const stop = new AbortController(); // человек остановил ответ — не ждём картинку
  res.on('close', () => { if (!res.writableFinished) stop.abort(new Error('остановлено')); });
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(TIMEOUT_MS)]);
  return serveJsonRpc(req, res, raw, async (msg) => {
    switch (msg.method) {
      case 'initialize':
        return { protocolVersion: msg.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'images', title: 'Картинки', version: '1.0.0' } };
      case 'ping': return {};
      case 'tools/list': return { tools: config.images.key ? TOOLS : [] };
      case 'tools/call': return callTool(userId, msg.params, { log, signal, saveImage: (buffer, opts) => saveImage(userId, buffer, opts) });
      default: throw Object.assign(new Error(`Method not found: ${msg.method}`), { code: -32601 });
    }
  }, 'images');
}

module.exports = { handleImagesMcp, TOOLS };
