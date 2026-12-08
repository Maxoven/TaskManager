// Навык «Сайты» появляется у помощника и исчезает сам — вслед за разрешением администратора (sitesAccess.js).
// Раз в 20 секунд сверяем работающие среды: есть разрешение — в настройках OpenCode человека должен быть сервис «sites»,
// нет (сняли или вышел срок) — его там быть не должно. Сам доступ шлюз проверяет при каждом обращении,
// так что запись в настройках — только чтобы помощник видел инструменты; подделать её бесполезно.
const config = require('./config');
const containers = require('./containers');
const services = require('./services');
const access = require('./sitesAccess');

const EVERY_MS = 20000;
const SERVER = {
  type: 'remote',
  url: `http://${config.llm.host}:${config.llm.port}/mcp/sites`,
  oauth: false,
  headers: { Authorization: 'Bearer {env:AIPORTAL_TOKEN}' }
};

const RECHECK_MS = 3 * 60 * 1000; // и без перемен время от времени сверяем с настройками в самой среде
const applied = new Map(); // человек → { want: что выставлено (true — навык есть), at: когда сверяли }
let busy = false;

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const running = new Set(await containers.listRunning());
    for (const id of applied.keys()) if (!running.has(id)) applied.delete(id); // после сна сверим заново
    for (const id of running) {
      const want = access.sitesOf(id).length > 0;
      const was = applied.get(id);
      if (was && was.want === want && Date.now() - was.at < RECHECK_MS) continue;
      const ep = await containers.endpoint(id);
      if (!ep) continue;
      try {
        if (await services.setBuiltin(id, ep, 'sites', want ? SERVER : null)) console.log(`[sites] u${id}: навык ${want ? 'включён' : 'выключен'}`);
        applied.set(id, { want, at: Date.now() });
      } catch (e) {
        // Среда ещё запускается или настройки повреждены — попробуем на следующем круге
        if (!/fetch failed|ECONNREFUSED/i.test(String(e.message))) console.error(`[sites] u${id}:`, e.message);
      }
    }
  } catch (e) {
    console.error('[sites] сверка:', e.message);
  } finally { busy = false; }
}

function start() {
  setInterval(tick, EVERY_MS).unref();
}

module.exports = { start, tick, SERVER };
