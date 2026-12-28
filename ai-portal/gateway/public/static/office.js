// Упрощённый показ документов Word, Excel и PowerPoint прямо на странице: файл — это zip с XML, браузер разбирает его сам.
// Ничего никуда не отправляется. Всё содержимое попадает на страницу только как текст (textContent) и картинки,
// поэтому разметка и скрипты внутри документа не сработают. Оформление передаём приблизительно, точный вид — в самом файле.

const MAX_ENTRY = 80 * 1024 * 1024; // распакованная часть документа; больше — скорее всего, испорченный или вредный файл
const MAX_XML = 40 * 1024 * 1024;   // разбор XML больше этого подвешивает вкладку
const MAX_TOTAL = 250 * 1024 * 1024; // всё распакованное из одного документа
const MAX_ROWS = 1000, MAX_COLS = 60;
const tooBig = () => Object.assign(new Error('слишком большой документ'), { human: 'Документ слишком большой для просмотра на странице. Его можно скачать.' });

// ─── Zip ────────────────────────────────────────────────────────────────────
function openZip(buffer) {
  const view = new DataView(buffer), bytes = new Uint8Array(buffer), names = new TextDecoder();
  let end = buffer.byteLength - 22;
  while (end >= 0 && end > buffer.byteLength - 66000 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0 || view.getUint32(end, true) !== 0x06054b50) throw new Error('не zip');
  const entries = new Map();
  let at = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n > 0; n--) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('испорченный zip');
    const nameLen = view.getUint16(at + 28, true);
    // Названия частей сравниваем без учёта регистра, как Excel: 1С пишет «xl/SharedStrings.xml»
    entries.set(names.decode(bytes.subarray(at + 46, at + 46 + nameLen)).toLowerCase(), {
      method: view.getUint16(at + 10, true), size: view.getUint32(at + 20, true), start: view.getUint32(at + 42, true)
    });
    at += 46 + nameLen + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  let total = 0; const counted = new Set(); // лист читаем заново при каждом переключении — считаем его один раз
  async function read(name, max = MAX_ENTRY) {
    const e = entries.get(name.toLowerCase()), first = !counted.has(name.toLowerCase());
    counted.add(name.toLowerCase());
    if (!e) return null;
    const from = e.start + 30 + view.getUint16(e.start + 26, true) + view.getUint16(e.start + 28, true);
    const packed = bytes.subarray(from, from + e.size);
    if (e.method === 0) return packed;
    if (e.method !== 8) throw new Error('неизвестное сжатие');
    const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const parts = []; let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (first) total += value.length;
      if (size > max || total > MAX_TOTAL) { reader.cancel(); throw tooBig(); }
      parts.push(value);
    }
    const out = new Uint8Array(size); let to = 0;
    for (const p of parts) { out.set(p, to); to += p.length; }
    return out;
  }
  async function xml(name) {
    const data = await read(name, MAX_XML);
    if (!data) return null;
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(data), 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('испорченный XML');
    return doc.documentElement;
  }
  return { has: (name) => entries.has(name.toLowerCase()), read, xml };
}

// ─── XML: имена без учёта пространств имён ──────────────────────────────────
const kids = (node, name) => (node ? [...node.children].filter(c => !name || c.localName === name) : []);
const kid = (node, ...path) => path.reduce((n, name) => (n ? kids(n, name)[0] : undefined), node);
const all = (node, name) => (node ? [...node.getElementsByTagNameNS('*', name)] : []);
const attr = (node, name) => (node ? [...node.attributes].find(a => a.localName === name)?.value : undefined);
const on = (node) => !!node && !['0', 'false', 'none', 'off'].includes(attr(node, 'val'));

