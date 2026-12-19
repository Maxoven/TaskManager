// Отчёты агентов на почту: после запуска портал сам шлёт отчёт на адрес учётки хозяина, если у агента это включено
// (email: important — новости, ждёт решения, не получилось; all — ещё и «всё в порядке»). Отправитель — общий адрес,
// с которого пишет Task Manager: SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS из его .env (или из gateway/.env, если заданы там).
const fs = require('fs');
const config = require('./config');

const STATUS = { ok: 'всё в порядке', news: 'есть новости', needs_you: 'ждёт вашего решения', failed: 'не получилось' };
let transport = null;
let from = null;

function smtpSettings() {
  const env = {};
  try {
    Object.assign(env, require('dotenv').parse(fs.readFileSync(config.taskmanagerEnvFile))); // читаем так же, как сам Task Manager
  } catch { /* нет .env Task Manager — только свои настройки */ }
  const pick = (k) => process.env[k] || env[k] || '';
  return { host: pick('SMTP_HOST') || 'send.one.com', port: parseInt(pick('SMTP_PORT'), 10) || 587, user: pick('SMTP_USER'), pass: pick('SMTP_PASS') };
}

function mailer() {
  if (transport) return transport;
  const s = smtpSettings();
  if (!s.user || !s.pass) return null;
  transport = require('nodemailer').createTransport({
    host: s.host, port: s.port, secure: s.port === 465, auth: { user: s.user, pass: s.pass },
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000
  });
  from = `"Noos AI" <${s.user}>`;
  return transport;
}

const oneLine = (v) => String(v || '').replace(/\s+/g, ' ').trim();

// Письмо: тема «Агент «Сводка писем»: есть новости — <заголовок>», внутри отчёт, что нужно от человека, ссылка на агента
function compose({ item, rec, autopaused = false }) {
  const status = STATUS[rec.status] || rec.status;
  const headline = oneLine(rec.headline);
  const subject = `Агент «${oneLine(item.name)}»: ${status}${headline ? ` — ${headline}` : ''}`.slice(0, 200);
  const parts = [];
  if (headline) parts.push(headline);
  if (rec.status === 'failed' && rec.reasonText) parts.push(String(rec.reasonText).trim());
  if (rec.summary) parts.push(String(rec.summary).trim());
  if (rec.needs) parts.push(`Что нужно от вас:\n${String(rec.needs).trim()}`);
  if (autopaused) parts.push('Агент не справился несколько раз подряд и поставлен на паузу. Возобновить его можно на странице агента.');
  parts.push(`Открыть агента: ${config.publicUrl}/#/agents/${item.id}`);
  parts.push('—\nПисьмо отправил портал Noos AI: для этого агента включены отчёты на почту. '
    + 'Выключить или выбрать, какие присылать, можно на странице агента.');
  return { subject, text: parts.join('\n\n') };
}

async function sendReport({ to, item, rec, autopaused }) {
  const t = mailer();
  if (!t) throw new Error('не заданы SMTP_USER и SMTP_PASS');
  if (!to) throw new Error('нет адреса хозяина');
  const { subject, text } = compose({ item, rec, autopaused });
  // Auto-Submitted: автоответчики («я в отпуске») не отвечают на такие письма
  await t.sendMail({ from, to, subject, text, headers: { 'Auto-Submitted': 'auto-generated' } });
}

module.exports = { sendReport, compose, smtpSettings };
