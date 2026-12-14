/**
 * pdfMatch — где в собранном PDF лежит каждый блок студии. Без зависимостей.
 *
 * PDF собирает `hokoku` через LibreOffice, и связи «блок → место на странице»
 * у него нет. Поэтому место ищется по тексту: строки страниц (`getTextContent`
 * pdf.js) склеиваются в один поток, где оставлены только буквы и цифры в
 * нижнем регистре, — так не мешают переносы строк, дефисы переноса, маркеры
 * списков, нумерация и разметка Markdown. Блок приводится к тому же виду, и
 * в потоке ищутся его начало и конец (по ~40 знаков); не нашлось начало —
 * конец или кусок из середины. Блоки одного тега ищутся по порядку: каждый —
 * после предыдущего найденного, так одинаковые короткие строки (заголовок в
 * оглавлении и в тексте) не путают места.
 *
 * Один не нашедшийся блок между двумя найденными занимает промежуток между
 * ними: так ложатся формулы, набранные в PDF математикой, а не исходником.
 *
 * Картинки текста не имеют: им достаются прямоугольники картинок страниц по
 * порядку — первая ещё не занятая картинка после предыдущего блока.
 *
 * Координаты — доли страницы (0…1), а не пиксели: показ масштабирует
 * страницу под ширину колонки, и прямоугольники едут вместе с ней.
 */
import type { Block, BlockTag } from './blocks'
import {
  parseCode,
  parseFormula,
  parseHeading,
  parseInline,
  parseList,
  parseTable,
  stripQuote,
  type Inline,
} from './markdown'

/** Прямоугольник на странице: доли её ширины и высоты, `y` — верх. */
export type PageRect = { page: number; x: number; y: number; w: number; h: number }

/** Строка текста страницы, как её отдал pdf.js. */
export type PdfTextItem = PageRect & { str: string }

export type PdfLayout = {
  /** Размеры страниц в пунктах — для пропорций показа. */
  pages: { width: number; height: number }[]
  items: PdfTextItem[]
  images: PageRect[]
}

/** Ключ блока по всему отчёту: тег и блок. */
export function blockKey(tagKey: string, blockId: string): string {
  return `${tagKey}\u0000${blockId}`
}

/** Текст к сравнению: только буквы и цифры, нижний регистр, `ё` = `е`. */
export function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]/gu, '')
}

function inlineText(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.t) {
        case 'text':
        case 'code':
          return n.text
        // Формула в PDF — набранная математика, а не исходник: не ищем.
        case 'math':
          return ' '
        default:
          return inlineText(n.children)
      }
    })
    .join('')
}

const plain = (s: string) => inlineText(parseInline(s))

/** Видимый текст блока — тот, что должен оказаться в PDF. */
export function blockPlainText(block: Block): string {
  switch (block.kind) {
    case 'heading':
      return plain(parseHeading(block.text).text)
    case 'list':
      return parseList(block.text)
        .map((i) => plain(i.text))
        .join('\n')
    case 'table': {
      const t = parseTable(block.text)
      return [t.header, ...t.rows].map((r) => r.map(plain).join(' ')).join('\n')
    }
    case 'code':
      return parseCode(block.text).body
    case 'formula':
      return parseFormula(block.text)
    case 'image':
      return block.image?.caption ?? ''
    case 'other':
      return block.text.trimStart().startsWith('>') ? plain(stripQuote(block.text)) : block.text
    default:
      return plain(block.text)
  }
}

/**
 * Куски блока, между которыми в PDF может оказаться лишнее: номера пунктов
 * списка (их ставит Word, в Markdown они другие или их нет) и строки таблицы.
 */
function segments(block: Block): string[] {
  if (block.kind === 'list') return blockPlainText(block).split('\n')
  if (block.kind === 'table') return blockPlainText(block).split('\n')
  return [blockPlainText(block)]
}

/** Место блока из нескольких кусков: первый найденный кусок и последний. */
export function locateSegments(
  stream: string,
  parts: string[],
  from: number,
): { start: number; end: number } | null {
  const segs = parts.map(normalize).filter((x) => x.length > 0)
  const whole = segs.join('')
  if (segs.length <= 1) return locate(stream, whole, from)
  const direct = stream.indexOf(whole.slice(0, Math.min(40, whole.length)), from)
  if (direct >= 0) return locate(stream, whole, from)
  for (let i = 0; i < segs.length; i++) {
    const a = locate(stream, segs[i] as string, from)
    if (!a) continue
    // Начало блока — найденный кусок минус то, что было до него.
    const before = segs.slice(0, i).join('').length
    const start = Math.max(from, a.start - before)
    const limit = start + whole.length * 1.5 + 200
    for (let j = segs.length - 1; j > i; j--) {
      const z = locate(stream, segs[j] as string, a.end)
      if (z && z.end <= limit) return { start, end: z.end }
    }
    return { start, end: Math.min(stream.length, Math.max(a.end, start + whole.length)) }
  }
  return null
}

type Stream = { text: string; owner: number[]; pageStart: number[] }

function buildStream(layout: PdfLayout): Stream {
  let text = ''
  const owner: number[] = []
  const pageStart: number[] = []
  layout.items.forEach((item, i) => {
    while (pageStart.length <= item.page) pageStart.push(text.length)
    const n = normalize(item.str)
    text += n
    for (let k = 0; k < n.length; k++) owner.push(i)
  })
  while (pageStart.length <= layout.pages.length) pageStart.push(text.length)
  return { text, owner, pageStart }
}

