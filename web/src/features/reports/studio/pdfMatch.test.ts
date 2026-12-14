import type { Block, BlockTag } from './blocks'
import {
  blockKey,
  blockPlainText,
  locate,
  matchBlocks,
  normalize,
  type PdfLayout,
  type PdfTextItem,
} from './pdfMatch'

function lines(page: number, texts: string[], y0 = 0.1): PdfTextItem[] {
  return texts.map((str, i) => ({ str, page, x: 0.1, y: y0 + i * 0.03, w: 0.6, h: 0.02 }))
}

const b = (id: string, kind: Block['kind'], text: string, extra: Partial<Block> = {}): Block => ({
  id,
  kind,
  text,
  ...extra,
})

describe('normalize', () => {
  it('оставляет только буквы и цифры, ё = е', () => {
    expect(normalize('**Ёлка** — 2 шт.,\n«ель»')).toBe('елка2штель')
  })
})

describe('blockPlainText', () => {
  it('снимает разметку Markdown', () => {
    expect(blockPlainText(b('b0', 'heading', '## Введение *в* тему'))).toBe('Введение в тему')
    expect(blockPlainText(b('b1', 'list', '- один\n- **два**'))).toBe('один\nдва')
    expect(blockPlainText(b('b2', 'table', '| A | B |\n|---|---|\n| 1 | 2 |'))).toBe('A B\n1 2')
  })
})

describe('locate', () => {
  it('находит по началу и концу, даже если середина разошлась', () => {
    const block = normalize(
      'Начало длинного абзаца про измерения в лаборатории, середина X, а затем длинный и подробный конец абзаца про систематические ошибки опыта',
    )
    const stream = 'шапка' + block.replace('серединаx', 'серединаформула') + 'хвост'
    const at = locate(stream, block, 0)
    expect(at?.start).toBe(5)
    expect(stream.slice(at?.start, at?.end).endsWith('ошибкиопыта')).toBe(true)
  })

  it('короче четырёх знаков не ищет', () => {
    expect(locate('абвгд', 'аб', 0)).toBeNull()
  })
})

describe('matchBlocks', () => {
  const layout: PdfLayout = {
    pages: [
      { width: 595, height: 842 },
      { width: 595, height: 842 },
    ],
    items: [
      ...lines(0, ['Содержание', 'Введение ........ 3', 'Отчёт по лабораторной']),
      ...lines(0, ['Введение', 'Цель работы — измерить', 'ускорение свободного', 'падения.'], 0.4),
      ...lines(1, ['Рисунок 1 — Установка', '1. Собрать установку', '2. Измерить время'], 0.5),
    ],
    images: [{ page: 1, x: 0.2, y: 0.1, w: 0.6, h: 0.35 }],
  }
  const tags: BlockTag[] = [
    {
      key: 'body',
      label: 'Текст',
      type: 'markdown',
      version: 1,
      source: null,
      blocks: [
        b('b0', 'heading', '# Введение'),
        b('b1', 'paragraph', 'Цель работы — измерить ускорение свободного падения.'),
        b('b2', 'image', '![Установка](asset:x)', {
          image: { src: 'asset:x', caption: 'Установка' },
        }),
        b('b3', 'list', '1. Собрать установку\n2. Измерить время'),
        b('b4', 'formula', '$$\\int_0^1 x\\,dx$$'),
      ],
    },
    {
      key: 'tail',
      label: 'Вывод',
      type: 'markdown',
      version: 1,
      source: null,
      blocks: [
        b('c0', 'paragraph', 'Собрать установку'),
        b('c1', 'formula', '$$x^2$$'),
        b('c2', 'paragraph', 'Измерить время'),
      ],
    },
  ]

  it('кладёт блоки по местам по порядку и отмечает ненайденные', () => {
    const r = matchBlocks(tags, layout)
    // Заголовок «Введение» есть и в оглавлении — порядок блоков всё равно
    // приводит абзац на страницу с текстом.
    const p = r.found.get(blockKey('body', 'b1'))
    expect(p?.rects).toHaveLength(1)
    expect(p?.rects[0]?.page).toBe(0)
    expect(p?.rects[0]?.y).toBeCloseTo(0.43)
    expect(p?.rects[0]?.h).toBeCloseTo(0.08)

    const img = r.found.get(blockKey('body', 'b2'))
    expect(img?.rects[0]).toMatchObject({ page: 1 })
    expect(img?.rects[0]?.y).toBeCloseTo(0.1)
    // Подпись под картинкой входит в блок.
    expect((img?.rects[0]?.y ?? 0) + (img?.rects[0]?.h ?? 0)).toBeCloseTo(0.52)

    const list = r.found.get(blockKey('body', 'b3'))
    expect(list?.rects[0]?.y).toBeCloseTo(0.53)

    expect(r.missing).toEqual([blockKey('body', 'b4')])
    // Формула между двумя найденными блоками занимает промежуток между ними.
    expect(r.found.get(blockKey('tail', 'c1'))?.rects[0]?.y).toBeCloseTo(0.56)
  })
})
