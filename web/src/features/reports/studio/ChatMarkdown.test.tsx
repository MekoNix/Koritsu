import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { ChatMarkdown } from './ChatMarkdown'
import { focusBlocks, focusBody } from './chatData'
import { splitMarkdown } from './markdown'

describe('splitMarkdown', () => {
  it('делит ответ на блоки по пустым строкам и узнаёт виды', () => {
    const text = [
      '## Итог',
      'Предложил правку **введения**.',
      '',
      '- первый',
      '- второй',
      '',
      '```python',
      'a = 1',
      '',
      'b = 2',
      '```',
      '',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |',
      '',
      '$$x^2$$',
      '> цитата',
    ].join('\n')
    expect(splitMarkdown(text).map((b) => b.kind)).toEqual([
      'heading',
      'paragraph',
      'list',
      'code',
      'table',
      'formula',
      'quote',
    ])
    expect(splitMarkdown(text)[3]?.text).toContain('b = 2')
  })

  it('пустой текст — ни одного блока', () => {
    expect(splitMarkdown('  \n\n')).toEqual([])
  })
})

describe('ChatMarkdown', () => {
  it('рисует разметку элементами, а HTML показывает текстом', () => {
    const { container } = render(
      <ChatMarkdown
        text={'Сделано: **готово** и `код`.\n\n- раз\n- два\n\n<img src=x onerror=alert(1)>'}
      />,
    )
    expect(screen.getByText('готово').tagName).toBe('STRONG')
    expect(screen.getByText('код').tagName).toBe('CODE')
    expect(container.querySelectorAll('li')).toHaveLength(2)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy()
  })
})

describe('фокус чата', () => {
  const b = (i: number, n = 10) => ({ tagKey: 't', blockId: `b${i}`, text: 'я'.repeat(n) })

  it('один блок — прежней формой, несколько — списком', () => {
    expect(focusBody([b(1)])).toEqual({ tag: 't', block: 'b1', text: 'я'.repeat(10) })
    expect(focusBody([b(1), b(2)])).toEqual({
      blocks: [
        { tag: 't', block: 'b1', text: 'я'.repeat(10) },
        { tag: 't', block: 'b2', text: 'я'.repeat(10) },
      ],
    })
    expect(focusBody([])).toBeNull()
  })

  it('общий потолок текста', () => {
    const body = focusBody([b(1, 9000), b(2, 9000), b(3, 9000)]) as { blocks: { text: string }[] }
    expect(body.blocks).toHaveLength(2)
    expect(body.blocks.reduce((n, x) => n + x.text.length, 0)).toBe(15000)
  })

  it('читает обе формы реплики', () => {
    expect(focusBlocks({ tag: 'a', text: 'x' })).toHaveLength(1)
    expect(
      focusBlocks({
        blocks: [
          { tag: 'a', text: 'x' },
          { tag: 'b', text: 'y' },
        ],
      }),
    ).toHaveLength(2)
    expect(focusBlocks(null)).toEqual([])
  })
})