const ГОЛОВА = 40
const КУСОК = 24

/** Начало и конец блока в потоке, `[start, end)`; `null` — не нашёлся. */
export function locate(
  stream: string,
  norm: string,
  from: number,
): { start: number; end: number } | null {
  const L = norm.length
  if (L < 4) return null
  const n = Math.min(ГОЛОВА, L)
  const head = norm.slice(0, n)
  const h = stream.indexOf(head, from)
  if (h >= 0) {
    if (L <= n) return { start: h, end: h + L }
    const tail = norm.slice(L - n)
    const t = stream.indexOf(tail, h + 1)
    const ok = t >= 0 && t - h <= L * 1.5 + 200
    return { start: h, end: ok ? t + n : Math.min(stream.length, h + L) }
  }
  const tail = norm.slice(L - n)
  const t = stream.indexOf(tail, from)
  if (t >= 0 && L > n) return { start: Math.max(from, t + n - L), end: t + n }
  // Начало и конец не совпали (формула, нумерация внутри) — кусками из середины.
  for (let k = n; k + КУСОК <= L - n; k += КУСОК) {
    const m = stream.indexOf(norm.slice(k, k + КУСОК), from)
    if (m >= 0) {
      const start = Math.max(from, m - k)
      return { start, end: Math.min(stream.length, start + L) }
    }
  }
  return null
}

function union(rects: PageRect[]): PageRect[] {
  const byPage = new Map<number, PageRect>()
  for (const r of rects) {
    const was = byPage.get(r.page)
    if (!was) {
      byPage.set(r.page, { ...r })
      continue
    }
    const x0 = Math.min(was.x, r.x)
    const y0 = Math.min(was.y, r.y)
    const x1 = Math.max(was.x + was.w, r.x + r.w)
    const y1 = Math.max(was.y + was.h, r.y + r.h)
    byPage.set(r.page, { page: r.page, x: x0, y: y0, w: x1 - x0, h: y1 - y0 })
  }
  return [...byPage.values()].sort((a, b) => a.page - b.page)
}

/** Место картинки в потоке: первый знак текста ниже неё на той же странице. */
function imagePos(layout: PdfLayout, stream: Stream, img: PageRect): number {
  const bottom = img.y + img.h
  for (let i = stream.pageStart[img.page] ?? 0; i < (stream.pageStart[img.page + 1] ?? 0); i++) {
    const item = layout.items[stream.owner[i] as number] as PdfTextItem
    if (item.y >= bottom - 0.002) return i
  }
  return stream.pageStart[img.page + 1] ?? stream.text.length
}

export type BlockPlace = { rects: PageRect[] }

export type MatchResult = {
  /** Найденные блоки: ключ `blockKey` → прямоугольники по страницам. */
  found: Map<string, BlockPlace>
  /** Ключи блоков, которых в PDF не нашлось, в порядке документа. */
  missing: string[]
}

/** Разложить блоки всех тегов по местам в PDF. */
export function matchBlocks(tags: BlockTag[], layout: PdfLayout): MatchResult {
  const stream = buildStream(layout)
  const found = new Map<string, BlockPlace>()
  const missing: string[] = []
  const images = layout.images
    .map((r) => ({ r, pos: imagePos(layout, stream, r) }))
    .sort((a, b) => a.pos - b.pos)
  const used = new Set<number>()

  const rectsOf = (start: number, end: number) =>
    union(
      [...new Set(stream.owner.slice(start, end))].map((i) => {
        const { str: _str, ...rect } = layout.items[i] as PdfTextItem
        return rect
      }),
    )

  for (const tag of tags) {
    let cursor = 0
    // Место каждого текстового блока в потоке — для второго прохода ниже.
    const spans: ({ start: number; end: number } | null)[] = []
    for (const block of tag.blocks) {
      const key = blockKey(tag.key, block.id)
      spans.push(null)
      if (block.kind === 'image') {
        const k = images.findIndex((im, i) => !used.has(i) && im.pos >= cursor)
        if (k < 0) {
          missing.push(key)
          continue
        }
        used.add(k)
        const img = images[k] as { r: PageRect; pos: number }
        const rects = [img.r]
        cursor = img.pos
        // Подпись — сразу под картинкой: её строки входят в тот же блок.
        const cap = normalize(blockPlainText(block))
        const at = cap ? locate(stream.text, cap, cursor) : null
        if (at && at.start - cursor <= 80) {
          rects.push(...rectsOf(at.start, at.end))
          cursor = at.end
        }
        found.set(key, { rects: union(rects) })
        continue
      }
      const at = locateSegments(stream.text, segments(block), cursor)
      if (!at) {
        missing.push(key)
        continue
      }
      found.set(key, { rects: rectsOf(at.start, at.end) })
      spans[spans.length - 1] = at
      cursor = at.end
    }
    // Не нашёлся один блок, а соседи нашлись — значит, он между ними: так
    // находятся формулы (в PDF они набраны, а не исходником) и блоки, текст
    // которых шаблон переиначил.
    tag.blocks.forEach((block, i) => {
      const prev = spans[i - 1]
      const next = spans[i + 1]
      if (spans[i] || block.kind === 'image' || !prev || !next) return
      const gap = next.start - prev.end
      if (gap <= 0 || gap > 600) return
      const key = blockKey(tag.key, block.id)
      found.set(key, { rects: rectsOf(prev.end, next.start) })
      missing.splice(missing.indexOf(key), 1)
    })
  }
  return { found, missing }
}
