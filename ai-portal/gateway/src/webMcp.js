// Поиск в интернете и чтение страниц для помощника: MCP-сервер «web» с инструментами search и read.
// Страницы помощник читает сначала штатным webfetch OpenCode (напрямую, через прокси выхода, меньше секунды);
// read через DeepSeek (6–17 с) — запасной: для сайтов, которые отказывают автоматическим запросам или собираются скриптами.
// Среда обращается к http://172.30.0.1:3210/mcp/web со своим токеном; шлюз ходит в Search API и Fetch API DeepSeek
// тем же ключом, что и к модели (в среду ключ не попадает). Встроенный поиск DeepSeek в самой модели не подходит:
// он не работает в одном запросе с другими инструментами, а у помощника они есть всегда.
const config = require('./config');

const QUERY_MAX = 128;      // предел Search API
const SNIPPET_MAX = 600;
const PAGE_MAX = 40000;     // длиннее страницу обрезаем, чтобы не забить память модели
const LIMIT = { calls: 120, perMs: 10 * 60 * 1000 }; // на человека: защита от помощника, который зациклился

const TOOLS = [
  {
    name: 'search',
    description: 'Search the internet. Returns a ranked list of pages: title, address, date and a short excerpt. '
      + 'Use it for facts, news, prices, companies, laws, documentation — anything that may have changed or that you are not sure about. '
      + `Keep the query short (up to ${QUERY_MAX} characters), in the language the answer is likely written in. `
      + 'Operators work: site:example.com, -site:example.com, after:2026-01-01, before:2026-06-30. '
      + 'To read a found page in full, use webfetch first; read is the fallback.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for' },
        count: { type: 'integer', minimum: 1, maximum: 20, description: 'How many results to return (default 8)' }
      },
      required: ['query']
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  {
    name: 'read',
    description: 'Fallback for webfetch: read one public web page through an outside reader (5–20 seconds) and get its text as Markdown. '
      + 'Use it only when webfetch returned an empty page, was refused (403, 429) or timed out: it also reads pages built by scripts. '
      + 'Does not work for pages behind a sign-in, for forms or for sites that need clicking — use the browser tools for those.',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'Full address starting with http:// or https://' } },
      required: ['url']
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  }
];

class ToolError extends Error {}

const recent = new Map(); // человек → отметки времени последних вызовов
function allow(userId) {
  const now = Date.now();
  const list = (recent.get(userId) || []).filter(t => now - t < LIMIT.perMs);
  if (list.length >= LIMIT.calls) { recent.set(userId, list); return false; }
  list.push(now); recent.set(userId, list);
  return true;
}

