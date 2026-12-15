/**
 * JobsPanel — задания всех людей (или одного человека): фильтры, таблица,
 * карточка задания сбоку.
 *
 * Раньше админка показывала только счётчики ждущих и работающих заданий, и
 * законченное задание (а сборка кончается за секунды) из неё пропадало совсем.
 * Здесь — сами строки любых состояний (`GET /api/admin/jobs`).
 *
 * Список перезапрашивается сам, пока в нём есть ждущее или работающее
 * (`useAdminJobs`), и стоит, когда всё кончилось.
 */
import * as RadixDialog from '@radix-ui/react-dialog'
import { Fragment, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'

import { formatMoment, formatUnits } from '@/features/settings/format'
import { useT } from '@/i18n'
import { ADMIN_HOME } from '@/lib/adminApp'
import { cn } from '@/lib/cn'
import {
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  Icon,
  Input,
  Progress,
  Row,
  Select,
  SkeletonLines,
  Spinner,
  useToast,
} from '@/ui'

import { useAdminJob, useAdminJobs, useCancelAdminJob } from './api'
import {
  JOB_STATUSES,
  formatCost,
  formatDuration,
  isLive,
  jobModel,
  jobUserLabel,
  keySourceLabel,
  kindLabel,
  statusLabel,
  statusTone,
} from './jobs'
import { FRAME, NUM, ROW_LINK, TABLE, TD, TH } from './tableStyles'
import type { AdminJobRow, AdminJobStatus } from './types'

const PERIODS = [0, 24, 168, 720] as const
const PAGE = 100

const userHref = (id: string) => `${ADMIN_HOME.replace(/\/$/, '')}/users/${id}`

export function JobsPanel({ userId, title }: { userId?: string; title?: ReactNode }) {
  const t = useT()
  const [status, setStatus] = useState<AdminJobStatus[]>([])
  const [kind, setKind] = useState('')
  const [q, setQ] = useState('')
  const [period, setPeriod] = useState<number>(0)
  const [limit, setLimit] = useState(PAGE)
  const [open, setOpen] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  const jobs = useAdminJobs({
    status,
    kind,
    q: userId ? undefined : q,
    user_id: userId,
    since_hours: period || undefined,
    limit,
  })

  const toggleStatus = (st: AdminJobStatus) =>
    setStatus((cur) => (cur.includes(st) ? cur.filter((x) => x !== st) : [...cur, st]))
  const toggleError = (id: string) =>
    setExpanded((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const data = jobs.data
  const live = data?.jobs.some((j) => isLive(j.status)) ?? false
  const cols = userId ? 7 : 8

  return (
    <Card
      title={
        <span className="inline-flex items-center gap-2">
          {title ?? t('adminJobs.title')}
          {live && <Spinner size={14} />}
        </span>
      }
      desc={userId ? undefined : t('adminJobs.desc')}
    >
      <div className="flex flex-col gap-s3">
        <div className="flex flex-wrap items-center gap-s2">
          <FilterChip active={status.length === 0} onClick={() => setStatus([])}>
            {t('adminJobs.statusAll')}
          </FilterChip>
          {JOB_STATUSES.map((st) => (
            <FilterChip key={st} active={status.includes(st)} onClick={() => toggleStatus(st)}>
              <span className={cn('h-2 w-2 rounded-full', DOT[statusTone(st)])} aria-hidden />
              {statusLabel(st)}
              {data && <span className="font-mono text-xs text-muted">{data.counts[st] ?? 0}</span>}
            </FilterChip>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-s2">
          {!userId && (
            <div className="min-w-[220px] flex-1">
              <Input
                type="search"
                value={q}
                placeholder={t('adminJobs.search')}
                aria-label={t('adminJobs.search')}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
          )}
          <div className="min-w-[180px]">
            <Select
              value={kind}
              aria-label={t('adminJobs.col.kind')}
              onChange={(e) => setKind(e.target.value)}
            >
              <option value="">{t('adminJobs.kindAll')}</option>
              {(data?.kinds ?? []).map((k) => (
                <option key={k} value={k}>
                  {kindLabel(k)}
                </option>
              ))}
            </Select>
          </div>
          <div className="min-w-[150px]">
            <Select
              value={String(period)}
              aria-label={t('adminJobs.period')}
              onChange={(e) => setPeriod(Number(e.target.value))}
            >
              {PERIODS.map((p) => (
                <option key={p} value={p}>
                  {t(p ? `adminJobs.period${p}` : 'adminJobs.periodAll')}
                </option>
              ))}
            </Select>
          </div>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            aria-label={t('common.action.refresh')}
            onClick={() => void jobs.refetch()}
          >
            <Icon name="refresh" size={16} />
          </Button>
        </div>

        {jobs.isLoading ? (
          <SkeletonLines count={6} />
        ) : jobs.error ? (
          <ErrorState error={jobs.error} onRetry={() => void jobs.refetch()} />
        ) : !data || data.jobs.length === 0 ? (
          <EmptyState
            compact
            icon="queue"
            title={t('adminJobs.empty')}
            text={t('adminJobs.emptyHint')}
          />
        ) : (
          <>
            <div className={FRAME}>
              <table className={TABLE}>
                <thead>
                  <tr>
                    <th className={TH}>{t('adminJobs.col.status')}</th>
                    <th className={TH}>{t('adminJobs.col.kind')}</th>
                    <th className={TH}>{t('adminJobs.col.model')}</th>
                    {!userId && <th className={TH}>{t('adminJobs.col.user')}</th>}
                    <th className={TH}>{t('adminJobs.col.where')}</th>
                    <th className={TH}>{t('adminJobs.col.started')}</th>
                    <th className={`${TH} text-right`}>{t('adminJobs.col.duration')}</th>
                    <th className={`${TH} text-right`}>{t('adminJobs.col.cost')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.jobs.map((j) => (
                    <Fragment key={j.id}>
                      <tr
                        className={ROW_LINK}
                        onClick={() => setOpen(j.id)}
                        tabIndex={0}
                        aria-label={t('adminJobs.detail.open')}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') setOpen(j.id)
                        }}
                      >
                        <td className={TD}>
                          <StatusChip job={j} />
                        </td>
                        <td className={TD}>
                          <div className="font-medium text-ink-strong">
                            {kindLabel(j.kind, j.studio)}
                          </div>
                          <div className="font-mono text-xs text-muted">{j.kind}</div>
                          {j.status === 'running' && j.progress?.total ? (
                            <div className="mt-1 w-28">
                              <Progress value={(j.progress.step ?? 0) / j.progress.total} />
                            </div>
                          ) : null}
                        </td>
                        <td className={TD}>
                          <ModelCell job={j} />
                        </td>
                        {!userId && (
                          <td className={TD}>
                            <Link
                              to={userHref(j.user.id)}
                              className="text-accent no-underline hover:underline"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {jobUserLabel(j)}
                            </Link>
                            {j.user.nickname && j.user.email && (
                              <div className="text-xs text-muted">{j.user.email}</div>
                            )}
                          </td>
                        )}
                        <td className={TD}>
                          <div className="max-w-[260px] truncate text-ink">
                            {j.project_name ?? '—'}
                          </div>
                          {j.report_name && (
                            <div className="max-w-[260px] truncate text-xs text-muted">
                              {j.report_name}
                            </div>
                          )}
                        </td>
                        <td className={`${TD} whitespace-nowrap`}>
                          {formatMoment(j.started_at ?? j.created_at)}
                          {j.wait_s !== null && j.wait_s >= 5 && (
                            <div className="text-xs text-muted">
                              {t('adminJobs.waited', { d: formatDuration(j.wait_s) })}
                            </div>
                          )}
                        </td>
                        <td className={cn(TD, NUM, 'text-xs')}>
                          {j.started_at ? formatDuration(j.duration_s) : '—'}
                        </td>
                        <td className={cn(TD, NUM, 'text-xs')}>
                          {j.usage ? formatCost(j.usage.cost_usd) : '—'}
                          {j.spent_units > 0 && (
                            <div className="text-muted">
                              {formatUnits(j.spent_units)} {t('common.unit.units')}
                            </div>
                          )}
                        </td>
                      </tr>
                      {j.error?.message && (
                        <tr>
                          <td colSpan={cols} className="border-b border-line bg-err-bg px-3 py-1.5">
                            <div className="flex items-start gap-2 text-xs">
                              <Icon name="error" size={14} className="mt-0.5 shrink-0 text-err" />
                              <span className="font-mono text-err">{j.error.code}</span>
                              <span
                                className={cn(
                                  'min-w-0 flex-1 text-ink',
                                  !expanded.has(j.id) && 'truncate',
                                )}
                              >
                                {j.error.message}
                              </span>
                              <button
                                type="button"
                                className="shrink-0 text-accent hover:underline"
                                onClick={() => toggleError(j.id)}
                              >
                                {expanded.has(j.id)
                                  ? t('adminJobs.hideError')
                                  : t('adminJobs.showError')}
                              </button>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between text-xs text-muted">
              <span>
                {t('adminJobs.shown', { n: data.jobs.length })}
                {live && ` · ${t('adminJobs.live')}`}
              </span>
              {data.jobs.length >= limit && limit < 500 && (
                <Button size="sm" variant="ghost" onClick={() => setLimit((l) => l + PAGE)}>
                  {t('adminJobs.more')}
                </Button>
              )}
            </div>
          </>
        )}
      </div>
      <JobDrawer jobId={open} onClose={() => setOpen(null)} />
    </Card>
  )
}

const DOT: Record<string, string> = {
  muted: 'bg-muted',
  ok: 'bg-ok',
  warn: 'bg-warn',
  err: 'bg-err',
  info: 'bg-info',
  accent: 'bg-accent',
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm',
        active
          ? 'border-accent bg-accent-bg text-ink-strong'
          : 'border-line bg-surface text-muted hover:text-ink',
      )}
    >
      {children}
    </button>
  )
}

function StatusChip({ job }: { job: Pick<AdminJobRow, 'status' | 'cancel_requested'> }) {
  const t = useT()
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <Chip tone={statusTone(job.status)}>
        {job.status === 'running' && <Spinner size={10} />}
        {statusLabel(job.status)}
      </Chip>
      {job.cancel_requested && job.status === 'running' && (
        <span className="text-xs text-muted">{t('adminJobs.cancelRequested')}</span>
      )}
    </span>
  )
}

/** Модель задания в строке списка: имя моноширинно, чей ключ — серым ниже. */
function ModelCell({ job }: { job: AdminJobRow }) {
  const model = jobModel(job)
  if (!model) return <span className="text-muted">—</span>
  return (
    <div className="max-w-[200px]">
      <div className="truncate font-mono text-xs text-ink" title={model}>
        {model}
      </div>
      {job.usage?.key_source && (
        <div className="text-xs text-muted">{keySourceLabel(job.usage.key_source)}</div>
      )}
    </div>
  )
}

function Json({ value }: { value: unknown }) {
  return (
    <pre className="max-h-64 overflow-auto rounded-md border border-line bg-surface-2 p-2 font-mono text-xs text-ink">
      {JSON.stringify(value, null, 2)}
    </pre>
  )
}

/** Карточка задания сбоку: всё о нём, события по порядку, кнопка «Остановить». */
function JobDrawer({ jobId, onClose }: { jobId: string | null; onClose: () => void }) {
  const t = useT()
  const toast = useToast()
  const job = useAdminJob(jobId)
  const cancel = useCancelAdminJob()
  const j = job.data

  async function остановить() {
    if (!j || !window.confirm(t('adminJobs.detail.cancelConfirm'))) return
    try {
      await cancel.mutateAsync(j.id)
      toast.success(t('adminJobs.detail.cancelled'))
    } catch (e) {
      toast.fail(e)
    }
  }

  return (
    <RadixDialog.Root open={!!jobId} onOpenChange={(o) => !o && onClose()}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-[100] bg-overlay" />
        <RadixDialog.Content className="fixed inset-y-0 right-0 z-[101] flex w-full max-w-[640px] flex-col border-l border-line bg-elevated shadow-2">
          <div className="flex items-center gap-3 border-b border-line px-s5 py-s4">
            <RadixDialog.Title className="flex-1 font-display text-lg font-semibold text-ink-strong">
              {j ? kindLabel(j.kind, j.studio) : t('adminJobs.detail.title')}
            </RadixDialog.Title>
            {j && <StatusChip job={j} />}
            <RadixDialog.Close asChild>
              <Button variant="ghost" size="sm" iconOnly aria-label={t('ui.dialog.close')}>
                <Icon name="close" size={16} />
              </Button>
            </RadixDialog.Close>
          </div>
          <RadixDialog.Description className="sr-only">
            {t('adminJobs.detail.title')}
          </RadixDialog.Description>
          <div className="flex-1 overflow-auto p-s5">
            {job.isLoading ? (
              <SkeletonLines count={8} />
            ) : job.error ? (
              <ErrorState error={job.error} onRetry={() => void job.refetch()} />
            ) : j ? (
              <div className="flex flex-col gap-s4">
                {isLive(j.status) && (
                  <div>
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={cancel.isPending || j.cancel_requested}
                      onClick={() => void остановить()}
                    >
                      <Icon name="close" size={14} />
                      {t('adminJobs.detail.cancel')}
                    </Button>
                  </div>
                )}
                <div className="flex flex-col">
                  <Row label={t('adminJobs.detail.id')}>
                    <span className="font-mono text-xs">{j.id}</span>
                  </Row>
                  <Row label={t('adminJobs.detail.user')}>
                    <Link to={userHref(j.user.id)} className="text-accent" onClick={onClose}>
                      {jobUserLabel(j)}
                    </Link>
                    {j.user.email && j.user.nickname && (
                      <span className="text-muted"> · {j.user.email}</span>
                    )}
                  </Row>
                  <Row label={t('adminJobs.detail.project')}>
                    {j.project_name ?? '—'}
                    {j.project_module && <span className="text-muted"> · {j.project_module}</span>}
                  </Row>
                  {(j.report_name || j.report_id) && (
                    <Row label={t('adminJobs.detail.report')}>{j.report_name ?? j.report_id}</Row>
                  )}
                  <Row label={t('adminJobs.detail.created')}>{formatMoment(j.created_at)}</Row>
                  <Row label={t('adminJobs.detail.started')}>{formatMoment(j.started_at)}</Row>
                  <Row label={t('adminJobs.detail.finished')}>{formatMoment(j.finished_at)}</Row>
                  <Row label={t('adminJobs.detail.wait')}>{formatDuration(j.wait_s)}</Row>
                  <Row label={t('adminJobs.detail.duration')}>
                    {j.started_at ? formatDuration(j.duration_s) : '—'}
                  </Row>
                  <Row label={t('adminJobs.detail.model')}>
                    {jobModel(j) ? (
                      <span className="font-mono text-xs">{jobModel(j)}</span>
                    ) : (
                      <span className="text-muted">{t('adminJobs.noModel')}</span>
                    )}
                  </Row>
                  <Row label={t('adminJobs.detail.units')}>{formatUnits(j.spent_units)}</Row>
                  {j.worker_id && (
                    <Row label={t('adminJobs.detail.worker')}>
                      <span className="font-mono text-xs">{j.worker_id}</span>
                    </Row>
                  )}
                  {j.attempt > 0 && <Row label={t('adminJobs.detail.attempt')}>{j.attempt}</Row>}
                  {j.progress && (
                    <Row label={t('adminJobs.detail.progress')}>
                      {j.progress.step ?? 0}
                      {j.progress.total ? ` / ${j.progress.total}` : ''}
                      {j.progress.note ? ` · ${j.progress.note}` : ''}
                    </Row>
                  )}
                </div>

                {j.usage && (
                  <section>
                    <h3 className="mb-1 text-sm font-semibold text-ink-strong">
                      {t('adminJobs.detail.usage')}
                    </h3>
                    <Row label={t('adminJobs.detail.provider')}>
                      {j.usage.provider} · {keySourceLabel(j.usage.key_source)}
                    </Row>
                    <Row label={t('adminJobs.detail.calls')}>{j.usage.calls}</Row>
                    <Row label={t('adminJobs.detail.tokens')}>
                      <span className="font-mono tabular-nums">
                        {formatUnits(j.usage.input_tokens)} / {formatUnits(j.usage.output_tokens)}
                      </span>
                    </Row>
                    <Row label={t('adminJobs.detail.cost')}>
                      <span className="font-mono tabular-nums">{formatCost(j.usage.cost_usd)}</span>
                    </Row>
                    {j.usage.budget_stopped && (
                      <Chip tone="warn">{t('adminJobs.detail.budgetStopped')}</Chip>
                    )}
                  </section>
                )}

                {j.error && (
                  <section>
                    <h3 className="mb-1 text-sm font-semibold text-err">
                      {t('adminJobs.detail.error')}
                    </h3>
                    <div className="rounded-md border border-line bg-surface-2 p-2 text-sm">
                      <div className="font-mono text-xs text-err">{j.error.code}</div>
                      <div className="whitespace-pre-wrap break-words text-ink">
                        {j.error.message}
                      </div>
                    </div>
                  </section>
                )}

                {j.result && (
                  <section>
                    <h3 className="mb-1 text-sm font-semibold text-ink-strong">
                      {t('adminJobs.detail.result')}
                    </h3>
                    <Json value={j.result} />
                  </section>
                )}

                <details>
                  <summary className="cursor-pointer text-sm font-semibold text-ink-strong">
                    {t('adminJobs.detail.payload')}
                  </summary>
                  <div className="mt-1">
                    <Json value={j.payload} />
                  </div>
                </details>

                <section>
                  <h3 className="mb-1 text-sm font-semibold text-ink-strong">
                    {t('adminJobs.detail.events')} ({j.events.length})
                  </h3>
                  {j.events.length === 0 ? (
                    <p className="text-sm text-muted">{t('adminJobs.detail.noEvents')}</p>
                  ) : (
                    <ol className="flex flex-col gap-1 border-l border-line pl-3">
                      {j.events.map((e) => (
                        <li key={e.seq} className="text-xs">
                          <details>
                            <summary className="cursor-pointer">
                              <span className="font-mono text-muted">#{e.seq}</span>{' '}
                              <span className="font-mono text-ink-strong">{e.kind}</span>{' '}
                              <span className="text-muted">{formatMoment(e.at)}</span>{' '}
                              <span className="text-ink">{eventSummary(e.data)}</span>
                            </summary>
                            <Json value={e.data} />
                          </details>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              </div>
            ) : null}
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

/** Одна строка о событии: текст, заметка или тег — что найдётся. */
function eventSummary(data: Record<string, unknown>): string {
  for (const key of ['note', 'text', 'message', 'tag', 'key', 'tool', 'name']) {
    const v = data[key]
    if (typeof v === 'string' && v.trim()) return v.length > 120 ? `${v.slice(0, 120)}…` : v
  }
  return ''
}