// Связи части документа: id → путь внутри zip или внешний адрес
async function relations(zip, part) {
  const cut = part.lastIndexOf('/') + 1, dir = part.slice(0, cut);
  const out = new Map();
  for (const r of kids(await zip.xml(`${dir}_rels/${part.slice(cut)}.rels`))) {
    const target = attr(r, 'Target') || '';
    if (attr(r, 'TargetMode') === 'External') { out.set(attr(r, 'Id'), { url: target }); continue; }
    const path = [];
    for (const s of (target.startsWith('/') ? target : dir + target).split('/')) { if (s === '..') path.pop(); else if (s && s !== '.') path.push(s); }
    out.set(attr(r, 'Id'), { path: path.join('/'), type: (attr(r, 'Type') || '').split('/').pop() });
  }
  return out;
}

const node = (tag, className, ...children) => {
  const n = document.createElement(tag);
  if (className) n.className = className;
  n.append(...children.filter(c => c !== null && c !== undefined));
  return n;
};
const IMAGE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };
async function picture(ctx, id, widthEmu) {
  const path = ctx.rels.get(id)?.path, type = IMAGE[path?.split('.').pop().toLowerCase()];
  const data = type && await ctx.zip.read(path);
  if (!data) return node('span', 'doc-missing', 'Картинка в формате, который здесь не показать');
  const img = node('img');
  img.src = ctx.url(data, type);
  img.alt = '';
  if (widthEmu > 0) img.style.width = `${Math.round(widthEmu / 9525)}px`;
  return img;
}
const hex = (v) => (/^[0-9a-f]{6}$/i.test(v || '') ? `#${v}` : null);
// Цвета выделения маркером в Word — только из этого списка: чужое значение (например, url(…)) в стиль попасть не должно
const MARKS = { black: '#000', blue: '#00f', cyan: '#0ff', darkblue: '#000080', darkcyan: '#008080', darkgray: '#808080', darkgreen: '#008000', darkmagenta: '#800080',
  darkred: '#800000', darkyellow: '#808000', green: '#0f0', lightgray: '#c0c0c0', magenta: '#f0f', red: '#f00', white: '#fff', yellow: '#ff0' };
// Документ показываем на белом листе: слишком светлый текст без своей заливки на нём не виден
const readable = (c) => c && (parseInt(c.slice(1, 3), 16) * 0.3 + parseInt(c.slice(3, 5), 16) * 0.59 + parseInt(c.slice(5, 7), 16) * 0.11) < 225;
function link(url, children) {
  if (!/^(https?:|mailto:)/i.test(url || '')) return children;
  const a = node('a', '', ...children);
  a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
  return [a];
}

