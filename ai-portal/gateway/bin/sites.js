#!/usr/bin/env node
// Управление навыком «Сайты» — только с сервера, руками администратора. На странице портала этого нет.
//   node bin/sites.js who                                  — у кого навык включён и до какого времени
//   node bin/sites.js grant <почта|номер> <сайт|all> [часов|forever]   — включить (по умолчанию на 24 часа)
//   node bin/sites.js revoke <почта|номер> [сайт|all]      — выключить
//   node bin/sites.js history <сайт>                       — версии сайта
//   node bin/sites.js rollback <сайт> <номер версии>       — вернуть сайт к версии
//   node bin/sites.js journal [сколько строк]              — журнал: кому включали, кто откатывал и перезапускал
// Работающей среде папки сайтов подключаются сами: когда помощник свободен, шлюз за полминуты пересоздаёт среду.
// Снятый сайт отключается и у занятого помощника — не позже чем через 5 минут.
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const access = require('../src/sitesAccess');
const store = require('../src/siteStore');
const people = require('../src/people');

const DEFAULT_HOURS = 24;
const when = (iso) => new Date(iso).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const fail = (text) => { console.error(text); process.exit(1); };

async function person(text) {
  const list = await people.list();
  const q = String(text || '').trim().toLowerCase();
  if (!q) fail('Укажите почту или номер человека.');
  const found = /^\d+$/.test(q) ? list.filter(p => p.id === Number(q))
    : list.filter(p => p.email.toLowerCase() === q).concat(list.filter(p => p.email.toLowerCase() !== q && p.name.toLowerCase().includes(q)));
  if (!found.length) fail(`Человек «${text}» не найден среди учёток Task Manager.`);
  if (found.length > 1 && found[0].email.toLowerCase() !== q) fail(`Подходят несколько человек: ${found.map(p => `${p.name} <${p.email}>`).join('; ')}. Укажите почту.`);
  return found[0];
}

function siteIds(text) {
  const ids = access.accessIds();
  if (!text || text === 'all') return ids;
  if (!ids.includes(text)) fail(`Нет сайта «${text}». Есть: ${ids.join(', ')}.`);
  return [text];
}
const siteById = (id) => config.sites.list.find(s => s.id === id) || fail(`Нет сайта «${id}». Есть: ${config.sites.list.map(s => s.id).join(', ')}.`);

async function main() {
  const [cmd, a, b, c] = process.argv.slice(2);
  if (cmd === 'who') {
    const names = new Map((await people.list()).map(p => [p.id, p]));
    const grants = access.all();
    if (!grants.length) return console.log('Навык «Сайты» сейчас выключен у всех.');
    for (const g of grants) {
      const p = names.get(Number(g.user));
      console.log(`${p ? `${p.name} <${p.email}>` : `человек №${g.user}`} — ${g.site} — ${g.until ? `до ${when(g.until)} (Москва)` : 'без срока'}`);
    }
    return;
  }
  if (cmd === 'grant') {
    const p = await person(a);
    const forever = c === 'forever';
    const hours = forever ? 0 : (c === undefined ? DEFAULT_HOURS : Number(c));
    if (!forever && !(hours > 0 && hours <= 24 * 365)) fail('Срок — число часов или слово forever.');
    const until = forever ? null : new Date(Date.now() + hours * 3600 * 1000).toISOString();
    for (const id of siteIds(b)) {
      access.grant(p.id, id, until);
      store.journal({ user: p.id, site: id, action: 'grant', until, by: 'admin' });
      console.log(`Включено: ${p.name} <${p.email}> — ${id} — ${until ? `до ${when(until)} (Москва)` : 'без срока'}`);
    }
    return;
  }
  if (cmd === 'revoke') {
    const p = await person(a);
    let n = 0;
    for (const id of siteIds(b)) { n += access.revoke(p.id, id); store.journal({ user: p.id, site: id, action: 'revoke', by: 'admin' }); }
    return console.log(n ? `Выключено: ${p.name} <${p.email}> — ${siteIds(b).join(', ')}` : `У ${p.name} навык и так был выключен.`);
  }
  if (cmd === 'history') {
    const site = siteById(a);
    const versions = await store.listVersions(site);
    if (!versions.length) return console.log('Версий пока нет.');
    const names = new Map((await people.list()).map(p => [p.id, p.name]));
    for (const v of versions.slice(-30)) {
      console.log(`${v.n}. ${when(v.at)} — ${v.kind}${v.user != null ? ` — ${names.get(v.user) || `№${v.user}`}` : ''} — ${v.note || ''} (+${v.added} ~${v.changed} -${v.removed})`);
    }
    return;
  }
  if (cmd === 'rollback') {
    const { rollback } = require('../src/sitesMcp');
    try { console.log(await rollback(null, siteById(a), { version: Number(b) }, 'admin')); } catch (e) { fail(e.message); }
    return;
  }
  if (cmd === 'journal') {
    const file = path.join(config.sites.dataDir, 'journal.jsonl');
    if (!fs.existsSync(file)) return console.log('Журнал пуст.');
    const names = new Map((await people.list()).map(p => [p.id, p.name]));
    for (const line of fs.readFileSync(file, 'utf8').trim().split('\n').slice(-(Number(a) || 40))) {
      try {
        const { at, user, site, action, ...rest } = JSON.parse(line);
        console.log(`${when(at)} — ${user != null ? names.get(user) || `№${user}` : 'администратор'} — ${site || ''} — ${action} ${Object.keys(rest).length ? JSON.stringify(rest) : ''}`);
      } catch { /* битая строка */ }
    }
    return;
  }
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 10).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
}

main().then(() => process.exit(0), (e) => { console.error(e.message || e); process.exit(1); });
