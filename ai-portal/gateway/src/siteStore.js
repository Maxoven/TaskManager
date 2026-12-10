// Версии сайта: что лежит в папке сайта на сервере и как вернуть прежнее. Помощник правит папку сайта напрямую
// (она подключена в его среду как /sites/<сайт>), а шлюз записывает её состояние версией перед каждым сообщением
// человека и после каждого ответа помощника (sitesLive.js).
// Состояние сайта — «опись»: путь файла → отпечаток содержимого (sha1) и размер. Само содержимое лежит один раз
// в objects/ под именем отпечатка, поэтому каждая следующая версия занимает место только на изменённые файлы.
// Папку сайта меняем только здесь: новый файл пишется рядом и переименовывается, по ссылкам не ходим.
//   <dataDir>/<сайт>/objects/ab/<sha1>   содержимое файлов
//   <dataDir>/<сайт>/manifests/<id>.json описи
//   <dataDir>/<сайт>/versions.json       версии: кто, когда, что изменил, опись «после»
//   <dataDir>/journal.jsonl              журнал всех действий
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const LIMITS = { files: 20000, fileBytes: 300 * 1024 * 1024, totalBytes: 1536 * 1024 * 1024, path: 400, segment: 255 };
const KEEP_VERSIONS = 30;                 // к стольким последним версиям можно вернуться
const OBJECT_GRACE_MS = 6 * 3600 * 1000;  // свежее содержимое не чистим: оно может быть нужно идущей выкладке
const LOCK_STALE_MS = 15 * 60 * 1000;
// Служебный мусор и чужие хранилища: не копируем человеку, не выкладываем и на сайте не трогаем
const NEVER = new Set(['.DS_Store', 'Thumbs.db', '.git', '.svn', '.hg']);

class SiteError extends Error {}

const root = () => config.sites.dataDir;
const storeDir = (site) => path.join(root(), site.id);
const objectFile = (site, sha) => path.join(storeDir(site), 'objects', sha.slice(0, 2), sha);
const rand = () => crypto.randomBytes(6).toString('hex');
const exists = (file) => fsp.access(file).then(() => true, () => false);

async function writeJson(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${rand()}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(value));
  await fsp.rename(tmp, file);
}
async function readJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}

// ─── Какие пути вообще считаются файлами сайта ──────────────────────────────
// Путь внутри папки сайта: без «..», без служебных знаков. null — такой файл не берём.
function cleanRel(name) {
  const rel = String(name || '').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
  if (!rel || rel.length > LIMITS.path || /[\x00-\x1f\x7f\\]/.test(rel)) return null;
  const parts = rel.split('/');
  for (const p of parts) if (!p || p === '.' || p === '..' || Buffer.byteLength(p) > LIMITS.segment) return null;
  return parts.join('/');
}
// Файл виден инструменту: не мусор, не в «живых» папках сайта (данные, загрузки), у страниц — не node_modules
function visible(site, rel) {
  const parts = rel.split('/');
  if ((site.keep || []).includes(parts[0])) return false;
  for (const p of parts) if (NEVER.has(p) || (site.pages && p === 'node_modules')) return false;
  return true;
}

// ─── Описи ──────────────────────────────────────────────────────────────────
function manifestOf(files) {
  const sorted = {};
  for (const key of Object.keys(files).sort()) sorted[key] = { h: files[key].h, s: files[key].s };
  const id = crypto.createHash('sha1').update(JSON.stringify(sorted)).digest('hex');
  return { id, files: sorted };
}
const totalBytes = (m) => Object.values(m.files).reduce((n, f) => n + f.s, 0);
async function saveManifest(site, m) {
  const file = path.join(storeDir(site), 'manifests', `${m.id}.json`);
  if (!await exists(file)) await writeJson(file, m.files);
  return m;
}
async function loadManifest(site, id) {
  const files = await readJson(path.join(storeDir(site), 'manifests', `${id}.json`), null);
  return files ? { id, files } : null;
}

async function hashFile(file) {
  const hash = crypto.createHash('sha1');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Отпечатки файлов, которые не менялись (тот же размер, время изменения и номер файла), второй раз не считаем:
// обход сайта перед каждым сообщением тогда стоит одного stat на файл.
const hashCache = new Map(); // `${сайт}\0${путь}` → { s, m, i, h }

// Что сейчас лежит в папке сайта. Ссылки и прочее необычное не берём (odd) — и не трогаем.
async function scanLive(site) {
  const files = {}; const odd = [];
  async function walk(dir, prefix) {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT' && !prefix) return; throw e; }
    for (const e of entries) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (cleanRel(rel) !== rel || !visible(site, rel)) { if (cleanRel(rel) !== rel) odd.push(rel); continue; }
      if (e.isDirectory()) await walk(path.join(dir, e.name), rel);
      else if (e.isFile()) {
        const full = path.join(dir, e.name);
        const st = await fsp.stat(full);
        const key = `${site.id}\0${rel}`;
        const known = hashCache.get(key);
        let h;
        if (known && known.s === st.size && known.m === st.mtimeMs && known.i === st.ino) h = known.h;
        else { h = await hashFile(full); hashCache.set(key, { s: st.size, m: st.mtimeMs, i: st.ino, h }); }
        files[rel] = { h, s: st.size };
      } else odd.push(rel);
    }
  }
  await walk(site.dir, '');
  return { manifest: manifestOf(files), odd };
}