// ─── Word ───────────────────────────────────────────────────────────────────
export async function renderDocx(buffer, url) {
  const zip = openZip(buffer);
  const root = await zip.xml('word/document.xml');
  if (!root) throw new Error('нет текста документа');
  const ctx = { zip, url, rels: await relations(zip, 'word/document.xml'), shaded: false };

  const styles = new Map();
  for (const s of kids(await zip.xml('word/styles.xml'), 'style')) {
    const name = (attr(kid(s, 'name'), 'val') || '').toLowerCase();
    const outline = attr(kid(s, 'pPr', 'outlineLvl'), 'val');
    styles.set(attr(s, 'styleId'), {
      heading: name === 'title' ? 1 : /^heading \d/.test(name) ? Math.min(6, Number(name.slice(8)) + 1) : outline !== undefined && Number(outline) < 9 ? Math.min(6, Number(outline) + 2) : 0,
      num: kid(s, 'pPr', 'numPr'), jc: attr(kid(s, 'pPr', 'jc'), 'val'), based: attr(kid(s, 'basedOn'), 'val')
    });
  }
  const styled = (id, key) => { for (let i = 0; id && i < 10; i++) { const s = styles.get(id); if (s?.[key]) return s[key]; id = s?.based; } };

  const abstract = new Map(), numbering = new Map(), counters = new Map();
  const numXml = await zip.xml('word/numbering.xml');
  for (const a of kids(numXml, 'abstractNum')) {
    abstract.set(attr(a, 'abstractNumId'), kids(a, 'lvl').map(l => ({
      format: attr(kid(l, 'numFmt'), 'val'), text: attr(kid(l, 'lvlText'), 'val') || '', start: Number(attr(kid(l, 'start'), 'val') || 1)
    })));
  }
  for (const n of kids(numXml, 'num')) numbering.set(attr(n, 'numId'), abstract.get(attr(kid(n, 'abstractNumId'), 'val')));
  const letters = (n, first) => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(first + ((n - 1) % 26)) + s; return s; };
  const russian = (n) => { if (n < 1) return String(n); const abc = 'абвгдежзиклмнопрстуфхцчшщэюя'; return abc[(n - 1) % abc.length].repeat(Math.ceil(n / abc.length)); };
  const roman = (n) => [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]
    .reduce((s, [v, r]) => { while (n >= v) { s += r; n -= v; } return s; }, '');
  const count = (format, n) => ({ lowerLetter: () => letters(n, 97), upperLetter: () => letters(n, 65), lowerRoman: () => roman(n), upperRoman: () => roman(n).toUpperCase(),
    russianLower: () => russian(n), russianUpper: () => russian(n).toUpperCase() }[format]?.() ?? String(n));
  function marker(id, level) {
    const levels = numbering.get(id), l = levels?.[level];
    if (!l || l.format === 'none') return null;
    if (l.format === 'bullet') return '•';
    const c = counters.get(id) || []; counters.set(id, c);
    c[level] = (c[level] ?? l.start - 1) + 1;
    c.length = level + 1;
    return l.text.replace(/%(\d)/g, (m, d) => count(levels[d - 1]?.format, c[d - 1] ?? levels[d - 1]?.start ?? 1));
  }

  async function run(r) {
    const pr = kid(r, 'rPr'), out = [];
    for (const c of kids(r)) {
      if (c.localName === 't') out.push(c.textContent);
      else if (c.localName === 'tab') out.push('\t');
      else if (c.localName === 'noBreakHyphen') out.push('‑');
      else if (c.localName === 'br' || c.localName === 'cr') out.push(node(attr(c, 'type') === 'page' ? 'hr' : 'br'));
      else if (['drawing', 'pict', 'AlternateContent'].includes(c.localName)) out.push(...await drawing(c));
    }
    if (!out.length) return [];
    const span = node('span', '', ...out), css = span.style;
    if (on(kid(pr, 'b'))) css.fontWeight = '700';
    if (on(kid(pr, 'i'))) css.fontStyle = 'italic';
    const lines = [on(kid(pr, 'u')) && 'underline', (on(kid(pr, 'strike')) || on(kid(pr, 'dstrike'))) && 'line-through'].filter(Boolean);
    if (lines.length) css.textDecoration = lines.join(' ');
    const fill = hex(attr(kid(pr, 'shd'), 'fill')), color = hex(attr(kid(pr, 'color'), 'val')), mark = MARKS[String(attr(kid(pr, 'highlight'), 'val')).toLowerCase()];
    if (fill || mark) css.backgroundColor = mark || fill;
    if (color && (fill || mark || ctx.shaded || readable(color))) css.color = color;
    const size = Number(attr(kid(pr, 'sz'), 'val')) / 2;
    if (size >= 6 && size <= 72) css.fontSize = `${size}pt`;
    const vert = attr(kid(pr, 'vertAlign'), 'val');
    if (vert === 'superscript') css.verticalAlign = 'super';
    if (vert === 'subscript') css.verticalAlign = 'sub';
    return [span];
  }
  async function drawing(d) {
    const from = d.localName === 'AlternateContent' ? kid(d, 'Choice') || kid(d, 'Fallback') : d;
    const out = [], text = all(from, 'txbxContent')[0];
    for (const b of all(from, 'blip')) if (!text?.contains(b)) out.push(await picture(ctx, attr(b, 'embed'), Number(attr(all(from, 'extent')[0], 'cx'))));
    for (const b of all(from, 'imagedata')) if (!text?.contains(b)) out.push(await picture(ctx, attr(b, 'id')));
    if (text) out.push(node('span', 'doc-textbox', ...await blocks(text)));
    return out;
  }
  async function inline(p) {
    const out = [];
    for (const c of kids(p)) {
      if (c.localName === 'r') out.push(...await run(c));
      else if (c.localName === 'hyperlink') out.push(...link(ctx.rels.get(attr(c, 'id'))?.url, await inline(c)));
      else if (['ins', 'moveTo', 'smartTag', 'customXml', 'dir', 'bdo', 'sdtContent', 'fldSimple'].includes(c.localName)) out.push(...await inline(c));
      else if (c.localName === 'sdt') out.push(...await inline(kid(c, 'sdtContent')));
      else if (c.localName === 'oMath' || c.localName === 'oMathPara') out.push(all(c, 't').map(t => t.textContent).join(''));
    }
    return out;
  }
  async function paragraph(p) {
    const pr = kid(p, 'pPr'), style = attr(kid(pr, 'pStyle'), 'val');
    const heading = styled(style, 'heading') || 0, num = kid(pr, 'numPr') || styled(style, 'num');
    const box = node(heading ? `h${heading}` : 'p');
    const jc = attr(kid(pr, 'jc'), 'val') || styled(style, 'jc');
    if (['center', 'right', 'end', 'both'].includes(jc)) box.style.textAlign = { center: 'center', both: 'justify' }[jc] || 'right';
    const numId = attr(kid(num, 'numId'), 'val');
    if (numId && numId !== '0') {
      const level = Number(attr(kid(num, 'ilvl'), 'val') || 0), mark = marker(numId, level);
      if (mark !== null) {
        box.classList.add('doc-item');
        box.style.marginLeft = `${Math.min(level, 8) * 1.5}em`;
        box.append(node('span', 'doc-marker', mark));
        box.append(node('span', '', ...await inline(p)));
        return box;
      }
    }
    box.append(...await inline(p));
    if (!box.childNodes.length) box.append(node('br'));
    return box;
  }
  async function table(t) {
    const body = node('tbody'), above = new Map(); // столбец → ячейка, которая тянется вниз
    for (const tr of kids(t, 'tr')) {
      const row = node('tr'); let col = 0;
      for (const tc of kids(tr).flatMap(c => (c.localName === 'sdt' ? kids(kid(c, 'sdtContent'), 'tc') : c.localName === 'tc' ? [c] : []))) {
        const pr = kid(tc, 'tcPr'), span = Number(attr(kid(pr, 'gridSpan'), 'val')) || 1, merge = kid(pr, 'vMerge');
        if (merge && attr(merge, 'val') !== 'restart' && above.has(col)) { above.get(col).rowSpan++; col += span; continue; }
        const fill = hex(attr(kid(pr, 'shd'), 'fill')), was = ctx.shaded;
        ctx.shaded = was || !!fill;
        const td = node('td', '', ...await blocks(tc));
        ctx.shaded = was;
        if (span > 1) td.colSpan = Math.min(span, 100);
        if (fill) td.style.background = fill;
        if (merge) above.set(col, td); else above.delete(col);
        row.append(td); col += span;
      }
      body.append(row);
    }
    return node('div', 'doc-scroll', node('table', '', body));
  }
  async function blocks(parent) {
    const out = [];
    for (const c of kids(parent)) {
      if (c.localName === 'p') out.push(await paragraph(c));
      else if (c.localName === 'tbl') out.push(await table(c));
      else if (c.localName === 'sdt') out.push(...await blocks(kid(c, 'sdtContent')));
    }
    return out;
  }
  return node('article', 'doc-page', ...await blocks(kid(root, 'body')));
}

