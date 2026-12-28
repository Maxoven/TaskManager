// Гость в чужом разговоре: владелец разрешил человеку писать в разговоре, которым поделился (shares.js, writers).
// Разговор живёт в рабочем месте владельца, поэтому гость работает прямо в нём: /api/shared/<id>/… и /shared-screen/<id>/…
// ведут в среду владельца — переписка вживую, экран помощника, файлы. Помощник там действует от имени владельца
// (его Task Manager, почта, файлы, сайты, где он вошёл), поэтому право писать даёт только сам владелец.
// Из разговоров гостю виден один — тот, которым поделились: адреса привязаны к нему, чужие события из потока вырезаются.
const http = require('http');
const shares = require('./shares');
const promptSource = require('./promptSource');
const sitesLive = require('./sitesLive');
const servicesNote = require('./servicesNote');

const ID = '[A-Za-z0-9_-]+';
const MAX_PROMPT = 20 * 1024; // как у остальных запросов страницы к шлюзу
const BUSY = 'Сейчас Noos AI занят другими сотрудниками, и свободных мест нет. Попробуйте через несколько минут.';

// Имя и адрес почты гостя в начале его сообщения: «[[от: Имя | адрес]]». По имени страница подписывает автора, а помощник
// понимает, кто к нему обращается, и относит «я», «мой», «моя почта» к этому человеку, а не к владельцу рабочего места.
const authorMark = (name, email) => {
  const who = String(name || '').replace(/[\[\]|\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'коллега';
  const address = String(email || '').trim();
  return /^[^\s\[\]|<>]{3,120}$/.test(address) && address.includes('@') ? `[[от: ${who} | ${address}]]` : `[[от: ${who}]]`;
};

module.exports = function guestRoutes(app, { suggest, requireSession, readSession, containers, people, proxy, basic, upload, publicUrl }) {
  const fail = (res, e, where) => {
    if (e instanceof shares.ShareError) return res.status(e.status).json({ error: e.message });
    console.error('[guest]', where, e.message);
    if (!res.headersSent) res.status(502).json({ error: 'Noos AI сейчас недоступен' });
  };
  const uid = (req) => Number(req.session.uid);

  // Проверить право писать и найти работающее рабочее место владельца. Спит — отвечаем как на свои запросы: 409.
  async function enter(req, res) {
    const meta = shares.writable(req.params.id, uid(req));
    const ep = await containers.endpoint(meta.ownerId);
    if (!ep) { res.status(409).json({ state: 'asleep', error: 'Noos AI спит' }); return null; }
    containers.touch(meta.ownerId);
    return { meta, ep };
  }
  const route = (where, fn) => async (req, res) => {
    try {
      const ctx = await enter(req, res);
      if (ctx) await fn(req, res, ctx);
    } catch (e) { fail(res, e, where); }
  };
  const ocFetch = (ep, pathname, init = {}) => fetch(`http://${ep.ip}:4096/api${pathname}`, {
    ...init, headers: { Authorization: basic(ep), ...init.headers }, signal: init.signal || AbortSignal.timeout(30000)
  });
  const relay = async (res, upstream) => {
    res.status(upstream.status).type(upstream.headers.get('content-type') || 'application/json').send(Buffer.from(await upstream.arrayBuffer()));
  };

  // Поднять рабочее место владельца, если оно спит. Будит только действие человека (как и своё): фоновые запросы — нет.
  app.post('/api/shared/:id/start', requireSession, async (req, res) => {
    try {
      const meta = shares.writable(req.params.id, uid(req));
      if (!(await containers.endpoint(meta.ownerId))) {
        if (req.get('X-Portal-Wake') !== 'user') return res.status(409).json({ state: 'asleep', error: 'Noos AI спит' });
        const owner = (await people.list()).find(p => p.id === meta.ownerId);
        if (!owner) throw new shares.ShareError('Автора разговора больше нет в портале.', 404);
        const result = await containers.ensureRunning(owner);
        if (result.state === 'busy') return res.status(503).json({ state: 'busy', error: BUSY });
      }
      containers.touch(meta.ownerId);
      res.json({ state: 'ready' });
    } catch (e) {
      if (!(e instanceof shares.ShareError)) { console.error('[guest] start', e); return res.status(500).json({ error: 'Не получилось запустить Noos AI. Попробуйте ещё раз через минуту.' }); }
      fail(res, e, 'start');
    }
  });

  // Гость что-то делает на странице — рабочее место владельца не засыпает
  app.post('/api/shared/:id/ping', requireSession, (req, res) => {
    try {
      const meta = shares.writable(req.params.id, uid(req));
      if (req.get('X-Portal-Wake') === 'user') containers.touch(meta.ownerId);
      res.json({ ok: true });
    } catch (e) { fail(res, e, 'ping'); }
  });

  // После ответа помощника гостю копия у остальных получателей обновляется так же, как после ответа владельцу
  app.post('/api/shared/:id/refresh', requireSession, async (req, res) => {
    try {
      const meta = shares.writable(req.params.id, uid(req));
      const ep = await containers.endpoint(meta.ownerId);
      if (!ep) return res.json({ updatedAt: meta.updatedAt });
      const share = await shares.refresh(meta.ownerId, ep, meta.sessionId, uid(req));
      res.json({ updatedAt: share?.updatedAt || meta.updatedAt });
    } catch (e) { fail(res, e, 'refresh'); }
  });

  app.post('/api/shared/:id/files/upload', requireSession, route('upload', (req, res, { ep }) => upload(ep, req, res)));

  // Подсказка следующего сообщения — та же, что у владельца: придумывается один раз на ответ
  app.post('/api/shared/:id/suggest', requireSession, route('suggest', async (req, res, { meta, ep }) => {
    res.json(await suggest(meta.ownerId, ep, meta.sessionId).catch(() => ({ text: '' })));
  }));

  // В разговоре, где вместе с владельцем пишут гости, его сообщения тоже получают подпись «[[от: Имя | адрес]]»:
  // помощник у каждого сообщения видит автора и не приписывает «я», «моя почта» одного человека другому.
  app.post(`/api/oc/session/:sid/prompt`, requireSession, async (req, res, next) => {
    promptSource.note(uid(req), 'owner', null, req.params.sid); // пишет сам хозяин — навык «Сайты» и агенты знают, что последнее слово было его
    await sitesLive.beforePrompt(uid(req)).catch(e => console.error('[sites] версия перед сообщением:', e.message));
    await servicesNote.attach(uid(req), req.params.sid);
    if (!shares.hasWriters(uid(req), req.params.sid)) return next();
    try {
      const ep = await containers.endpoint(req.session.uid);
      if (!ep) return res.status(409).json({ state: 'asleep', error: 'Noos AI спит' });
      containers.touchUser(req.session.uid); // хозяин сам пишет — он здесь (агенты не усыпят среду из-под него)
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 1024 * 1024) return res.status(413).json({ error: 'Сообщение слишком длинное' }); chunks.push(c); }
      let body = Buffer.concat(chunks);
      try {
        const data = JSON.parse(body.toString('utf8'));
        if (typeof data?.text === 'string') {
          data.text = `${authorMark(req.session.name || req.session.email, req.session.email)}\n${data.text}`;
          body = Buffer.from(JSON.stringify(data));
        }
      } catch { /* не разобрали — передаём как есть */ }
      const r = await fetch(`http://${ep.ip}:4096/api/session/${req.params.sid}/prompt`, {
        method: 'POST', headers: { Authorization: basic(ep), 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(30000)
      });
      res.status(r.status).type(r.headers.get('content-type') || 'application/json').send(Buffer.from(await r.arrayBuffer()));
    } catch (e) {
      console.error('[oc] prompt', e.message);
      if (!res.headersSent) res.status(502).json({ error: 'Noos AI сейчас недоступен' });
    }
  });

  // ─── Запросы к OpenCode владельца: только этот разговор и файлы рабочей папки ───
  const oc = '/api/shared/:id/oc';

  // Какие разговоры сейчас в работе — отдаём только про этот
  app.get(`${oc}/session/active`, requireSession, route('active', async (req, res, { meta, ep }) => {
    const r = await ocFetch(ep, '/session/active');
    const body = await r.json().catch(() => ({}));
    const all = body && typeof body === 'object' && 'data' in body ? body.data : body;
    const mine = all?.[meta.sessionId];
    res.json({ data: mine ? { [meta.sessionId]: mine } : {} });
  }));

  // Сообщение гостя уходит помощнику с именем автора в первой строке
  app.post(`${oc}/session/:sid/prompt`, requireSession, route('prompt', async (req, res, { meta, ep }) => {
    if (req.params.sid !== meta.sessionId) return res.status(404).json({ error: 'Не найдено' });
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_PROMPT) return res.status(413).json({ error: 'Сообщение слишком длинное' }); chunks.push(c); }
    let text;
    try { text = JSON.parse(Buffer.concat(chunks).toString('utf8'))?.text; } catch { text = null; }
    if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'Пустое сообщение' });
    const mark = authorMark(req.session.name || req.session.email, req.session.email);
    promptSource.note(meta.ownerId, 'guest', req.session.name || req.session.email, meta.sessionId); // по слову гостя сайт не откатывается, агенты не меняются
    await sitesLive.beforePrompt(meta.ownerId).catch(e => console.error('[sites] версия перед сообщением:', e.message));
    await servicesNote.attach(meta.ownerId, meta.sessionId);
    await relay(res, await ocFetch(ep, `/session/${meta.sessionId}/prompt`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: `${mark}\n${text}` })
    }));
  }));

  // События: поток общий на всё рабочее место, гостю отдаём только то, что относится к этому разговору
  app.get(`${oc}/event`, requireSession, route('event', async (req, res, { meta, ep }) => {
    const keep = (block) => {
      const data = block.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
      if (!data) return true; // комментарий сервера: держит соединение открытым
      try {
        const ev = JSON.parse(data);
        return ev.type === 'server.connected' || ev.data?.sessionID === meta.sessionId;
      } catch { return false; }
    };
    // Поток живёт часами и подолгу молчит — берём его без ограничений по времени
    const upstream = http.get({ host: ep.ip, port: 4096, path: '/api/event', headers: { Authorization: basic(ep), Accept: 'text/event-stream' } });
    // Владелец забрал право писать — поток закрываем сразу, не дожидаясь, пока страница переподключится
    const unwatch = shares.watchWriter(meta.id, uid(req), () => { upstream.destroy(); res.end(); });
    res.on('close', () => { unwatch(); upstream.destroy(); });
    upstream.on('error', () => { if (!res.headersSent) res.status(502).json({ error: 'Noos AI сейчас недоступен' }); else res.end(); });
    upstream.on('response', (up) => {
      if (up.statusCode !== 200) { up.resume(); return res.status(502).json({ error: 'Noos AI сейчас недоступен' }); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
      const decoder = new TextDecoder();
      let tail = '';
      up.on('data', (chunk) => {
        tail += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
        let cut;
        while ((cut = tail.indexOf('\n\n')) >= 0) {
          const block = tail.slice(0, cut);
          tail = tail.slice(cut + 2);
          if (keep(block)) res.write(`${block}\n\n`);
        }
        if (tail.length > 4 * 1024 * 1024) tail = ''; // событие без конца — не копим
      });
      up.on('end', () => res.end());
      up.on('error', () => res.end());
    });
  }));

  // Остальное передаём как есть, но только по этому разговору и по файлам рабочей папки
  const passes = (sid) => {
    const s = sid.replace(/[^A-Za-z0-9_-]/g, '');
    return [
      ['GET', new RegExp(`^/session/${s}$`)],
      ['POST', new RegExp(`^/session/${s}/model$`)], // кто пишет, тот и выбирает, какая модель ему ответит
      ['GET', new RegExp(`^/session/${s}/message$`)],
      ['POST', new RegExp(`^/session/${s}/interrupt$`)],
      ['GET', new RegExp(`^/session/${s}/permission$`)],
      ['POST', new RegExp(`^/session/${s}/permission/${ID}/reply$`)],
      ['GET', new RegExp('^/fs/list$')],
      ['GET', new RegExp('^/fs/read/.+')]
    ];
  };
  app.use(oc, requireSession, route('oc', (req, res, { meta, ep }) => {
    if (!passes(meta.sessionId).some(([method, re]) => method === req.method && re.test(req.path))) return res.status(404).json({ error: 'Не найдено' });
    req.url = `/api${req.url}`;
    req.aipAuth = basic(ep);
    proxy.web(req, res, { target: `http://${ep.ip}:4096` });
  }));

  // ─── Экран облачного браузера владельца ─────────────────────────────────────
  app.use('/shared-screen/:id', requireSession, async (req, res) => {
    if (req.method !== 'GET') return res.status(405).end();
    try {
      const ctx = await enter(req, res);
      if (ctx) proxy.web(req, res, { target: `http://${ctx.ep.ip}:6080` });
    } catch (e) {
      if (e instanceof shares.ShareError) return res.status(e.status).end();
      res.status(502).end();
    }
  });

  // WebSocket экрана. Возвращает true, если запрос — к экрану чужого рабочего места (тогда им занимаемся мы).
  function upgrade(req, socket, head) {
    const m = new RegExp(`^/shared-screen/(${ID})/websockify$`).exec(req.url);
    if (!m) return false;
    const refuse = (line) => { socket.write(`HTTP/1.1 ${line}\r\n\r\n`); socket.destroy(); };
    const session = readSession(req.headers.cookie);
    const origin = req.headers.origin;
    if (!session || (origin && origin !== publicUrl)) { refuse('403 Forbidden'); return true; }
    (async () => {
      const meta = shares.writable(m[1], Number(session.uid));
      const ep = await containers.endpoint(meta.ownerId);
      if (!ep) return refuse('503 Service Unavailable');
      containers.touch(meta.ownerId);
      // Владелец забрал право писать — экран гостю закрываем сразу
      // (закрываем с ошибкой: по ней прокси закрывает и свою половину соединения — к рабочему месту)
      socket.on('error', () => {});
      socket.on('close', shares.watchWriter(meta.id, Number(session.uid), () => socket.destroy(new Error('право писать отозвано'))));
      // Гость двигает мышь или печатает в облачном браузере — рабочее место активно
      let last = 0;
      socket.on('data', () => { const now = Date.now(); if (now - last > 30000) { last = now; containers.touch(meta.ownerId); } });
      req.url = '/websockify';
      proxy.ws(req, socket, head, { target: `http://${ep.ip}:6080` });
    })().catch((e) => {
      if (!(e instanceof shares.ShareError)) console.error('[guest] ws', e.message);
      refuse('403 Forbidden');
    });
    return true;
  }

  return { upgrade };
};

module.exports.authorMark = authorMark;
