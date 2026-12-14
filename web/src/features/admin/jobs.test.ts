import { describe, expect, it } from 'vitest'

import {
  formatCost,
  formatDuration,
  jobUserLabel,
  kindLabel,
  statusLabel,
  statusTone,
} from './jobs'

describe('jobs', () => {
  it('называет виды и состояния по-человечески', () => {
    expect(kindLabel('build')).toBe('Сборка отчёта')
    expect(kindLabel('agent', true)).toBe('Студия: реплика')
    expect(kindLabel('new_kind')).toBe('new_kind')
    expect(statusLabel('failed')).toBe('Ошибка')
    expect(statusTone('failed')).toBe('err')
    expect(statusTone('running')).toBe('info')
  })
  it('пишет длительность и деньги', () => {
    expect(formatDuration(null)).toBe('—')
    expect(formatDuration(5.4)).toBe('5 с')
    expect(formatDuration(95)).toBe('1 мин 35 с')
    expect(formatDuration(3725)).toBe('1 ч 2 мин')
    expect(formatCost(0.0012)).toBe('$0.0012')
    expect(formatCost(1.5)).toBe('$1.50')
  })
  it('кто: ник, почта, id', () => {
    expect(jobUserLabel({ user: { id: 'abcdef1234', email: null, nickname: null } })).toBe(
      'abcdef12',
    )
    expect(jobUserLabel({ user: { id: 'x', email: 'a@b', nickname: null } })).toBe('a@b')
  })
})