// ─── Excel ──────────────────────────────────────────────────────────────────
const colIndex = (ref) => [...(/^[A-Z]+/.exec(ref || '')?.[0] || 'A')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
const cellAt = (ref) => ({ col: colIndex(ref), row: Number(/\d+$/.exec(ref)?.[0] || 1) - 1 });
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

function formatNumber(value, id, code, base1904) {
  // Первая часть формата, в которой есть что показать: «[=0]"-";0%» — это проценты, прочерк в нём только для нуля
  const sections = (code || '').replace(/"[^"]*"|\\./g, '').split(';');
  const bare = sections.find(s => /[0#?ydmhs]/i.test(s.replace(/\[(?!(h+|m+|s+)\])[^\]]*\]/gi, ''))) ?? sections[0];
  // Длительность («[h]:mm» — часы не сбрасываются после суток): это не время дня, через дату её считать нельзя
  const span = /\[(h+|m+|s+)\]/i.exec(id === 46 ? '[h]:mm:ss' : bare)?.[1][0].toLowerCase();
  if (span) {
    const s = Math.round(Math.abs(value) * 86400), two = (n) => String(n).padStart(2, '0'), sec = id === 46 || /s/i.test(bare);
    const text = span === 's' ? String(s) : span === 'm' ? `${Math.floor(s / 60)}${sec ? `:${two(s % 60)}` : ''}`
      : `${Math.floor(s / 3600)}${id === 46 || /m/i.test(bare) ? `:${two(Math.floor(s / 60) % 60)}` : ''}${sec ? `:${two(s % 60)}` : ''}`;
    return (value < 0 ? '-' : '') + text;
  }
  const plain = bare.replace(/\[[^\]]*\]/g, '');
  const date = (id >= 14 && id <= 17) || id === 22 || /[yd]/i.test(plain) || (/m/i.test(plain) && !/[hs0#]/i.test(plain));
  const time = (id >= 18 && id <= 22) || (id >= 45 && id <= 47) || /[hs]/i.test(plain);
  if (date || time) {
    // Дни от 30.12.1899 (или от 1904 года); время считаем в UTC, чтобы часовой пояс человека его не сдвигал
    const d = new Date(Math.round((value + (base1904 ? 1462 : 0) - 25569) * 86400) * 1000);
    if (Number.isNaN(d.getTime())) return String(value);
    const opt = { timeZone: 'UTC', ...(date ? { day: '2-digit', month: '2-digit', year: 'numeric' } : {}), ...(time ? {
      ...((id >= 18 && id <= 22) || /h/i.test(plain) ? { hour: '2-digit' } : {}), minute: '2-digit',
      ...([19, 21, 45, 47].includes(id) || /s/i.test(plain) ? { second: '2-digit' } : {}) } : {}) };
    return d.toLocaleString('ru-RU', opt);
  }
  const digits = id === 1 || id === 3 || id === 9 ? 0 : id === 2 || id === 4 || id === 10 ? 2 : /[0#]/.test(plain) ? (/\.([0#]+)/.exec(plain)?.[1].length ?? 0) : null;
  const percent = id === 9 || id === 10 || plain.includes('%');
  const grouped = id === 3 || id === 4 || /#,#/.test(plain) || (id >= 37 && id <= 44);
  const fixed = digits === null ? {} : { minimumFractionDigits: Math.min(digits, 10), maximumFractionDigits: Math.min(digits, 10) };
  const zeros = (/^[^.eE/]*/.exec(plain)[0].match(/0/g) || []).length; // «000000» — ведущие нули видны
  const text = (percent ? value * 100 : value).toLocaleString('ru-RU', { useGrouping: grouped, minimumIntegerDigits: Math.min(Math.max(zeros, 1), 21), maximumFractionDigits: 10, ...fixed });
  return percent ? `${text}%` : text;
}

// sheets → [{ name, draw() }]: лист разбираем, только когда его открыли
export async function openXlsx(buffer) {
  const zip = openZip(buffer);
  const book = await zip.xml('xl/workbook.xml');
  if (!book) throw new Error('нет книги');
  const rels = await relations(zip, 'xl/workbook.xml');
  const plainText = (si) => all(si, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join('');
  const strings = kids(await zip.xml('xl/sharedStrings.xml'), 'si').map(plainText);
  const styleXml = await zip.xml('xl/styles.xml');
  const codes = new Map(kids(kid(styleXml, 'numFmts')).map(f => [Number(attr(f, 'numFmtId')), attr(f, 'formatCode')]));
  const bold = kids(kid(styleXml, 'fonts')).map(f => on(kid(f, 'b')));
  const formats = kids(kid(styleXml, 'cellXfs')).map(x => ({ id: Number(attr(x, 'numFmtId') || 0), bold: bold[Number(attr(x, 'fontId') || 0)] }));
  const base1904 = ['1', 'true'].includes(attr(kid(book, 'workbookPr'), 'date1904'));

  async function draw(path) {
    const sheet = await zip.xml(path);
    const rows = kids(kid(sheet, 'sheetData'), 'row');
    const grid = new Map(); let width = 0, height = 0, cut = false, formulas = false;
    rows.forEach((row, i) => {
      const r = Number(attr(row, 'r') || i + 1) - 1;
      if (r >= MAX_ROWS) { cut = true; return; }
      const line = new Map(); let next = 0;
      for (const c of kids(row, 'c')) {
        const ref = attr(c, 'r'), col = ref ? colIndex(ref) : next; next = col + 1;
        if (col >= MAX_COLS) { cut = true; break; }
        const type = attr(c, 't'), raw = kid(c, 'v')?.textContent, f = formats[Number(attr(c, 's') || 0)];
        let text = type === 'inlineStr' ? plainText(kid(c, 'is')) : raw ?? '', number = false;
        if (type === 's') text = strings[Number(raw)] ?? '';
        else if (type === 'b') text = raw === '1' ? 'ИСТИНА' : 'ЛОЖЬ';
        else if ((!type || type === 'n') && raw) { number = true; text = formatNumber(Number(raw), f?.id || 0, codes.get(f?.id), base1904); }
        // Формула, которую ещё никто не посчитал (файл собран программой, в Excel не открывали): показываем её саму
        const formula = kid(c, 'f');
        if (formula && !raw && type !== 'str') { text = formula.textContent ? `=${formula.textContent}` : '=…'; formulas = true; }
        if (text === '') continue;
        line.set(col, { text, number, bold: f?.bold }); width = Math.max(width, col + 1); height = Math.max(height, r + 1);
      }
      if (line.size) grid.set(r, line);
    });
    if (!height) return node('p', 'doc-empty', 'На этом листе пусто.');
    const spans = new Map(), hidden = new Set();
    let room = MAX_ROWS * MAX_COLS * 2; // пересекающиеся объединения в испорченном файле не должны подвесить вкладку
    for (const m of kids(kid(sheet, 'mergeCells'))) {
      const [a, b] = (attr(m, 'ref') || '').split(':').map(cellAt);
      if (!b || a.row >= height || a.col >= width || spans.has(`${a.row}:${a.col}`) || hidden.has(`${a.row}:${a.col}`)) continue;
      const right = Math.min(b.col, width - 1), bottom = Math.min(b.row, height - 1);
      room -= (right - a.col + 1) * (bottom - a.row + 1);
      if (room < 0) break;
      spans.set(`${a.row}:${a.col}`, { cols: right - a.col + 1, rows: bottom - a.row + 1 });
      for (let r = a.row; r <= bottom; r++) for (let c = a.col; c <= right; c++) if (r !== a.row || c !== a.col) hidden.add(`${r}:${c}`);
    }
    const head = node('tr', '', node('th')); for (let c = 0; c < width; c++) head.append(node('th', '', colName(c)));
    const body = node('tbody');
    for (let r = 0; r < height; r++) {
      const tr = node('tr', '', node('th', '', String(r + 1)));
      for (let c = 0; c < width; c++) {
        const key = `${r}:${c}`;
        if (hidden.has(key)) continue;
        const cell = grid.get(r)?.get(c), span = spans.get(key), td = node('td', cell?.number ? 'num' : '', cell?.text ?? '');
        if (cell?.bold) td.style.fontWeight = '700';
        if (span?.cols > 1) td.colSpan = span.cols;
        if (span?.rows > 1) td.rowSpan = span.rows;
        tr.append(td);
      }
      body.append(tr);
    }
    const table = node('table', 'sheet', node('thead', '', head), body);
const notes = [formulas && 'Часть значений ещё не посчитана — вместо них показаны формулы. Excel посчитает их, когда вы откроете файл.',
      cut && `Показано начало листа: до ${MAX_ROWS} строк и ${MAX_COLS} столбцов. Целиком — в самом файле.`].filter(Boolean);
    return notes.length ? node('div', '', ...notes.map(t => node('p', 'doc-empty', t)), table) : table;
  }
  return kids(kid(book, 'sheets')).filter(s => !['hidden', 'veryHidden'].includes(attr(s, 'state')))
    .map(s => ({ name: attr(s, 'name'), path: rels.get(attr(s, 'id'))?.path })).filter(s => s.path && zip.has(s.path) && !/chartsheets/.test(s.path))
    .map(s => ({ name: s.name, draw: () => draw(s.path) }));
}

// ─── PowerPoint ─────────────────────────────────────────────────────────────
// Слайды — карточками: заголовок, текст, таблицы и картинки по порядку, без расположения на слайде
export async function renderPptx(buffer, url) {
  const zip = openZip(buffer);
  const deck = await zip.xml('ppt/presentation.xml');
  if (!deck) throw new Error('нет слайдов');
  const rels = await relations(zip, 'ppt/presentation.xml');
  const out = [];
  for (const id of kids(kid(deck, 'sldIdLst'))) {
    // У sldId два «id»: собственный номер и ссылка r:id — нужна вторая
    const path = rels.get([...id.attributes].filter(a => a.localName === 'id').map(a => a.value).find(v => rels.has(v)))?.path;
    const slide = path && await zip.xml(path);
    if (!slide) continue;
    const ctx = { zip, url, rels: await relations(zip, path) };
    const card = node('section', 'slide', node('div', 'slide-number', `Слайд ${out.length + 1}`));
    const text = (body, title) => kids(body, 'p').map(p => {
      const parts = kids(p).flatMap(r => {
        if (r.localName === 'br') return [node('br')];
        const t = kid(r, 't')?.textContent;
        if (!t) return [];
        const span = node('span', '', t), pr = kid(r, 'rPr');
        if (attr(pr, 'b') === '1') span.style.fontWeight = '700';
        if (attr(pr, 'i') === '1') span.style.fontStyle = 'italic';
        return link(ctx.rels.get(attr(kid(pr, 'hlinkClick'), 'id'))?.url, [span]);
      });
      if (!parts.length) return null;
      const box = node(title ? 'h2' : 'p', '', ...parts);
      box.style.marginLeft = `${Math.min(8, Number(attr(kid(p, 'pPr'), 'lvl') || 0)) * 1.5}em`;
      return box;
    });
    const walk = async (tree) => {
      for (const s of kids(tree)) {
        if (s.localName === 'sp') card.append(...text(kid(s, 'txBody'), /title/i.test(attr(kid(s, 'nvSpPr', 'nvPr', 'ph'), 'type') || '') && !/sub/i.test(attr(kid(s, 'nvSpPr', 'nvPr', 'ph'), 'type'))).filter(Boolean));
        else if (s.localName === 'pic') card.append(await picture(ctx, attr(all(s, 'blip')[0], 'embed'), Number(attr(kid(s, 'spPr', 'xfrm', 'ext'), 'cx'))));
        else if (s.localName === 'grpSp') await walk(s);
        else if (s.localName === 'graphicFrame') for (const t of all(s, 'tbl')) {
          card.append(node('div', 'doc-scroll', node('table', '', node('tbody', '', ...kids(t, 'tr').map(tr => node('tr', '', ...kids(tr, 'tc').filter(c => attr(c, 'hMerge') !== '1' && attr(c, 'vMerge') !== '1').map(c => {
            const td = node('td', '', ...text(kid(c, 'txBody')).filter(Boolean));
            if (attr(c, 'gridSpan')) td.colSpan = Number(attr(c, 'gridSpan')) || 1;
            if (attr(c, 'rowSpan')) td.rowSpan = Number(attr(c, 'rowSpan')) || 1;
            return td;
          })))))));
        }
      }
    };
    await walk(kid(slide, 'cSld', 'spTree'));
    if (card.childNodes.length === 1) card.append(node('p', 'doc-empty', 'На этом слайде нет текста и картинок.'));
    out.push(card);
  }
  return node('div', 'slides', ...out);
}
