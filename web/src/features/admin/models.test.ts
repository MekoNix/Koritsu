import { describe, expect, it } from 'vitest'

import {
  defaultOf,
  emptyForm,
  formBody,
  formOf,
  formatPrice,
  groupByProvider,
  knownPrices,
  modelTitle,
  parsePrice,
  priceCell,
  providerOptions,
  suggestions,
  validateForm,
  withDefault,
} from './models'
import type { KnownModel, SharedModel } from './modelsApi'

const NO_PRICES = { input_per_mtok: null, cache_read_per_mtok: null, output_per_mtok: null }

function row(over: Partial<SharedModel>): SharedModel {
  return {
    id: 'm1',
    provider: 'deepseek',
    model: 'deepseek-chat',
    label: '',
    ...NO_PRICES,
    effective_prices: null,
    enabled: true,
    is_default: false,
    position: 0,
    ...over,
  }
}

const known: KnownModel[] = [
  {
    provider: 'deepseek',
    model: 'deepseek-chat',
    prices: { input_per_mtok: 0.27, cache_read_per_mtok: 0.07, output_per_mtok: 1.1 },
  },
  { provider: 'deepseek', model: 'deepseek-reasoner', prices: null },
  { provider: 'openai', model: 'gpt-x', prices: null },
]

describe('цены', () => {
  it('пишет цену по-русски и без лишних нулей', () => {
    expect(formatPrice(0.27)).toBe('$0,27')
    expect(formatPrice(0.028)).toBe('$0,028')
    expect(formatPrice(2.5)).toBe('$2,50')
    expect(formatPrice(15)).toBe('$15')
    expect(formatPrice(0)).toBe('$0')
    expect(formatPrice(null)).toBe('—')
    expect(formatPrice(Number.NaN)).toBe('—')
  })

  it('своя цена — обычная, пустая — цена пресета серым', () => {
    const r = row({
      input_per_mtok: 0.5,
      effective_prices: { input_per_mtok: 0.5, cache_read_per_mtok: 0.07, output_per_mtok: null },
    })
    expect(priceCell(r, 'input_per_mtok')).toEqual({ text: '$0,50', inherited: false })
    expect(priceCell(r, 'cache_read_per_mtok')).toEqual({ text: '$0,07', inherited: true })
    expect(priceCell(r, 'output_per_mtok')).toEqual({ text: '—', inherited: true })
  })

  it('разбирает поле цены', () => {
    expect(parsePrice('')).toBeNull()
    expect(parsePrice('  ')).toBeNull()
    expect(parsePrice('0,27')).toBe(0.27)
    expect(parsePrice('1.5')).toBe(1.5)
    expect(parsePrice('-1')).toBeUndefined()
    expect(parsePrice('abc')).toBeUndefined()
    expect(parsePrice('1,2,3')).toBeUndefined()
  })
})

describe('умолчание', () => {
  const rows = [
    row({ id: 'a', model: 'a', is_default: true }),
    row({ id: 'b', model: 'b' }),
    row({ id: 'c', model: 'c', provider: 'openai', is_default: true }),
  ]

  it('одно на поставщика, чужого не трогает', () => {
    const next = withDefault(rows, 'b')
    expect(next.map((r) => r.is_default)).toEqual([false, true, true])
    expect(defaultOf(next, 'deepseek')?.id).toBe('b')
    expect(defaultOf(next, 'openai')?.id).toBe('c')
    // Исходный список не меняется.
    expect(rows[0]?.is_default).toBe(true)
  })

  it('неизвестный id ничего не меняет', () => {
    expect(withDefault(rows, 'zzz').map((r) => r.is_default)).toEqual([true, false, true])
    expect(defaultOf([], 'deepseek')).toBeNull()
  })

  it('выключенная модель умолчанием не уходит', () => {
    const form = { ...emptyForm('deepseek'), model: 'x', enabled: false, is_default: true }
    expect(formBody(form).is_default).toBe(false)
  })
})

describe('список и подсказки', () => {
  it('группирует по поставщику и порядку', () => {
    const groups = groupByProvider([
      row({ id: '2', model: 'b', position: 2 }),
      row({ id: '3', provider: 'anthropic', model: 'z' }),
      row({ id: '1', model: 'a', position: 1 }),
    ])
    expect([...groups.keys()]).toEqual(['anthropic', 'deepseek'])
    expect(groups.get('deepseek')?.map((r) => r.id)).toEqual(['1', '2'])
  })

  it('подсказывает только незаведённые модели своего поставщика', () => {
    const got = suggestions(known, [row({ model: 'deepseek-chat' })], 'deepseek')
    expect(got.map((k) => k.model)).toEqual(['deepseek-reasoner'])
    expect(knownPrices(known, 'deepseek', ' deepseek-chat ')?.input_per_mtok).toBe(0.27)
    expect(knownPrices(known, 'deepseek', 'nope')).toBeNull()
  })

  it('поставщики без повторов', () => {
    expect(providerOptions(['deepseek'], known, [row({ provider: 'x' })])).toEqual([
      'deepseek',
      'openai',
      'x',
    ])
  })

  it('подпись, а нет её — имя модели', () => {
    expect(modelTitle({ label: '  ', model: 'deepseek-chat' })).toBe('deepseek-chat')
    expect(modelTitle({ label: 'Быстрая', model: 'deepseek-chat' })).toBe('Быстрая')
  })
})

describe('форма', () => {
  const rows = [row({ id: 'a', model: 'deepseek-chat' })]

  it('требует модель и не пускает повтор', () => {
    expect(validateForm(emptyForm('deepseek'), rows, null).model).toBe('required')
    const dup = { ...emptyForm('deepseek'), model: 'deepseek-chat' }
    expect(validateForm(dup, rows, null).model).toBe('exists')
    // Правка той же строки — не повтор.
    expect(validateForm(dup, rows, 'a')).toEqual({})
    // У другого поставщика то же имя можно.
    expect(validateForm({ ...dup, provider: 'openai' }, rows, null)).toEqual({})
  })

  it('ругается на кривую цену', () => {
    const f = { ...emptyForm('deepseek'), model: 'm' }
    f.prices = { ...f.prices, output_per_mtok: 'дорого' }
    expect(validateForm(f, rows, null)).toEqual({ output_per_mtok: 'price' })
  })

  it('туда и обратно через форму', () => {
    const r = row({ label: ' Быстрая ', input_per_mtok: 0.27, enabled: true, is_default: true })
    const form = formOf(r)
    expect(form.prices.input_per_mtok).toBe('0,27')
    expect(form.prices.output_per_mtok).toBe('')
    expect(formBody(form)).toEqual({
      provider: 'deepseek',
      model: 'deepseek-chat',
      label: 'Быстрая',
      input_per_mtok: 0.27,
      cache_read_per_mtok: null,
      output_per_mtok: null,
      enabled: true,
      is_default: true,
    })
  })
})
