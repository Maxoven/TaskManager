// Адреса «Агентов»: /api/agents/* и свой GET /api/oc/session — список разговоров без скрытых разговоров запусков.
// Создаёт и меняет агентов помощник в разговоре (agentsMcp.js); страница смотрит, ставит на паузу, запускает, останавливает
// и удаляет. Хранилище и тексты — agents.js, запуски — agentsRunner.js. Рабочее место нужно (и будится страницей) только «Обсудить».
const store = require('./agents');
const runner = require('./agentsRunner');
const { AgentError } = store;

const EDITS = { calls: 30, perMs: 10 * 60 * 1000 }; // изменений на человека: защита от зациклившейся страницы
const PAGE = 20;
const ENTRY = 'portal.agent';
const basic = (ep) => 'Basic ' + Buffer.from(`opencode:${ep.password}`).toString('base64');
const clip = (s, n) => { const t = String(s || '').trim(); return t.length > n ? `${t.slice(0, n).trimEnd()}…` : t; };

const recent = new Map(); // человек → отметки времени последних изменений
function allow(uid) {
  const now = Date.now();
  const list = (recent.get(uid) || []).filter(t => now - t < EDITS.perMs);
  if (list.length >= EDITS.calls) { recent.set(uid, list); return false; }
  list.push(now); recent.set(uid, list);
  return true;
}

