// Версии сайтов при прямой правке. Помощник меняет файлы живого сайта сам (папки подключены в среду как /sites/<сайт>),
// поэтому шлюз записывает состояние сайта версией в двух местах:
//   - перед каждым сообщением человека, у которого подключены сайты (что изменилось с прошлого раза — мимо портала);
//   - после ответа помощника: правки этого ответа — отдельная версия с его автором (сверка в sitesSync.js).
// К любой из них можно вернуться инструментом rollback или командой bin/sites.js rollback.
const fsp = require('fs/promises');
const path = require('path');
const containers = require('./containers');
const store = require('./siteStore');
const config = require('./config');

const WAIT_MS = 15000; // дольше сообщение человека не задерживаем: запись версии доделается сама
const busy = new Set(); // чьи помощники заняты ответом (после ответа — записать версию)

const byIds = (ids) => config.sites.list.filter(s => ids.includes(s.id));
const idsOf = (text) => String(text || '').split(',').filter(Boolean);

// Файлы, выложенные на сервер руками (scp, rsync), приходят закрытыми для группы (644/755), и помощник их править
// не может. Перед каждым сообщением открываем на запись группе всё, что принадлежит шлюзу (это и есть такие файлы);
// у папок — ещё setgid, чтобы новые файлы оставались в общей группе. Файлы помощника и так открыты.
async function openUp(dir) {
  const me = process.getuid();
  const walk = async (d) => {
    let entries;
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(d, e.name);
      const st = await fsp.lstat(full).catch(() => null);
      if (!st) continue;
      const want = e.isDirectory() ? st.mode | 0o2070 : st.mode | 0o060;
      if (st.uid === me && (st.mode & 0o7777) !== (want & 0o7777)) {
        await fsp.chmod(full, want & 0o7777).catch(err => console.error(`[sites] не открыл ${full}:`, err.message));
      }
      if (e.isDirectory()) await walk(full);
    }
  };
  await walk(dir);
}

async function save(sites, as) {
  for (const site of sites) {
    await openUp(site.dir);
    try {
      await store.locked(site, async () => {
        await store.checkpoint(site, as);
        await store.prune(site).catch(e => console.error('[sites] чистка:', e.message));
      });
    } catch (e) {
      console.error(`[sites] ${site.id}: версия не записана:`, e.message);
    }
  }
}

// Перед сообщением: записать, каким сайт был до него. Ждём не дольше WAIT_MS.
async function beforePrompt(userId) {
  const { have } = await containers.sitesMounts(userId).catch(() => ({ have: '' }));
  const sites = byIds(idsOf(have));
  if (!sites.length) return;
  busy.add(Number(userId));
  await Promise.race([save(sites, null), new Promise(r => setTimeout(r, WAIT_MS))]);
}

// Сверка раз в 20 секунд: помощник был занят и освободился — его правки записываем версией
async function afterAnswer(userId, mounted, idleNow) {
  const id = Number(userId);
  if (!idleNow) { busy.add(id); return; }
  if (!busy.delete(id)) return;
  const sites = byIds(idsOf(mounted));
  if (sites.length) await save(sites, { user: id, note: 'Правки помощника' });
}

module.exports = { beforePrompt, afterAnswer };
