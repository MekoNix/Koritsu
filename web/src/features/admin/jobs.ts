/**
 * jobs — то, как админка называет и раскрашивает задания. Без React: проверяется
 * в `jobs.test.ts`.
 */
import { formatUsd } from '@/features/settings/format'
import { t } from '@/i18n'

import type { AdminJobRow, AdminJobStatus } from './types'

export const JOB_STATUSES: readonly AdminJobStatus[] = [
  'queued',
  'running',
  'done',
  'failed',
  'cancelled',
]

export type ChipTone = 'muted' | 'ok' | 'warn' | 'err' | 'info' | 'accent'

const TONES: Record<string, ChipTone> = {
  queued: 'warn',
  running: 'info',
  done: 'ok',
  failed: 'err',
  cancelled: 'muted',
}

export function statusTone(status: string): ChipTone {
  return TONES[status] ?? 'muted'
}

/** Перевод по ключу или `fallback`, если ключа нет (`t` вернул бы сам ключ). */
function tOr(key: string, fallback: string): string {
  const text = t(key)
  return text === key ? fallback : text
}

export function statusLabel(status: string): string {
  return tOr(`adminJobs.status.${status}`, status)
}

/** Вид задания по-человечески. Реплика студии — агент, но звать его так незачем. */
export function kindLabel(kind: string, studio = false): string {
  if (studio) return t('adminJobs.kind.studio')
  return tOr(`adminJobs.kind.${kind}`, kind)
}

/** `95` → `1 мин 35 с`, `3725` → `1 ч 2 мин`. */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—'
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return `${s} с`
  const m = Math.floor(s / 60)
  if (m < 60) return s % 60 ? `${m} мин ${s % 60} с` : `${m} мин`
  const h = Math.floor(m / 60)
  return m % 60 ? `${h} ч ${m % 60} мин` : `${h} ч`
}

/**
 * Деньги поставщика. Та же запись, что `formatUsd` во всей админке («$0,0012»,
 * «$1,50»), только пустое — прочерк, а ровный ноль — «$0»: задание, не
 * звавшее модель, не должно выглядеть как «$0,00» в столбце копеек.
 */
export function formatCost(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return '—'
  if (usd === 0) return '$0'
  return formatUsd(usd)
}

/** Модель задания: новое поле службы, иначе — из расхода; не звало — `null`. */
export function jobModel(job: Pick<AdminJobRow, 'model' | 'usage'>): string | null {
  return job.model || job.usage?.model || null
}

/** Чей ключ платил: «общий ключ», «свой ключ»; незнакомое — как есть. */
export function keySourceLabel(source: string): string {
  return tOr(`adminJobs.keySource.${source}`, source || '—')
}

/** Кто: ник, иначе почта, иначе короткий id. */
export function jobUserLabel(job: Pick<AdminJobRow, 'user'>): string {
  return job.user.nickname || job.user.email || job.user.id.slice(0, 8)
}

export function isLive(status: string): boolean {
  return status === 'queued' || status === 'running'
}
