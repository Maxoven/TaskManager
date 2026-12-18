// Адреса «Поделиться разговором»: /api/people и /api/shares/*; /api/files/talk/<разговор> — файлы своего разговора. Сами копии разговоров — в shares.js.
const shares = require('./shares');
const agents = require('./agents');

module.exports = function shareRoutes(app, { requireSession, json, containers, people }) {
  // Получатель читает копию, которую шлюз хранит у себя, — рабочее место владельца для этого не нужно и не будится.
  const shareFail = (res, e, where) => {
    if (e instanceof shares.ShareError) return res.status(e.status).json({ error: e.message });
    console.error('[shares]', where, e.message);
    res.status(500).json({ error: 'Не получилось. Попробуйте ещё раз.' });
  };
  const me = (req) => ({ id: Number(req.session.uid), name: req.session.name || req.session.email });

  // С кем можно поделиться. Без запроса — коллеги с рабочей почтой и те, с кем я уже делюсь (чтобы показать их имена).
  // С запросом ?q= — поиск по имени или адресу среди остальных людей портала.
  app.get('/api/people', requireSession, async (req, res) => {
    try {
      const uid = Number(req.session.uid);
      if (req.query.q !== undefined) {
        return res.json({ people: (await people.search(req.query.q)).filter(p => p.id !== uid) });
      }
      const mine = new Set(shares.listFor(uid).mine.flatMap(m => m.recipients));
      res.json({ people: (await people.list()).filter(p => p.id !== uid && (people.isTeam(p) || mine.has(p.id))) });
    } catch {
      res.status(502).json({ error: 'Не получилось получить список людей. Попробуйте ещё раз.' });
    }
  });

  // Панель «Файлы», вид «Этот разговор»: что из рабочей папки относится к разговору
  app.get('/api/files/talk/:sessionId', requireSession, async (req, res) => {
    try {
      if (!/^[A-Za-z0-9_-]+$/.test(req.params.sessionId)) return res.status(404).json({ error: 'Разговор не найден.' });
      const ep = await containers.endpoint(req.session.uid);
      if (!ep) return res.status(409).json({ state: 'asleep', error: 'Noos AI спит' });
      res.json({ files: await shares.talkFiles(ep, req.params.sessionId) });
    } catch (e) { shareFail(res, e, 'talk files'); }
  });

  app.get('/api/shares', requireSession, (req, res) => res.json(shares.listFor(Number(req.session.uid))));

  // Поделиться своим разговором или изменить, кто его видит (пустой список — перестать делиться)
  app.put('/api/shares/session/:sessionId', requireSession, json, async (req, res) => {
    try {
      // Скрытый разговор запуска агента: поделиться им нельзя, пока его не открыли кнопкой «Обсудить»
      if (agents.isHidden(req.session.uid, req.params.sessionId)) throw new shares.ShareError('Разговор не найден.', 404);
      const ep = await containers.endpoint(req.session.uid);
      if (!ep) return res.status(409).json({ state: 'asleep', error: 'Noos AI спит' });
      containers.touch(req.session.uid);
      res.json({ share: await shares.share(me(req), ep, req.params.sessionId, req.body?.recipients, req.body?.writers, await people.list()) });
    } catch (e) { shareFail(res, e, 'share'); }
  });

  // Страница зовёт это после каждого ответа помощника в разговоре, которым делятся: копия у получателей обновляется
  app.post('/api/shares/session/:sessionId/refresh', requireSession, async (req, res) => {
    try {
      const ep = await containers.endpoint(req.session.uid);
      if (!ep) return res.json({ share: null });
      res.json({ share: await shares.refresh(Number(req.session.uid), ep, req.params.sessionId) });
    } catch (e) { shareFail(res, e, 'refresh'); }
  });

  app.delete('/api/shares/session/:sessionId', requireSession, async (req, res) => {
    try {
      await shares.unshare(Number(req.session.uid), req.params.sessionId);
      res.json({ ok: true });
    } catch (e) { shareFail(res, e, 'unshare'); }
  });

  // Кому разрешено писать, заодно узнаёт, работает ли сейчас рабочее место владельца: тогда разговор можно смотреть вживую
  app.get('/api/shares/:id', requireSession, async (req, res) => {
    try {
      const data = await shares.open(req.params.id, Number(req.session.uid));
      if (data.canWrite) data.running = !!(await containers.endpoint(data.ownerId).catch(() => null));
      res.json(data);
    } catch (e) { shareFail(res, e, 'open'); }
  });

  app.get('/api/shares/:id/file', requireSession, (req, res) => {
    try {
      const found = shares.fileOf(req.params.id, Number(req.session.uid), String(req.query.path || ''));
      const missing = (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'Файл не найден.' }); };
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (found.type) {
        res.setHeader('Cache-Control', 'private, max-age=300');
        return res.type(found.type).sendFile(found.file, missing);
      }
      // Документы только скачиваются: открытый прямо на портале чужой файл (например, страница) мог бы действовать от имени читателя
      res.setHeader('Cache-Control', 'private, no-cache');
      res.type('application/octet-stream').download(found.file, found.name, missing);
    } catch (e) { shareFail(res, e, 'file'); }
  });

  // Получатель убирает чужой разговор из своего списка
  app.delete('/api/shares/:id/recipient', requireSession, async (req, res) => {
    try {
      await shares.leave(req.params.id, Number(req.session.uid));
      res.json({ ok: true });
    } catch (e) { shareFail(res, e, 'leave'); }
  });
};
