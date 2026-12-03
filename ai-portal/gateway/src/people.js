// Список людей портала — это учётки Task Manager (вход у нас его аккаунтом). Нужен, чтобы выбрать, с кем поделиться разговором.
// Читаем только имя и адрес из его базы; настройки подключения берём из его же .env. Список держим в памяти минуту.
const fs = require('fs');
const config = require('./config');

const TTL_MS = 60000;
let cache = { at: 0, list: null };
let pool = null;

function dbOptions() {
  const env = {};
  for (const line of fs.readFileSync(config.taskmanagerEnvFile, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  if (env.DATABASE_URL) return { connectionString: env.DATABASE_URL };
  return {
    host: env.DB_HOST || 'localhost', port: parseInt(env.DB_PORT, 10) || 5432,
    user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME,
    ssl: env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined
  };
}

async function load() {
  // Для запуска у себя без базы Task Manager: файл со списком [{ id, name, email }]
  if (process.env.PEOPLE_FILE) return JSON.parse(fs.readFileSync(process.env.PEOPLE_FILE, 'utf8'));
  if (!pool) {
    const { Pool } = require('pg');
    pool = new Pool({ ...dbOptions(), max: 2, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000 });
    pool.on('error', (e) => console.error('[people]', e.message));
  }
  const { rows } = await pool.query('SELECT id, name, email FROM users WHERE is_verified ORDER BY lower(name), id');
  return rows;
}

async function list() {
  if (cache.list && Date.now() - cache.at < TTL_MS) return cache.list;
  try {
    const rows = await load();
    cache = { at: Date.now(), list: rows.map(r => ({ id: Number(r.id), name: String(r.name || '').trim() || r.email, email: r.email })) };
  } catch (e) {
    console.error('[people]', e.message);
    if (!cache.list) throw e; // покажем прежний список, если он есть
  }
  return cache.list;
}

module.exports = { list };
