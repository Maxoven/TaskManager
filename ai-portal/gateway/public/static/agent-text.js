// Агенты: тексты расписания, времени, состояний и служебной строки «[[агент: …]]». Чистые функции без DOM — их же проверяют тесты.
// Расписание считается по московскому времени (UTC+3, без летнего времени); те же фразы строит шлюз (scheduleText).
const MSK = 'Europe/Moscow';

// '08:00' → '8:00': часы без ведущего нуля
export const hm = (t) => String(t || '').replace(/^0(\d)/, '$1');

// Дни недели в фразе «По понедельникам…»: 1 = понедельник … 7 = воскресенье
const DAYS = ['понедельникам', 'вторникам', 'средам', 'четвергам', 'пятницам', 'субботам', 'воскресеньям'];

// Фраза расписания — та же таблица, что в шлюзе (контракт §2)
export function schedulePhrase(s) {
  switch (s?.kind) {
    case 'daily': return `Каждый день в ${hm(s.time)}`;
    case 'weekdays': return `По будням в ${hm(s.time)}`;
    case 'weekly': return `По ${DAYS[(Number(s.day) || 1) - 1] || DAYS[0]} в ${hm(s.time)}`;
    case 'hours': {
      const every = Number(s.every) || 1;
      const head = every === 1 ? 'Каждый час' : `Каждые ${every} часа`;
      return `${head} с ${hm(s.from)} до ${hm(s.to)}${s.weekdaysOnly ? ', по будням' : ''}`;
    }
    default: return '';
  }
}

// 'H:MM' по Москве
export function msk(ms) {
  const parts = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: MSK }).formatToParts(new Date(ms));
  const get = (type) => parts.find(p => p.type === type)?.value || '00';
  return `${Number(get('hour'))}:${get('minute')}`;
}

// День по Москве — для сравнения «сегодня / завтра»
const mskDay = (ms) => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: MSK }).format(new Date(ms));

// Когда следующий запуск: «сегодня в 8:00», «завтра в 8:00», «22 дек. в 9:00»
export function nextRunPhrase(ms, now = Date.now()) {
  const time = msk(ms);
  const day = mskDay(ms);
  if (day === mskDay(now)) return `сегодня в ${time}`;
  if (day === mskDay(now + 86400000)) return `завтра в ${time}`; // в Москве нет перехода на летнее время: сутки всегда 24 часа
  return `${new Date(ms).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: MSK })} в ${time}`;
}

// Браузер живёт не по Москве — к фразам расписания и следующего запуска дописываем « (мск)»
export const notMoscow = () => Intl.DateTimeFormat().resolvedOptions().timeZone !== MSK;

// plural(5, ['запуск', 'запуска', 'запусков']) → 'запусков'
export function plural(n, [one, few, many]) {
  const a = Math.abs(Math.trunc(Number(n) || 0));
  const d = a % 10, h = a % 100;
  if (d === 1 && h !== 11) return one;
  if (d >= 2 && d <= 4 && (h < 12 || h > 14)) return few;
  return many;
}

// Тексты состояний агента и статусов запуска (контракт §4)
export const STATE_TEXT = {
  ok: 'Всё в порядке',
  news: 'Есть новости',
  needs_you: 'Ждёт вашего решения',
  failed: 'Не получилось',
  skipped: 'Пропущено',
  stopped: 'Остановлено',
  running: 'Выполняется',
  queued: 'В очереди',
  paused: 'На паузе',
  never: 'Ещё не запускался'
};

// Метка в боковой панели — только у непрочитанного
export const PILL_TEXT = { news: 'новое', needs_you: 'ждёт вас', failed: 'ошибка' };

// ─── Настройка агента в обычном разговоре ───
// «+ Новый агент» и «Изменить» открывают новый разговор: страница показывает вступление (его нет у помощника и в истории),
// а к первому сообщению человека первой строкой добавляет служебную «[[агент: …]]» — по ней помощник понимает, что настраивает агента.
// На странице эта строка не видна, как и «[[от: …]]» (если в разговоре есть гости, шлюз ставит «[[от: …]]» первой).
export const NEW_INTRO = 'Расскажите, что должен делать агент и как часто — я всё настрою. Например: «каждое утро в 9:00 присылай сводку новых писем от клиентов» или «по пятницам проверяй цены у конкурентов и пиши, что изменилось».';

// Вступление для «Изменить»: что сейчас делает агент; текст задания — первые 200 знаков
export function editIntro(item) {
  const text = String(item?.instruction || '').replace(/\s+/g, ' ').trim();
  const brief = text.length > 200 ? `${text.slice(0, 200).trimEnd()}…` : text;
  // Посреди фразы — со строчной буквы; « (мск)» — как на странице агента
  const phrase = item?.scheduleText || schedulePhrase(item?.schedule);
  const when = `${phrase.charAt(0).toLowerCase()}${phrase.slice(1)}${notMoscow() ? ' (мск)' : ''}`;
  return `Что изменить в агенте «${item?.name || ''}»? Сейчас он работает так: ${when}.${brief ? ` ${brief}` : ''}`;
}

// Служебная строка: без id — новый агент, с id — правка этого агента
export const agentMark = (id) => (id ? `[[агент: изменить ${id}]]` : '[[агент: новый]]');

// Убрать «[[агент: …]]» в начале текста (portal.js зовёт до и после «[[от: …]]», так что порядок строк неважен)
const AGENT_MARK_RE = /^\[\[агент: [^\]\n]{1,80}\]\]\n?/;
export const stripAgentMark = (text) => String(text || '').replace(AGENT_MARK_RE, '');