async function deepseek(tool, body) {
  const { base, key } = config.llm.providers.deepseek;
  if (!key) throw new ToolError('Search is not configured on the server.');
  let r;
  try {
    r = await fetch(`${base}/v1/tools/${tool}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body), signal: AbortSignal.timeout(60000)
    });
  } catch (e) {
    throw Object.assign(new ToolError('The search service did not answer. Try again in a moment.'), { detail: e.message });
  }
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    const detail = String(data?.error?.message || '').replace(/\s*\(request_id:[^)]*\)/, '');
    const message = r.status === 402 ? 'Search is unavailable: the account balance is empty. Tell the user to contact the administrator.'
      : r.status === 429 ? 'Too many requests right now. Wait a few seconds and try again.'
        : tool === 'fetch' ? `Could not read this page${detail ? ` (${detail})` : ''}. Try the browser tools or another source.`
          : `Search failed${detail ? ` (${detail})` : ''}.`;
    throw Object.assign(new ToolError(message), { status: r.status, detail });
  }
  return data || {};
}

const clip = (text, max) => { const s = String(text || '').trim(); return s.length > max ? s.slice(0, max).trimEnd() + '…' : s; };

async function search(args) {
  let query = String(args?.query || '').replace(/\s+/g, ' ').trim();
  if (!query) throw new ToolError('query must not be empty.');
  if (query.length > QUERY_MAX) query = query.slice(0, QUERY_MAX).replace(/\s+\S*$/, '') || query.slice(0, QUERY_MAX);
  const count = Math.min(20, Math.max(1, Math.round(Number(args?.count) || 8)));
  const { results = [] } = await deepseek('search', { query, count });
  if (!results.length) return `Nothing found for «${query}». Try other words or a shorter query.`;
  return results.map((r, i) => {
    const meta = [r.site_name, r.date ? String(r.date).slice(0, 10) : ''].filter(Boolean).join(', ');
    return `${i + 1}. ${clip(r.title, 200) || r.url}\n${r.url}${meta ? `\n${meta}` : ''}\n${clip(r.summary || r.snippet, SNIPPET_MAX)}`;
  }).join('\n\n');
}

async function read(args) {
  let url;
  try { url = new URL(String(args?.url || '').trim()); } catch { throw new ToolError('url must be a full address starting with http:// or https://'); }
  if (!/^https?:$/.test(url.protocol)) throw new ToolError('url must start with http:// or https://');
  const page = await deepseek('fetch', { url: url.href });
  const content = String(page.content || '').trim();
  if (!content) throw new ToolError('The page is empty or cannot be read this way. Try the browser tools.');
  const cut = content.length > PAGE_MAX;
  return `${page.title ? `# ${clip(page.title, 300)}\n` : ''}${url.href}\n\n${cut ? content.slice(0, PAGE_MAX) : content}`
    + (cut ? `\n\n[The page is longer: shown the first ${PAGE_MAX} of ${content.length} characters.]` : '');
}

const RUN = { search, read };

async function callTool(userId, params, log) {
  const run = RUN[params?.name];
  if (!run) return { content: [{ type: 'text', text: `Unknown tool: ${params?.name}` }], isError: true };
  const started = Date.now();
  const entry = { user: userId, provider: 'deepseek', model: `web-${params.name}` };
  try {
    if (!allow(userId)) throw new ToolError('Too many searches in a short time. Work with what is already found, or wait a few minutes.');
    const text = await run(params.arguments);
    log({ ...entry, status: 200, ms: Date.now() - started });
    return { content: [{ type: 'text', text }] };
  } catch (e) {
    if (!(e instanceof ToolError)) throw e;
    log({ ...entry, status: e.status || 400, error: e.detail || e.message, ms: Date.now() - started });
    return { content: [{ type: 'text', text: e.message }], isError: true };
  }
}

async function answer(userId, msg, log) {
  switch (msg.method) {
    case 'initialize':
      return {
        protocolVersion: msg.params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'web', title: 'Поиск в интернете', version: '1.0.0' }
      };
    case 'ping': return {};
    case 'tools/list': return { tools: TOOLS };
    case 'tools/call': return callTool(userId, msg.params, log);
    default: throw Object.assign(new Error(`Method not found: ${msg.method}`), { code: -32601 });
  }
}

// Один запрос JSON-RPC (или пачка) → обычный JSON-ответ; уведомления ответа не требуют.
// answer(msg) отвечает на один запрос; общий разбор — для всех встроенных MCP-серверов шлюза.
async function serveJsonRpc(req, res, raw, answer, tag) {
  const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null }));
  }
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch { return json(400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }); }
  const one = async (msg) => {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return { jsonrpc: '2.0', error: { code: -32600, message: 'Invalid request' }, id: msg?.id ?? null };
    }
    if (msg.id === undefined || msg.id === null) return null; // уведомление
    try {
      return { jsonrpc: '2.0', id: msg.id, result: await answer(msg) };
    } catch (e) {
      if (!e.code) console.error(`[${tag}]`, msg.method, e);
      return { jsonrpc: '2.0', id: msg.id, error: { code: e.code || -32603, message: e.code ? e.message : 'Internal error' } };
    }
  };
  const replies = (await Promise.all((Array.isArray(body) ? body : [body]).map(one))).filter(Boolean);
  if (!replies.length) { res.writeHead(202); return res.end(); }
  return json(200, Array.isArray(body) ? replies : replies[0]);
}

const handleWebMcp = (req, res, userId, raw, log) => serveJsonRpc(req, res, raw, (msg) => answer(userId, msg, log), 'web');

module.exports = { handleWebMcp, serveJsonRpc, TOOLS };
