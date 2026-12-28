// Маленький безопасный рендер Markdown для ответов помощника: сначала всё экранируется,
// затем размечаются абзацы, списки, таблицы, код и ссылки (только http/https).
// Картинки показываются только из файлов человека: ![подпись](Мои файлы/Картинки/x.jpg) → <img data-file="…">,
// саму картинку подгружает portal.js. Картинки с чужих сайтов не загружаются.
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const IMAGE_FILE = /\.(jpe?g|png|gif|webp)$/i;

// Готовые теги дальнейшие правила видеть не должны: иначе адрес внутри href разметится ещё раз, закроет кавычку, и остаток
// адреса станет атрибутом — например, onmouseover со скриптом. Поэтому картинки, код и ссылки сначала заменяются
// служебными знаками \u0000–\u0003 (в самом тексте их вырезаем, в адреса не пускаем), а теги подставляются в конце.
function inline(text) {
  const codes = [], images = [], links = [];
  const source = text.replace(/[\u0000-\u0003]/g, '').replace(/!\[([^\]\n]*)\]\(([^)\n]+)\)/g, (m, alt, src) => {
    const file = src.trim().replace(/^\.\//, '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(file) || file.startsWith('/') || file.split('/').includes('..') || !IMAGE_FILE.test(file)) return m;
    images.push({ alt, file });
    return `\u0001${images.length - 1}\u0001`;
  });
  // Ссылки ищем в исходном тексте, а экранируем при подстановке. Голый адрес кончается перед «[текст](адрес)», если тот приклеен к нему
  const open = (href) => `\u0002${links.push(href) - 1}\u0002`;
  const marked = source
    .replace(/`([^`\n]+)`/g, (m, c) => `\u0000${codes.push(c) - 1}\u0000`)
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)\u0000-\u0003]+)\)|(^|[\s(])(https?:\/\/(?:(?!\[[^\]\n]+\]\(https?:)[^\s<>")\u0000-\u0003])+(?<![.,;:!?']))/g,
      (m, label, href, before, bare) => (href ? `${open(href)}${label}\u0003` : `${before}${open(bare)}\u0002${links.length - 1}\u0002\u0003`));
  return esc(marked)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?![*\w])/g, '$1<em>$2</em>')
    .replace(/~~([^~\n]+)~~/g, '<s>$1</s>')
    // Два номера подряд — голый адрес: он же и подпись ссылки
    .replace(/\u0002(\d+)\u0002(?:\u0002\d+\u0002)?/g, (m, i) => `<a href="${esc(links[i])}" target="_blank" rel="noopener noreferrer">${/\u0002\u0002/.test(m) ? esc(links[i]) : ''}`)
    .replace(/\u0003/g, '</a>')
    .replace(/\u0000(\d+)\u0000/g, (m, i) => `<code>${esc(codes[i])}</code>`)
    .replace(/\u0001(\d+)\u0001/g, (m, i) => `<img class="md-image" data-file="${esc(images[i].file)}" alt="${esc(images[i].alt || 'Картинка')}">`);
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
const isTableRule = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

export function renderMarkdown(source) {
  const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    const fence = /^\s*```/.test(line);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) { out.push(`<h3>${inline(heading[2])}</h3>`); i++; continue; }

    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) { out.push('<hr>'); i++; continue; }

    if (line.includes('|') && i + 1 < lines.length && isTableRule(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push(`<table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${
        rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }

    const bullet = /^\s*[-*+]\s+/, numbered = /^\s*\d+[.)]\s+/;
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line);
      const marker = ordered ? numbered : bullet;
      const items = [];
      while (i < lines.length && (marker.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        if (marker.test(lines[i])) items.push(lines[i].replace(marker, ''));
        else items[items.length - 1] += '\n' + lines[i].trim();
        i++;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map(t => `<li>${inline(t).replace(/\n/g, '<br>')}</li>`).join('')}</${tag}>`);
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${inline(quote.join('\n')).replace(/\n/g, '<br>')}</blockquote>`);
      continue;
    }

    const para = [];
    while (i < lines.length && lines[i].trim() && !/^\s*```/.test(lines[i]) && !/^#{1,6}\s/.test(lines[i]) &&
           !bullet.test(lines[i]) && !numbered.test(lines[i]) && !/^\s*>\s?/.test(lines[i]) &&
           !(lines[i].includes('|') && i + 1 < lines.length && isTableRule(lines[i + 1]))) {
      para.push(lines[i++]);
    }
    out.push(`<p>${inline(para.join('\n')).replace(/\n/g, '<br>')}</p>`);
  }
  return out.join('');
}
