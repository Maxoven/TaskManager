// Подсказка следующего сообщения: после ответа помощника страница показывает серым в поле ввода то, что человек,
// скорее всего, напишет дальше (Tab или кнопка — вставить). Придумывает её та же модель, что ведёт разговор.
// Запрос делает сам OpenCode (POST /api/session/<id>/generate): он повторяет запрос разговора слово в слово и дописывает в конец
// нашу просьбу, поэтому почти всё берётся из ещё горячего кеша модели, а в историю разговора ничего не попадает.
// Своим запросом от шлюза это делать нельзя: ключ подписки Z.ai — только для OpenCode (config.js).
const MARK = '[[подсказка]]'; // по этой метке прокси моделей (llm.js) узнаёт такие запросы
const PROMPT = `${MARK}
This is an automatic request from the portal, not a message from the person. Do not continue the task and do not call any tools.
Predict the next message this person would most naturally type to you after your last answer. It is shown as a grey hint in their input box.
Rules:
- Write it as the person would: from their side, addressed to you, in the language and tone of their own messages, politely, without swearing.
- One short concrete request, 2 to 8 words, at most 60 characters, one line, no quotes, no trailing full stop, no explanations.
- It must follow from this conversation: accept the step you offered, answer the question you asked if the answer is obvious, or ask for the natural next step on the result.
- Never put in a name, city, number, date, size, price or other detail that has not appeared in this conversation. If your answer asked for such details, suggest a next step that does not need them.
- Never write thanks, praise, or a question the conversation has already answered.
- Never suggest sending a message, deleting, paying or publishing something, unless you have just asked for permission to do exactly that.
If no next message is obvious, reply with a single dash: -
Reply with the text of the message only.`;

const MAX_CHARS = 80;
// Ответ модели → подсказка или пустая строка
function clean(text) {
  const s = String(text || '').trim();
  if (!s || s.includes('\n') || s.length > MAX_CHARS) return ''; // модель рассуждает вслух, а не подсказывает
  const line = s.replace(/^["«“'`]+(.*?)["»”'`]+$/, '$1').replace(/\s+/g, ' ').replace(/([^.])\.$/, '$1').trim();
  if (line.length < 2 || !/[\p{L}\p{N}]/u.test(line) || line.includes('[[') || /<\/?[a-z]/i.test(line)) return '';
  return line;
}
const isSuggest = (body) => {
  const c = body?.messages?.at(-1)?.content;
  return (typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => p?.text || '').join('') : '').startsWith(MARK);
};

// Модели OpenCode → поставщик в llm.js. GigaChat без подсказок: она отвечает на запросы по одному на весь портал,
// и подсказка одному человеку задерживала бы ответ другому.
const PROVIDERS = { 'portal-deepseek': 'deepseek', 'portal-glm': 'zai' };
const HOT_MS = 5 * 60 * 1000; // позже кеш модели мог остыть, и подсказка стоила бы как полный запрос
const MAX_SAVED = 300;
const saved = new Map(); // `${userId}:${sessionId}` → { after: id последнего ответа, text: Promise<string> }

async function oc(ep, pathname, init = {}, ms = 15000) {
  const r = await fetch(`http://${ep.ip}:4096/api${pathname}`, {
    ...init, signal: AbortSignal.timeout(ms),
    headers: { Authorization: 'Basic ' + Buffer.from(`opencode:${ep.password}`).toString('base64'), 'Content-Type': 'application/json' }
  });
  if (!r.ok) { await r.body?.cancel().catch(() => {}); throw new Error(`OpenCode ${r.status}`); }
  return (await r.json())?.data;
}

// Подсказка к разговору. Для одного и того же ответа придумываем её один раз: вторая вкладка, перезагрузка страницы
// и гость в этом же разговоре получают готовую. after — к какому ответу подсказка: разговор могли продолжить с другого устройства. blocked — поставщики, у которых сейчас кончился запас или лимит.
async function suggest(userId, ep, sessionId, blocked = []) {
  // Страница спрашивает сразу по событию «ответ готов», а OpenCode ещё мгновение числит разговор занятым
  for (let i = 0; (await oc(ep, '/session/active'))?.[sessionId]; i++) {
    if (i === 4) return { text: '' };
    await new Promise(r => setTimeout(r, 400));
  }
  const [session, recent] = await Promise.all([oc(ep, `/session/${sessionId}`), oc(ep, `/session/${sessionId}/message?limit=10&order=desc`)]);
  const last = (recent || []).find(m => m.type === 'user' || m.type === 'assistant');
  const provider = PROVIDERS[session?.model?.providerID];
  if (!provider || blocked.includes(provider)) return { text: '' };
  if (last?.type !== 'assistant' || last.error || !last.time?.completed || !(last.content || []).some(p => p.type === 'text' && p.text?.trim())) return { text: '' };
  const key = `${userId}:${sessionId}`;
  const old = saved.get(key);
  if (old?.after === last.id) return { text: await old.text, after: last.id };
  if (Date.now() - last.time.completed > HOT_MS) return { text: '', after: last.id };
  const text = oc(ep, `/session/${sessionId}/generate`, { method: 'POST', body: JSON.stringify({ prompt: PROMPT }) }, 45000)
    .then(d => clean(d?.text), (e) => { console.error('[подсказка]', key, e.message); return ''; });
  saved.delete(key);
  saved.set(key, { after: last.id, text });
  if (saved.size > MAX_SAVED) saved.delete(saved.keys().next().value);
  return { text: await text, after: last.id };
}

module.exports = { PROMPT, clean, isSuggest, suggest };
