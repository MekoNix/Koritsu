/**
 * Правила выбора модели в чате студии: когда показывать выбор, что помнить и
 * что отправить, если запомненную модель администратор уже выключил.
 */
import { beforeEach, describe, expect, it } from 'vitest'

import {
  chatModelMode,
  defaultChatModel,
  normalize,
  readRememberedModel,
  rememberModel,
  resolveChatModel,
  storageKey,
  type ChatModelsBody,
} from './modelsApi'

const shared = (models: string[], def: string | null = models[0] ?? null): ChatModelsBody => ({
  source: 'shared',
  items: models.map((m) => ({ model: m, label: '', is_default: m === def })),
  default: def,
  own_model: null,
})

describe('chatModelMode', () => {
  it('нет ответа (старая служба, 404) — выбора нет', () => {
    expect(chatModelMode(null)).toEqual({ kind: 'hidden' })
    expect(chatModelMode(undefined)).toEqual({ kind: 'hidden' })
  })

  it('общий ключ и несколько моделей — выбор', () => {
    const body = shared(['deepseek-chat', 'deepseek-reasoner'])
    expect(chatModelMode(body)).toEqual({ kind: 'pick', items: body.items })
  })

  it('общий ключ и одна модель — только подпись', () => {
    expect(chatModelMode(shared(['deepseek-chat']))).toEqual({
      kind: 'shared',
      model: 'deepseek-chat',
    })
  })

  it('свой ключ — подпись с моделью ключа, без выбора', () => {
    expect(chatModelMode({ source: 'own', items: [], default: null, own_model: 'gpt-4o' })).toEqual(
      { kind: 'own', model: 'gpt-4o' },
    )
    expect(chatModelMode({ source: 'own', items: [], default: null, own_model: null })).toEqual({
      kind: 'hidden',
    })
  })

  it('ключа нет — ничего', () => {
    expect(chatModelMode({ source: 'none', items: [], default: null, own_model: null })).toEqual({
      kind: 'hidden',
    })
  })
})

describe('resolveChatModel', () => {
  const body = shared(['a', 'b', 'c'], 'b')

  it('запомненная модель из списка — она', () => {
    expect(resolveChatModel(body, 'c')).toBe('c')
  })

  it('запомненную выключили — умолчание', () => {
    expect(resolveChatModel(body, 'gone')).toBe('b')
  })

  it('ничего не помнится — умолчание', () => {
    expect(resolveChatModel(body, null)).toBe('b')
  })

  it('умолчание не в списке — отмеченная, затем первая', () => {
    expect(defaultChatModel({ ...body, default: 'gone' })).toBe('b')
    expect(
      defaultChatModel({
        ...body,
        default: null,
        items: body.items.map((i) => ({ ...i, is_default: false })),
      }),
    ).toBe('a')
  })

  it('не общий ключ — поле не шлётся', () => {
    expect(resolveChatModel({ source: 'own', items: [], default: null, own_model: 'x' }, 'a')).toBe(
      null,
    )
    expect(resolveChatModel(null, 'a')).toBe(null)
  })
})

describe('память выбора', () => {
  beforeEach(() => window.localStorage.clear())

  it('у каждого человека своя', () => {
    rememberModel('u1', 'deepseek-reasoner')
    expect(readRememberedModel('u1')).toBe('deepseek-reasoner')
    expect(readRememberedModel('u2')).toBe(null)
    expect(window.localStorage.getItem(storageKey('u1'))).toBe('deepseek-reasoner')
  })

  it('пустой выбор стирает запись', () => {
    rememberModel('u1', 'x')
    rememberModel('u1', null)
    expect(readRememberedModel('u1')).toBe(null)
  })

  it('запомненная, но выключенная модель уступает умолчанию', () => {
    rememberModel('u1', 'old-model')
    expect(resolveChatModel(shared(['a', 'b'], 'a'), readRememberedModel('u1'))).toBe('a')
  })
})

describe('normalize', () => {
  it('лишнее отброшено, пропуски — пустыми', () => {
    expect(
      normalize({
        source: 'shared',
        items: [{ model: 'a', label: 'A', is_default: true, price: 1 }, { label: 'без имени' }],
        default: '',
      }),
    ).toEqual({
      source: 'shared',
      items: [{ model: 'a', label: 'A', is_default: true }],
      default: null,
      own_model: null,
    })
    expect(normalize({ source: 'weird' })?.source).toBe('none')
    expect(normalize(null)).toBe(null)
  })
})
