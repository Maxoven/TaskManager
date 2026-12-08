// Кому разрешено править сайты. По умолчанию — никому: разрешение выдаёт и снимает только администратор
// командой на сервере (bin/sites.js), на странице портала такой кнопки нет. Файл читаем при каждом обращении,
// поэтому перезапускать шлюз после изменения не нужно.
//   data/sites/access.json: { grants: [{ user, site, until | null, at }] }
const fs = require('fs');
const path = require('path');
const config = require('./config');

const file = () => path.join(config.sites.dataDir, 'access.json');
// Разрешения выдаются на сайт целиком: программа сайта открывается тем же разрешением, что и его страницы
const accessId = (site) => site.access || site.id;
const accessIds = () => [...new Set(config.sites.list.map(accessId))];

let cache = { mtime: -1, grants: [] };
function load() {
  let mtime = 0;
  try { mtime = fs.statSync(file()).mtimeMs; } catch { cache = { mtime: 0, grants: [] }; return []; }
  if (mtime !== cache.mtime) {
    try {
      const data = JSON.parse(fs.readFileSync(file(), 'utf8'));
      cache = { mtime, grants: Array.isArray(data.grants) ? data.grants : [] };
    } catch (e) {
      console.error('[sites] файл разрешений не читается — считаем, что разрешений нет:', e.message);
      cache = { mtime, grants: [] };
    }
  }
  return cache.grants;
}
function save(grants) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ grants }, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file());
}

const live = (g, now = Date.now()) => !g.until || Date.parse(g.until) > now;

// Действующие разрешения человека: [{ site, until }]
function grantsOf(userId) {
  const known = new Set(accessIds());
  return load().filter(g => Number(g.user) === Number(userId) && known.has(g.site) && live(g)).map(g => ({ site: g.site, until: g.until || null }));
}
const allowed = (userId, site) => grantsOf(userId).some(g => g.site === accessId(site));
const sitesOf = (userId) => { const ids = new Set(grantsOf(userId).map(g => g.site)); return config.sites.list.filter(s => ids.has(accessId(s))); };
const untilOf = (userId, site) => grantsOf(userId).find(g => g.site === accessId(site))?.until || null;

function grant(userId, site, until) {
  const grants = load().filter(g => live(g) && !(Number(g.user) === Number(userId) && g.site === site));
  grants.push({ user: Number(userId), site, until: until || null, at: new Date().toISOString() });
  save(grants);
}
// site не указан — снять все разрешения человека. Возвращает, сколько снято.
function revoke(userId, site) {
  const before = load().filter(live);
  const grants = before.filter(g => !(Number(g.user) === Number(userId) && (!site || g.site === site)));
  save(grants);
  return before.length - grants.length;
}
const all = () => load().filter(live);

module.exports = { accessId, accessIds, grantsOf, allowed, sitesOf, untilOf, grant, revoke, all };