// Содержимое файлов сайта — в хранилище, чтобы к этому состоянию можно было вернуться
async function storeLive(site, manifest) {
  for (const [rel, f] of Object.entries(manifest.files)) {
    const target = objectFile(site, f.h);
    if (await exists(target)) continue;
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${rand()}.tmp`;
    await fsp.copyFile(path.join(site.dir, rel), tmp);
    if (await hashFile(tmp) !== f.h) {
      await fsp.rm(tmp, { force: true });
      hashCache.delete(`${site.id}\0${rel}`); // в следующий раз посчитаем заново
      throw new SiteError('The site is being changed by someone else right now. Try again in a minute.');
    }
    await fsp.rename(tmp, target);
  }
}

// ─── Сравнение ──────────────────────────────────────────────────────────────
const same = (a, b) => (a ? a.h : null) === (b ? b.h : null);
function diff(from, to) {
  const added = [], changed = [], removed = [];
  for (const p of Object.keys(to.files)) {
    if (!from.files[p]) added.push(p);
    else if (!same(from.files[p], to.files[p])) changed.push(p);
  }
  for (const p of Object.keys(from.files)) if (!to.files[p]) removed.push(p);
  return { added, changed, removed, count: added.length + changed.length + removed.length };
}

// ─── Запись в папку сайта ───────────────────────────────────────────────────
// Каталог для файла: создаём по одному уровню и убеждаемся, что это настоящая папка, а не ссылка наружу
async function safeDir(site, relDir) {
  let dir = site.dir;
  for (const part of relDir ? relDir.split('/') : []) {
    dir = path.join(dir, part);
    let st = await fsp.lstat(dir).catch(() => null);
    // Группа шлюза пишет, помощник (он в этой группе) тоже; setgid — новые файлы внутри остаются в той же группе
    if (!st) { await fsp.mkdir(dir); await fsp.chmod(dir, 0o2775); st = await fsp.lstat(dir); }
    if (!st.isDirectory()) throw new SiteError(`Cannot write into «${relDir}»: «${path.relative(site.dir, dir)}» on the site is not a folder.`);
  }
  return dir;
}
async function removeFile(site, rel) {
  const full = path.join(site.dir, rel);
  const st = await fsp.lstat(full).catch(() => null);
  if (st && st.isFile()) await fsp.unlink(full);
  // Опустевшие папки убираем; «живые» папки сайта и корень не трогаем
  let dir = path.dirname(rel);
  while (dir && dir !== '.') {
    if (!dir.includes('/') && (site.keep || []).includes(dir)) break;
    try { await fsp.rmdir(path.join(site.dir, dir)); } catch { break; }
    dir = path.dirname(dir);
  }
}

// Привести папку сайта к описи target. Возвращает, что изменилось.
async function apply(site, target) {
  const current = (await scanLive(site)).manifest;
  const change = diff(current, target);
  const writes = [...change.added, ...change.changed];
  for (const p of writes) {
    if (!await exists(objectFile(site, target.files[p].h))) throw new SiteError('This version is no longer stored in full and cannot be restored.');
  }
  // Сначала убираем то, что мешает новым файлам (был файл — нужна папка, или наоборот), остальное удаляем в конце
  const writeSet = new Set(writes); const writeDirs = new Set();
  for (const p of writes) { let d = path.posix.dirname(p); while (d !== '.') { writeDirs.add(d); d = path.posix.dirname(d); } }
  const blocks = (r) => {
    if (writeDirs.has(r)) return true;
    let d = path.posix.dirname(r);
    while (d !== '.') { if (writeSet.has(d)) return true; d = path.posix.dirname(d); }
    return false;
  };
  const early = change.removed.filter(blocks); const late = change.removed.filter(r => !blocks(r));
  for (const p of early) await removeFile(site, p);
  for (const p of writes) {
    const dir = await safeDir(site, path.posix.dirname(p) === '.' ? '' : path.posix.dirname(p));
    const name = path.posix.basename(p);
    const full = path.join(dir, name);
    const st = await fsp.lstat(full).catch(() => null);
    if (st && !st.isFile()) throw new SiteError(`Cannot write «${p}»: something that is not a file is in its place on the site.`);
    const tmp = path.join(dir, `.${name.slice(0, 100)}.${rand()}.tmp`);
    try {
      await fsp.copyFile(objectFile(site, target.files[p].h), tmp);
      await fsp.chmod(tmp, 0o664); // помощник правит файлы через группу — после отката они должны остаться ему доступны
      await fsp.rename(tmp, full);
    } catch (e) { await fsp.rm(tmp, { force: true }); throw e; }
  }
  for (const p of late) await removeFile(site, p);
  const after = (await scanLive(site)).manifest;
  if (after.id !== target.id) throw new SiteError('The site folder does not match what was expected after the update. Nothing more was changed; tell the administrator.');
  return change;
}

// ─── Версии ─────────────────────────────────────────────────────────────────
const versionsFile = (site) => path.join(storeDir(site), 'versions.json');
const listVersions = (site) => readJson(versionsFile(site), []);
const summary = (change) => ({
  added: change.added.length, changed: change.changed.length, removed: change.removed.length,
  files: [...change.added.map(p => `+ ${p}`), ...change.changed.map(p => `~ ${p}`), ...change.removed.map(p => `- ${p}`)].slice(0, 60)
});

async function addVersion(site, entry) {
  const versions = await listVersions(site);
  const version = { n: versions.length, at: new Date().toISOString(), ...entry };
  versions.push(version);
  await writeJson(versionsFile(site), versions);
  return version;
}

// Текущее состояние сайта записано как версия: самая первая («до портала»), правки помощника (as — чьи и что это)
// и любые правки мимо портала. Возвращает опись сайта сейчас; содержимое всех его файлов после этого есть в хранилище.
async function checkpoint(site, as = null) {
  const { manifest, odd } = await scanLive(site);
  const versions = await listVersions(site);
  const last = versions[versions.length - 1];
  if (!last || last.after !== manifest.id) {
    await storeLive(site, manifest);
    await saveManifest(site, manifest);
    const before = last ? await loadManifest(site, last.after) : null;
    await addVersion(site, {
      kind: !last ? 'baseline' : as ? 'edit' : 'outside', user: as?.user ?? null, after: manifest.id,
      note: !last ? 'Состояние сайта до первой правки через портал' : as?.note || 'Сайт изменён не через портал',
      ...(before ? summary(diff(before, manifest)) : { added: 0, changed: 0, removed: 0, files: [] })
    });
  }
  return { manifest, odd };
}

// Чистка: описи и содержимое, на которые больше ничто не ссылается
async function prune(site) {
  const versions = await listVersions(site);
  const keepIds = new Set(versions.slice(-KEEP_VERSIONS).map(v => v.after));
  const used = new Set();
  const dir = path.join(storeDir(site), 'manifests');
  for (const name of await fsp.readdir(dir).catch(() => [])) {
    const id = name.replace(/\.json$/, '');
    if (!keepIds.has(id)) { await fsp.rm(path.join(dir, name), { force: true }); continue; }
    for (const f of Object.values((await loadManifest(site, id))?.files || {})) used.add(f.h);
  }
  const objects = path.join(storeDir(site), 'objects');
  const now = Date.now();
  for (const sub of await fsp.readdir(objects).catch(() => [])) {
    for (const name of await fsp.readdir(path.join(objects, sub)).catch(() => [])) {
      const file = path.join(objects, sub, name);
      if (used.has(name)) continue;
      const st = await fsp.stat(file).catch(() => null);
      if (st && now - st.mtimeMs > OBJECT_GRACE_MS) await fsp.rm(file, { force: true });
    }
  }
  // Остаток прежней схемы с копиями: папка приёма архивов больше не нужна
  await fsp.rm(path.join(storeDir(site), 'incoming'), { recursive: true, force: true });
}

// ─── Очередь: с одним сайтом работает кто-то один (и в шлюзе, и из командной строки администратора) ───
const queues = new Map();
async function locked(site, work) {
  const prev = queues.get(site.id) || Promise.resolve();
  let release; const mine = new Promise(r => { release = r; });
  queues.set(site.id, prev.then(() => mine));
  await prev;
  const lock = path.join(storeDir(site), 'lock');
  try {
    await fsp.mkdir(storeDir(site), { recursive: true });
    const until = Date.now() + 120000;
    for (;;) {
      try { await fsp.mkdir(lock); break; } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        const st = await fsp.stat(lock).catch(() => null);
        if (st && Date.now() - st.mtimeMs > LOCK_STALE_MS) { await fsp.rmdir(lock).catch(() => {}); continue; }
        if (Date.now() > until) throw new SiteError('Someone else is working with this site right now. Try again in a couple of minutes.');
        await new Promise(r => setTimeout(r, 300));
      }
    }
    try { return await work(); } finally { await fsp.rmdir(lock).catch(() => {}); }
  } finally { release(); }
}

function journal(entry) {
  try {
    fs.mkdirSync(root(), { recursive: true });
    fs.appendFileSync(path.join(root(), 'journal.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  } catch (e) { console.error('[sites] журнал:', e.message); }
}

module.exports = {
  SiteError, LIMITS, KEEP_VERSIONS, cleanRel, visible, manifestOf, totalBytes, scanLive, diff, apply,
  saveManifest, loadManifest, listVersions, addVersion, checkpoint, summary, prune, locked, journal
};