module.exports = function agentsRoutes(app, { requireSession, json, containers }) {
  const uidOf = (req) => Number(req.session.uid);
  const ownerOf = (req) => ({ name: req.session.name || '', email: req.session.email || '' });
  const fail = (res, e, where) => {
    if (e instanceof AgentError) return res.status(e.status).json({ error: e.message });
    console.error('[агенты]', where, e);
    if (!res.headersSent) res.status(500).json({ error: 'Не получилось. Попробуйте ещё раз.' });
  };
  const route = (where, fn, { edit = false } = {}) => async (req, res) => {
    try {
      if (edit && !allow(uidOf(req))) throw new AgentError('Слишком много изменений подряд. Подождите несколько минут.', 429);
      await fn(req, res, uidOf(req));
    } catch (e) { fail(res, e, where); }
  };
  const need = (uid, pid) => {
    const it = store.ID_RE.test(String(pid)) ? store.itemOf(uid, pid) : null;
    if (!it) throw new AgentError(store.NOT_FOUND, 404);
    return it;
  };
  // Изменить агента в очереди человека; fn получает (агент, tx)
  const edit = (req, uid, fn) => store.change(uid, (tx) => {
    const it = tx.item(req.params.id);
    if (!it) throw new AgentError(store.NOT_FOUND, 404);
    const out = fn(it, tx);
    store.setOwner(tx.data, ownerOf(req));
    return out;
  });
  const view = (uid, pid) => store.itemView(store.itemOf(uid, pid));

  app.get('/api/agents', requireSession, route('list', (req, res, uid) => {
    res.json({ items: store.itemsOf(uid).map(store.itemView), limits: store.limitsView() });
  }));

  app.get('/api/agents/:id', requireSession, route('open', (req, res, uid) => {
    const it = need(uid, req.params.id);
    const runs = store.runsOf(uid, it.id);
    let from = 0;
    if (req.query.before) {
      const at = runs.findIndex(r => r.id === String(req.query.before));
      from = at >= 0 ? at + 1 : runs.length;
    }
    const page = runs.slice(from, from + PAGE);
    res.json({ item: store.itemView(it), runs: page.map(store.runView), more: from + PAGE < runs.length });
  }));

  // Со страницы — только пауза и возобновление и отчёты на почту: остальное человек меняет, попросив помощника
  // («Изменить» открывает разговор)
  app.patch('/api/agents/:id', requireSession, json, route('edit', async (req, res, uid) => {
    need(uid, req.params.id);
    const { paused, email } = req.body || {};
    if (typeof paused !== 'boolean' && typeof email !== 'string') {
      throw new AgentError('Здесь можно только поставить агента на паузу, возобновить или выбрать, какие отчёты присылать на почту.');
    }
    if (typeof email === 'string') await store.setEmail(uid, req.params.id, email);
    if (typeof paused === 'boolean') await store.setPaused(uid, req.params.id, paused, { owner: ownerOf(req) });
    res.json({ item: view(uid, req.params.id) });
  }, { edit: true }));

  app.delete('/api/agents/:id', requireSession, route('delete', async (req, res, uid) => {
    need(uid, req.params.id);
    await runner.remove(uid, req.params.id, { owner: ownerOf(req) });
    res.json({ ok: true });
  }, { edit: true }));

  app.post('/api/agents/:id/run', requireSession, route('run', async (req, res, uid) => {
    need(uid, req.params.id);
    const now = Date.now();
    await edit(req, uid, (it) => {
      if (it.current) throw new AgentError(it.current.state === 'running' ? 'Агент уже выполняется.' : 'Агент уже в очереди.', 409);
      const ready = (it.lastManualAt || 0) + store.MANUAL_COOLDOWN_MS;
      if (ready > now) throw new AgentError(`Запустить вручную можно снова через ${Math.ceil((ready - now) / 60000)} мин.`, 429);
      it.current = store.manualCurrent(now);
      it.lastManualAt = now;
    });
    res.status(202).json({ item: view(uid, req.params.id) });
  }, { edit: true }));

  app.post('/api/agents/:id/cancel', requireSession, route('cancel', async (req, res, uid) => {
    const it = need(uid, req.params.id);
    if (!it.current) throw new AgentError('Сейчас нечего останавливать.', 409);
    await runner.cancel(uid, it.id);
    res.json({ item: view(uid, req.params.id) });
  }, { edit: true }));

  app.post('/api/agents/:id/seen', requireSession, route('seen', async (req, res, uid) => {
    need(uid, req.params.id);
    await edit(req, uid, (it) => { it.seenAt = Date.now(); });
    res.json({ ok: true });
  }));

  // «Обсудить»: разговор запуска становится обычным разговором. Разговор уже убран — текст отчёта для нового сообщения.
  app.post('/api/agents/:id/runs/:runId/discuss', requireSession, route('discuss', async (req, res, uid) => {
    const it = need(uid, req.params.id);
    const run = store.runsOf(uid, it.id).find(r => r.id === String(req.params.runId));
    if (!run || !run.sessionId) throw new AgentError('Отчёт не найден.', 404);
    const draft = () => ({
      sessionId: null,
      draft: `По отчёту агента «${it.name}» от ${store.stamp(run.startedAt || run.finishedAt)}:\n\n${clip(run.summary || run.headline, 3000)}\n\n`
    });
    const markRun = (fields) => store.change(uid, (tx) => {
      const r = tx.runs(it.id).find(x => x.id === run.id);
      if (r) Object.assign(r, fields);
    });
    if (run.sessionDeletedAt) return res.json(draft());
    const ep = await containers.endpoint(uid);
    if (!ep) return res.status(409).json({ state: 'asleep', error: 'Noos AI спит' });
    containers.touch(uid);
    const sid = encodeURIComponent(run.sessionId);
    const oc = (method, path, body) => fetch(`http://${ep.ip}:4096/api${path}`, {
      method, headers: { Authorization: basic(ep), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000)
    });
    const found = await oc('GET', `/session/${sid}`);
    if (found.status === 404) {
      await markRun({ sessionDeletedAt: Date.now() });
      return res.json(draft());
    }
    if (!found.ok) throw new Error(`OpenCode ${found.status}`);
    if (!run.discussedAt) {
      await markRun({ discussedAt: Date.now() }); // разговор больше не скрыт и не уходит в уборку
      const day = store.stamp(run.startedAt || run.finishedAt);
      await oc('PUT', `/experimental/session/${sid}/instructions/entries/${ENTRY}`, {
        value: `This conversation started as the scheduled run of the agent «${it.name}» of ${day}. The owner has opened it and is here now; `
          + 'normal rules apply again (ask before sending, deleting or paying).'
      }).catch(e => console.error('[агенты] обсуждение: инструкция:', e.message));
      await oc('PATCH', `/session/${sid}`, { title: `Обсуждение: ${it.name}, ${store.dayShort(run.startedAt || run.finishedAt)}` }).catch(() => {});
      console.log(`[агенты] u${uid} «${it.name}»: запуск открыт как разговор`);
    }
    res.json({ sessionId: run.sessionId });
  }));

  // Свой список разговоров — без скрытых разговоров запусков (общий прокси /api/oc отдал бы и их)
  app.get('/api/oc/session', requireSession, async (req, res) => {
    try {
      const uid = uidOf(req);
      const ep = await containers.endpoint(uid);
      if (!ep) return res.status(409).json({ state: 'asleep', error: 'Noos AI спит' });
      containers.touch(uid);
      const hidden = store.hiddenOf(uid);
      const query = new URLSearchParams();
      for (const [k, v] of Object.entries(req.query || {})) for (const one of [].concat(v)) query.append(k, String(one));
      const wanted = Number(query.get('limit')) || 0;
      if (wanted > 0 && hidden.size) query.set('limit', String(Math.min(wanted + hidden.size, 500)));
      const r = await fetch(`http://${ep.ip}:4096/api/session${query.size ? `?${query}` : ''}`, {
        headers: { Authorization: basic(ep) }, signal: AbortSignal.timeout(30000)
      });
      const text = await r.text();
      let body;
      try { body = JSON.parse(text); } catch {
        return res.status(r.status).type(r.headers.get('content-type') || 'application/json').send(text);
      }
      const list = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : null;
      if (!list) return res.status(r.status).json(body);
      let kept = list.filter(s => !hidden.has(s?.id));
      if (wanted > 0) kept = kept.slice(0, wanted);
      res.status(r.status).json(Array.isArray(body) ? kept : { ...body, data: kept });
    } catch (e) {
      console.error('[oc] session', e.message);
      if (!res.headersSent) res.status(502).json({ error: 'Noos AI сейчас недоступен' });
    }
  });
};
