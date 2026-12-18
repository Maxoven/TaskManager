// Кто последним писал помощнику этого человека и идёт ли у него сейчас запуск агента по расписанию. Без зависимостей:
// его читают MCP-серверы шлюза (sitesMcp.js, agentsMcp.js), а пишут guestRoutes.js и agentsRunner.js.
// Помощник действует сразу после сообщения, поэтому откат сайта «по просьбе гостя» или без хозяина и новый агент,
// придуманный гостем или самим запуском, останавливаются здесь, а не только правилом в инструкции.
// Отметка «кто последний» общая на всё рабочее место, поэтому отдельно помним разговор последнего гостя и разговор
// запуска: пока они в работе, агентов не меняют, даже если хозяин тем временем написал в своём чате (agentsMcp.js).
// После перезапуска шлюза отметок нет; идущий запуск agentsRunner.start() отмечает заново сразу при старте.
const last = new Map();   // хозяин среды → { kind: 'owner' | 'guest' | 'schedule', name, at }
const guests = new Map(); // хозяин среды → { sid, name, at } — разговор, в который последним писал гость
const runs = new Map();   // хозяин среды → { pid, runId, startedAt, sid, key } — идущий запуск агента

// sid — разговор, в который пришло сообщение (для гостя и хозяина)
function note(uid, kind, name = null, sid = null) {
  uid = Number(uid);
  name = name ? String(name).slice(0, 80) : null;
  last.set(uid, { kind, name, at: Date.now() });
  if (kind === 'guest' && sid) guests.set(uid, { sid: String(sid), name, at: Date.now() });
  else if (kind === 'owner' && sid && guests.get(uid)?.sid === String(sid)) guests.delete(uid); // хозяин написал в тот же разговор после гостя
}
const of = (uid) => last.get(Number(uid));
const guestOf = (uid) => guests.get(Number(uid));

function setRun(uid, info) {
  if (info) runs.set(Number(uid), { ...info });
  else runs.delete(Number(uid));
}
const runOf = (uid) => runs.get(Number(uid));

module.exports = { note, of, guestOf, setRun, runOf };
