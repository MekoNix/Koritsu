/**
 * markdown — разбор блока Markdown для показа в студии. Без зависимостей.
 *
 * Не CommonMark: ровно то, что пишут в отчётах и что собирает
 * `hokoku.markdown` — заголовки, абзацы, списки, таблицы, код, формулы,
 * жирный, курсив, зачёркнутый, код в строке, ссылки и `$формула$`. Разбор даёт
 * дерево, а не HTML: показ строится элементами React, и текст отчёта не
 * попадает в страницу разметкой.
 */

export type Inline =
  | { t: 'text'; text: string }
  | { t: 'code'; text: string }
  | { t: 'math'; text: string }
  | { t: 'b' | 'i' | 's'; children: Inline[] }
  | { t: 'link'; href: string; children: Inline[] }

// Порядок важен: код и формула раньше выделений — внутри них `*` не разметка.
const INLINE =
  /`([^`]+)`|\$([^$\n]+)\$|\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|\*([^*\s][^*]*?)\*|_([^_\s][^_]*?)_|\[([^\]]+)\]\(([^)\s]+)\)/g

export function parseInline(text: string): Inline[] {
  const out: Inline[] = []
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0
    if (at > last) out.push({ t: 'text', text: text.slice(last, at) })
    if (m[1] !== undefined) out.push({ t: 'code', text: m[1] })
    else if (m[2] !== undefined) out.push({ t: 'math', text: m[2] })
    else if (m[3] !== undefined || m[4] !== undefined)
      out.push({ t: 'b', children: parseInline((m[3] ?? m[4]) as string) })
    else if (m[5] !== undefined) out.push({ t: 's', children: parseInline(m[5]) })
    else if (m[6] !== undefined || m[7] !== undefined)
      out.push({ t: 'i', children: parseInline((m[6] ?? m[7]) as string) })
    else if (m[8] !== undefined && m[9] !== undefined)
      out.push({ t: 'link', href: m[9], children: parseInline(m[8]) })
    last = at + m[0].length
  }
  if (last < text.length) out.push({ t: 'text', text: text.slice(last) })
  return out
}

/** Ссылка, которую можно показать ссылкой: только http(s) и mailto. */
export function safeHref(href: string): string | null {
  return /^(https?:|mailto:)/i.test(href.trim()) ? href.trim() : null
}

export type Heading = { level: number; text: string }

export function parseHeading(text: string): Heading {
  const m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(text.split('\n')[0] ?? '')
  return m ? { level: (m[1] as string).length, text: m[2] as string } : { level: 2, text }
}

export type ListItem = { depth: number; ordered: boolean; n: number; text: string }

const ITEM = /^(\s*)([-*+]|(\d+)[.)])\s+(.*)$/

/** Пункты списка. Строка без маркера продолжает предыдущий пункт. */
export function parseList(text: string): ListItem[] {
  const items: ListItem[] = []
  for (const line of text.split('\n')) {
    const m = ITEM.exec(line)
    if (m) {
      items.push({
        depth: Math.floor((m[1] as string).replace(/\t/g, '    ').length / 2),
        ordered: m[3] !== undefined,
        n: m[3] !== undefined ? Number(m[3]) : 0,
        text: m[4] as string,
      })
    } else if (items.length > 0 && line.trim()) {
      const prev = items[items.length - 1] as ListItem
      prev.text += ' ' + line.trim()
    }
  }
  return items
}

export type Table = { header: string[]; rows: string[][]; align: ('left' | 'center' | 'right')[] }

function cells(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
}

const RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

/** Таблица Markdown: шапка, выравнивание и строки. Без строки-разделителя
 * шапкой считается первая строка — так её собирает и `hokoku`. */
export function parseTable(text: string): Table {
  const lines = text.split('\n').filter((l) => l.trim())
  const header = cells(lines[0] ?? '')
  let rest = lines.slice(1)
  let align: Table['align'] = header.map(() => 'left')
  if (rest[0] !== undefined && RULE.test(rest[0])) {
    align = cells(rest[0]).map((c) =>
      c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left',
    )
    rest = rest.slice(1)
  }
  return { header, rows: rest.map(cells), align }
}

/** Огороженный код: язык и тело без ограды. */
export function parseCode(text: string): { lang: string; body: string } {
  const lines = text.split('\n')
  const first = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/.exec(lines[0] ?? '')
  if (!first) return { lang: '', body: text }
  const body = lines.slice(1)
  const fence = first[1] as string
  if (body.length && (body[body.length - 1] as string).trim().startsWith(fence)) body.pop()
  return { lang: first[2] ?? '', body: body.join('\n') }
}

/** Формула `$$ … $$`: LaTeX без долларов. */
export function parseFormula(text: string): string {
  return text
    .replace(/^\s*\$\$/, '')
    .replace(/\$\$\s*$/, '')
    .trim()
}

/** Цитата: текст без `>`. */
export function stripQuote(text: string): string {
  return text
    .split('\n')
    .map((l) => l.replace(/^\s*>\s?/, ''))
    .join('\n')
}

export type MdBlockKind = 'heading' | 'paragraph' | 'list' | 'table' | 'code' | 'formula' | 'quote'
export type MdBlock = { kind: MdBlockKind; text: string }

const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})/

function kindOf(text: string): MdBlockKind {
  const first = text.split('\n')[0] ?? ''
  if (FENCE_OPEN.test(first)) return 'code'
  if (/^\s{0,3}#{1,6}\s/.test(first)) return 'heading'
  if (/^\s*\$\$/.test(first)) return 'formula'
  if (/^\s*>/.test(first)) return 'quote'
  if (ITEM.test(first)) return 'list'
  const lines = text.split('\n')
  if (lines.length >= 2 && first.includes('|') && RULE.test(lines[1] ?? '')) return 'table'
  return 'paragraph'
}

/**
 * Текст Markdown → блоки для показа (ответ агента в чате). Блоки разделяет
 * пустая строка; огороженный код и формула `$$ … $$` идут одним блоком, даже
 * если внутри есть пустые строки. Заголовок всегда отдельный блок — модели
 * часто пишут абзац сразу под ним.
 */
export function splitMarkdown(text: string): MdBlock[] {
  const out: MdBlock[] = []
  let buf: string[] = []
  const flush = () => {
    const body = buf.join('\n').replace(/^\n+|\s+$/g, '')
    buf = []
    if (body.trim()) out.push({ kind: kindOf(body), text: body })
  }
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string
    const fence = FENCE_OPEN.exec(line)
    if (fence) {
      flush()
      const mark = (fence[1] as string)[0] as string
      const size = (fence[1] as string).length
      const close = new RegExp(`^\\s{0,3}\\${mark}{${size},}\\s*$`)
      buf.push(line)
      while (++i < lines.length) {
        buf.push(lines[i] as string)
        if (close.test(lines[i] as string)) break
      }
      flush()
      continue
    }
    if (/^\s*\$\$/.test(line) && !buf.length) {
      buf.push(line)
      const oneLine = /^\s*\$\$.+\$\$\s*$/.test(line)
      while (!oneLine && ++i < lines.length) {
        buf.push(lines[i] as string)
        if (/\$\$\s*$/.test(lines[i] as string)) break
      }
      flush()
      continue
    }
    if (!line.trim()) {
      flush()
      continue
    }
    if (/^\s{0,3}#{1,6}\s/.test(line)) {
      flush()
      buf.push(line)
      flush()
      continue
    }
    buf.push(line)
  }
  flush()
  return out
}
