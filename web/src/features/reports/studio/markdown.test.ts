import { describe, expect, it } from 'vitest'

import { imageMarkdown } from './blocks'
import {
  parseCode,
  parseFormula,
  parseHeading,
  parseInline,
  parseList,
  parseTable,
  safeHref,
} from './markdown'

describe('studio markdown', () => {
  it('разбирает выделения в строке', () => {
    expect(parseInline('a **b** `c*d*` $x^2$ [s](https://e.x) *i*')).toEqual([
      { t: 'text', text: 'a ' },
      { t: 'b', children: [{ t: 'text', text: 'b' }] },
      { t: 'text', text: ' ' },
      { t: 'code', text: 'c*d*' },
      { t: 'text', text: ' ' },
      { t: 'math', text: 'x^2' },
      { t: 'text', text: ' ' },
      { t: 'link', href: 'https://e.x', children: [{ t: 'text', text: 's' }] },
      { t: 'text', text: ' ' },
      { t: 'i', children: [{ t: 'text', text: 'i' }] },
    ])
  })

  it('не пускает javascript: в ссылку', () => {
    expect(safeHref('javascript:alert(1)')).toBeNull()
    expect(safeHref('https://a.b')).toBe('https://a.b')
  })

  it('заголовок, список, таблица, код, формула', () => {
    expect(parseHeading('## Цель ##')).toEqual({ level: 2, text: 'Цель' })
    expect(parseList('1. один\n   продолжение\n  - вложенный')).toEqual([
      { depth: 0, ordered: true, n: 1, text: 'один продолжение' },
      { depth: 1, ordered: false, n: 0, text: 'вложенный' },
    ])
    expect(parseTable('| a | b |\n|:-:|--:|\n| 1 | 2 \\| 3 |')).toEqual({
      header: ['a', 'b'],
      align: ['center', 'right'],
      rows: [['1', '2 | 3']],
    })
    expect(parseCode('```py\nx = 1\n```')).toEqual({ lang: 'py', body: 'x = 1' })
    expect(parseFormula('$$\nE = mc^2\n$$')).toBe('E = mc^2')
  })

  it('картинка в синтаксисе студии', () => {
    expect(imageMarkdown({ src: 'asset:ab12', caption: 'Схема [1]', width: 60 })).toBe(
      '![Схема  1](asset:ab12){width=60}',
    )
    expect(imageMarkdown({ src: 'asset:ab12' })).toBe('![](asset:ab12)')
  })
})
