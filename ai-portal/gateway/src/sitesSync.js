// Навык «Сайты» появляется у помощника и исчезает сам — вслед за разрешением администратора (sitesAccess.js).
// Раз в 20 секунд сверяем работающие среды:
//   - инструменты: есть разрешение — в настройках OpenCode человека есть сервис «sites», нет — его там нет;
//   - папки сайтов: в среде подключены ровно разрешённые сайты (/sites/<сайт>). Разошлось — среду пересоздаём, когда
//     помощник свободен. Снятый сайт отключаем и у занятого помощника, если он не освободился за FORCE_MS;
//   - версии: помощник закончил ответ — его правки записываем версией (sitesLive.js).
// Сам доступ к инструментам шлюз проверяет при каждом обращении, запись в настройках — только чтобы помощник их видел.
const config = require('./config');
const containers = require('./containers');
const services = require('./services');
const access = require('./sitesAccess');
const live = require('./sitesLive');

const EVERY_MS = 20000;
const FORCE_MS = 5 * 60 * 1000;
const SERVER = {
  type: 'remote',
  url: `http://${config.llm.host}:${config.llm.port}/mcp/sites`,
  oauth: false,
  headers: { Authorization: 'Bearer {env:AIPORTAL_TOKEN}' }
};

const RECHECK_MS = 3 * 60 * 1000; // и без перемен время от времени сверяем с настройками в самой среде
const applied = new Map(); // человек → { want: что выставлено (true — навык есть), at: когда сверяли }
const mismatchSince = new Map(); // человек → с какого времени подключённые папки не совпадают с разрешёнными
let busy = false;

async function syncTools(id) {
  const want = access.sitesOf(id).length > 0;
  const was = applied.get(id);
  if (was && was.want === want && Date.now() - was.at < RECHECK_MS) return;
  const ep = await containers.endpoint(id);
  if (!ep) return;
  try {
    if (await services.setBuiltin(id, ep, 'sites', want ? SERVER : null)) console.log(`[sites] u${id}: навык ${want ? 'включён' : 'выключен'}`);
    applied.set(id, { want, at: Date.now() });
  } catch (e) {
    // Среда ещё запускается или настройки повреждены — попробуем на следующем круге
    if (!/fetch failed|ECONNREFUSED/i.test(String(e.message))) console.error(`[sites] u${id}:`, e.message);
  }
}

async function syncMounts(id) {
  const { have, want } = await containers.sitesMounts(id);
  if (!have && !want) return;
  const idleNow = await containers.idle(id);
  if (have) await live.afterAnswer(id, have, idleNow);
  if (have === want) { mismatchSince.delete(id); return; }
  if (!mismatchSince.has(id)) mismatchSince.set(id, Date.now());
  const removing = have.split(',').some(s => s && !want.split(',').includes(s));
  const overdue = Date.now() - mismatchSince.get(id) > FORCE_MS;
  if (!idleNow && !(removing && overdue)) return;
  console.log(`[sites] u${id}: папки сайтов «${have || '—'}» → «${want || '—'}»${idleNow ? '' : ' (помощник занят, отключаю по сроку)'} — пересоздаю среду`);
  mismatchSince.delete(id);
  await containers.recreate(id);
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const running = new Set(await containers.listRunning());
    for (const id of applied.keys()) if (!running.has(id)) applied.delete(id); // после сна сверим заново
    for (const id of running) {
      try {
        await syncMounts(id);
        await syncTools(id);
      } catch (e) {
        console.error(`[sites] u${id}:`, e.message);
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
