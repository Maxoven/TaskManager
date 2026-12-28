// Просмотр файла прямо на портале: картинки, веб-страницы, PDF, документы, таблицы, текст, видео и звук.
// Файл приходит теми же запросами, что и «Скачать», и показывается из памяти страницы.
// Веб-страница открывается в изолированной рамке (sandbox без allow-same-origin): её скрипты работают, но до портала,
// входа человека и его разговоров не дотягиваются.
import { renderMarkdown } from './md.js';
import { renderDocx, openXlsx, renderPptx } from './office.js';

const MAX_BYTES = 100 * 1024 * 1024;
const MAX_TEXT = 500000; // знаков: больше браузер показывает рывками
const KINDS = {
  image: { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon' },
  video: { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4' },
  audio: { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4' },
  html: { html: 1, htm: 1 }, pdf: { pdf: 1 }, docx: { docx: 1 }, xlsx: { xlsx: 1, xlsm: 1 }, pptx: { pptx: 1 }, csv: { csv: 1, tsv: 1 }, md: { md: 1, markdown: 1 },
  text: Object.fromEntries('txt log json jsonl xml yml yaml ini conf js mjs ts jsx tsx css scss py sh sql php java c cpp h go rs rb srt vtt tex'.split(' ').map(e => [e, 1]))
};
const extOf = (name) => (/\.([^./]+)$/.exec(name)?.[1] || '').toLowerCase();
const kindOf = (name) => Object.keys(KINDS).find(k => Object.hasOwn(KINDS[k], extOf(name)));

const make = (tag, props = {}, ...children) => { const n = Object.assign(document.createElement(tag), props); n.append(...children); return n; };
const note = (text) => make('p', { className: 'viewer-note', textContent: text });

// Текст в UTF-8, а если это не он — в кириллице Windows: так сохраняет CSV русский Excel. «Текст Юникод» из Excel и
// Блокнот пишут UTF-16 — его видно по первым двум байтам
function decode(buffer) {
  const [a, b] = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(buffer);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { return new TextDecoder('windows-1251').decode(buffer); }
}

// Чем разделены столбцы: знак, которого поровну в наибольшем числе первых строк (вне кавычек); при равенстве — «;», как
// в русском Excel. «Цена, руб.;Сумма, руб.» — это «;», а строка-заголовок или короткий итог общего счёта не сбивают.
function separatorOf(text) {
  const seps = [';', '\t', ','], lines = [[0, 0, 0]]; let quoted = false, start = true, i = 0;
  for (; i < text.length && i < 20000; i++) {
    const c = text[i];
    if (quoted) { if (c === '"') { if (text[i + 1] === '"') i++; else quoted = false; } continue; }
    if (c === '"' && start) { quoted = true; continue; } // кавычка внутри ячейки (15") — просто знак, как и в parseCsv
    start = c === '\n' || seps.includes(c);
    if (c === '\n') { if (lines.length === 10) break; lines.push([0, 0, 0]); }
    else if (start) lines.at(-1)[seps.indexOf(c)]++;
  }
  if (i >= 20000 && lines.length > 1) lines.pop(); // последняя строка могла оборваться
  const score = seps.map((_, k) => { const same = new Map(); for (const l of lines) if (l[k]) same.set(l[k], (same.get(l[k]) || 0) + 1); return Math.max(0, ...same.values()); });
  return seps[score.indexOf(Math.max(...score))];
}

const CSV_ROWS = 1000, CSV_COLS = 60;
function parseCsv(text, tab) {
  const sep = tab ? '\t' : separatorOf(text);
  const rows = [[]]; let cell = '', quoted = false, i = 0;
  for (; i < text.length && rows.length <= CSV_ROWS; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { rows.at(-1).push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1).push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); }
    else cell += c;
  }
  if (cell || rows.at(-1).length) rows.at(-1).push(cell);
  const full = rows.filter(r => r.length);
  return { rows: full, cut: text.slice(i).trim() !== '' || full.some(r => r.length > CSV_COLS) };
}

// Страница может ссылаться на соседние файлы (картинки, стили, скрипты) — вкладываем их внутрь: из изолированной рамки она их
// не достанет. Всё вложенное скрипты страницы могут прочитать и отправить в интернет, а страница бывает и чужой, поэтому
// берём только то, что ей положено: файлы подходящего вида из её же папки. Документы и соседние папки ей не отдаём.
const FITS = {
  img: (e) => KINDS.image[e], source: (e) => KINDS.image[e] || KINDS.video[e] || KINDS.audio[e], video: (e) => KINDS.video[e], audio: (e) => KINDS.audio[e],
  script: (e) => ({ js: 'text/javascript', mjs: 'text/javascript' })[e], link: (e) => ({ css: 'text/css' })[e]
};
async function embedNeighbours(html, path, load) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (doc.querySelector('base[href]')) return html;
  const dir = path.split('/').slice(0, -1);
  const jobs = [];
  for (const n of doc.querySelectorAll('img[src], source[src], video[src], audio[src], script[src], link[rel~="stylesheet"][href]')) {
    const name = n.localName === 'link' ? 'href' : 'src', value = n.getAttribute(name).trim();
    if (!value || /^([a-z][a-z0-9+.-]*:|\/|#)/i.test(value)) continue;
    let parts;
    try { parts = decodeURIComponent(value.split(/[?#]/)[0]).split('/').filter(s => s && s !== '.'); } catch { continue; }
    if (n.localName === 'link' && (n.relList.contains('alternate') || n.hasAttribute('disabled'))) continue; // запасной стиль браузер сам не применяет
    const type = FITS[n.localName](extOf(parts.at(-1) || ''));
    if (!type || parts.some(s => s.startsWith('.') || s.includes('\\'))) continue; // «..» и скрытые папки
    jobs.push({ n, name, type, file: [...dir, ...parts].join('/') });
  }
  if (!jobs.length) return html;
  let room = MAX_BYTES;
  await Promise.all(jobs.slice(0, 80).map(async ({ n, name, type, file }) => {
    try {
      const data = await load(file);
      room -= data.byteLength;
      if (room < 0) return;
      if (n.localName === 'link') { n.replaceWith(Object.assign(doc.createElement('style'), { textContent: decode(data), media: n.media })); return; }
      n.setAttribute(name, await new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = bad; r.readAsDataURL(new Blob([data], { type })); }));
    } catch { /* соседнего файла нет — страница покажется без него */ }
  }));
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}

// ui: { box, title, download } — части окна; load(path, signal) → ArrayBuffer; href(path) → адрес для «Скачать»
export function createViewer({ box, title, download, load, href }) {
  let abort = null, urls = [];
  // SVG — адресом data:. Открытый отдельной вкладкой, blob: этой страницы выполнил бы скрипты из SVG от имени портала
  const url = (data, type) => {
    if (type === 'image/svg+xml') return `data:${type},${encodeURIComponent(decode(data))}`;
    const u = URL.createObjectURL(new Blob([data], { type })); urls.push(u); return u;
  };

  function clear() {
    abort?.abort(); abort = null;
    box.replaceChildren(); // сначала убираем показанное: видео и рамка перестают держать адреса
    urls.forEach(u => URL.revokeObjectURL(u)); urls = [];
  }

  function table(rows) {
    const body = make('tbody');
    for (const r of rows) body.append(make('tr', {}, ...r.slice(0, CSV_COLS).map(c => make('td', { textContent: c }))));
    return make('div', { className: 'viewer-sheet', tabIndex: 0 }, make('table', { className: 'sheet' }, body));
  }

  async function draw(kind, name, path, data, signal) {
    const ext = extOf(name);
    if (kind === 'image') {
      const img = make('img', { className: 'viewer-image', alt: name, src: url(data, KINDS.image[ext]) });
      await img.decode().catch(() => { throw new Error('картинка не читается'); });
      const zoom = make('button', { type: 'button', className: 'viewer-zoom', title: 'Настоящий размер' }, img);
      zoom.addEventListener('click', () => { zoom.title = zoom.classList.toggle('full') ? 'Поместить в окно' : 'Настоящий размер'; });
      return [zoom];
    }
    if (kind === 'video' || kind === 'audio') return [make(kind, { className: `viewer-${kind}`, controls: true, playsInline: true, src: url(data, KINDS[kind][ext]) })];
    if (kind === 'html') {
      const frame = make('iframe', { className: 'viewer-frame', title: name });
      frame.setAttribute('sandbox', 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals');
      frame.srcdoc = await embedNeighbours(decode(data), path, (p) => load(p, signal));
      return [frame];
    }
    if (kind === 'pdf') {
      const src = url(data, 'application/pdf');
      // На телефонах PDF внутри страницы не показывается или виден только первый лист — открываем отдельной вкладкой
      if (!navigator.pdfViewerEnabled || matchMedia('(pointer: coarse)').matches) {
        return [make('div', { className: 'viewer-message' }, make('p', { textContent: 'PDF откроется в отдельной вкладке.' }), make('a', { className: 'btn-primary', href: src, target: '_blank', textContent: 'Открыть PDF' }))];
      }
      return [make('iframe', { className: 'viewer-frame', title: name, src })];
    }
    const simple = () => note('Упрощённый вид: оформление может отличаться. Точный документ — по кнопке «Скачать».');
    if (kind === 'docx') return [simple(), await renderDocx(data, url)];
    if (kind === 'pptx') return [simple(), await renderPptx(data, url)];
    if (kind === 'xlsx') {
      const sheets = await openXlsx(data);
      if (!sheets.length) throw new Error('нет листов');
      const body = make('div', { className: 'viewer-sheet', tabIndex: 0 }), tabs = make('div', { className: 'viewer-tabs' });
      const show = async (i) => {
        [...tabs.children].forEach((t, k) => t.setAttribute('aria-pressed', String(k === i)));
        const drawn = await sheets[i].draw().catch(() => make('p', { className: 'doc-empty', textContent: 'Этот лист показать не получилось.' }));
        if (tabs.children[i]?.getAttribute('aria-pressed') !== 'false') { body.replaceChildren(drawn); body.scrollTo(0, 0); }
      };
      if (sheets.length > 1) sheets.forEach((s, i) => tabs.append(make('button', { type: 'button', className: 'btn-small', textContent: s.name, onclick: () => show(i) })));
      await show(0);
      return [simple(), ...(sheets.length > 1 ? [tabs] : []), body];
    }
    const text = decode(data);
    if (!text.trim()) return [make('div', { className: 'viewer-message' }, make('p', { textContent: 'Файл пустой.' }))];
    if (kind === 'csv') { const { rows, cut } = parseCsv(text, ext === 'tsv');
      return [...(cut ? [note(`Показано начало таблицы: до ${CSV_ROWS} строк и ${CSV_COLS} столбцов. Целиком — по кнопке «Скачать».`)] : []), table(rows)]; }
    const shown = text.slice(0, MAX_TEXT), more = text.length > MAX_TEXT ? [note('Показано начало файла. Целиком — по кнопке «Скачать».')] : [];
    if (kind === 'md') {
      const page = make('article', { className: 'viewer-text md', innerHTML: renderMarkdown(shown) }); // md.js экранирует всё содержимое
      page.querySelectorAll('img.md-image').forEach(i => i.replaceWith(make('span', { className: 'md-image-missing', textContent: `Картинка «${i.alt}»` })));
      return [...more, page];
    }
    return [...more, make('pre', { className: 'viewer-text', textContent: shown })];
  }

  async function open(path) {
    clear();
    const name = path.split('/').pop(), kind = kindOf(name);
    title.textContent = name; title.title = path;
    download.href = href(path); download.download = name;
    const message = (text) => box.replaceChildren(make('div', { className: 'viewer-message' }, make('p', { textContent: text })));
    if (!kind) return message('Такой файл здесь не показать. Его можно скачать и открыть на своём устройстве.');
    const mine = abort = new AbortController();
    box.replaceChildren(make('div', { className: 'viewer-message' }, make('span', { className: 'spinner' }), make('p', { textContent: 'Открываем файл…' })));
    try {
      const data = await load(path, mine.signal);
      if (mine.signal.aborted) return;
      const nodes = await draw(kind, name, path, data, mine.signal);
      if (mine.signal.aborted) return;
      const reading = document.activeElement === box;
      box.replaceChildren(...nodes);
      if (reading) box.querySelector('.viewer-sheet')?.focus({ preventScroll: true }); // в таблице прокручивается она сама, а не окно
    } catch (e) {
      if (mine.signal.aborted) return;
      console.warn('[просмотр]', name, e);
      message(e.human || 'Показать этот файл не получилось. Попробуйте его скачать.');
    }
  }
  return { open, clear };
}

// Файл целиком в память; слишком большой не тянем
export async function readFile(response, signal) {
  const tooBig = () => Object.assign(new Error('большой файл'), { human: 'Файл слишком большой для просмотра на странице. Его можно скачать.' });
  if (Number(response.headers.get('content-length')) > MAX_BYTES) { response.body?.cancel(); throw tooBig(); }
  const reader = response.body.getReader(), parts = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES || signal?.aborted) { reader.cancel(); throw tooBig(); }
    parts.push(value);
  }
  return new Blob(parts).arrayBuffer();
}
