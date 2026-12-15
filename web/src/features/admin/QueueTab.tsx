/**
 * QueueTab — состояние очереди: сколько чего ждёт, слоты, живые воркеры, и
 * сами задания всех людей любых состояний (`JobsPanel`).
 *
 * Считается по всей таблице заданий, а не по своим: это страница
 * администратора, и вопрос на ней — «жива ли машина», а не «что с моим
 * отчётом».
 *
 * Перезапрашивается сама раз в несколько секунд (`QUEUE_REFETCH_MS`), поэтому
 * скелетон показывается только в первый раз: подменять таблицу заглушкой на
 * каждом обновлении значило бы мигать ею каждые пять секунд.
 */
import { useT } from '@/i18n'
import { formatUnits } from '@/features/settings/format'
import { Card, Chip, EmptyState, ErrorState, Row, SkeletonLines } from '@/ui'

import { QUEUE_REFETCH_MS, useAdminQueue } from './api'
import { StatTile } from './Chart'
import { kindLabel } from './jobs'
import { JobsPanel } from './JobsPanel'
import { FRAME, NUM, TABLE, TD, TH } from './tableStyles'

export function QueueTab() {
  const t = useT()
  const queue = useAdminQueue()

  if (queue.isLoading) return <SkeletonLines count={6} />
  if (queue.error) return <ErrorState error={queue.error} onRetry={() => void queue.refetch()} />
  if (!queue.data) return null

  const { queued, running, by_kind, slots, workers, lost_after_s } = queue.data
  const kinds = Object.entries(by_kind)

  return (
    <div className="flex flex-col gap-s4">
      <Card
        title={t('admin.queue.title')}
        desc={t('admin.queue.live', { n: Math.round(QUEUE_REFETCH_MS / 1000) })}
      >
        <div className="grid grid-cols-2 gap-s3 sm:grid-cols-4">
          <StatTile value={formatUnits(queued)} label={t('admin.queue.queued')} />
          <StatTile value={formatUnits(running)} label={t('admin.queue.running')} />
          <StatTile value={formatUnits(slots.per_machine)} label={t('admin.queue.slotsMachine')} />
          <StatTile value={formatUnits(slots.per_user)} label={t('admin.queue.slotsUser')} />
        </div>

        <div className="flex flex-col">
          <Row label={t('admin.queue.lostAfter')}>
            {t('admin.queue.seconds', { n: lost_after_s })}
          </Row>
        </div>
      </Card>

      <JobsPanel />

      <Card title={t('admin.queue.byKind')}>
        {kinds.length === 0 ? (
          <EmptyState
            compact
            icon="queue"
            title={t('admin.queue.empty')}
            text={t('admin.queue.emptyHint')}
          />
        ) : (
          <div className={FRAME}>
            <table className={TABLE}>
              <thead>
                <tr>
                  <th className={TH}>{t('admin.queue.kind')}</th>
                  <th className={`${TH} text-right`}>{t('admin.queue.queued')}</th>
                  <th className={`${TH} text-right`}>{t('admin.queue.running')}</th>
                </tr>
              </thead>
              <tbody>
                {kinds.map(([kind, counts]) => (
                  <tr key={kind} className="hover:bg-surface-2">
                    <td className={TD}>
                      <div className="font-medium text-ink-strong">{kindLabel(kind)}</div>
                      <div className="font-mono text-xs text-muted">{kind}</div>
                    </td>
                    <td className={`${TD} ${NUM} text-ink-strong`}>{formatUnits(counts.queued)}</td>
                    <td className={`${TD} ${NUM} text-ink-strong`}>
                      {formatUnits(counts.running)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title={t('admin.queue.workers')}>
        {workers.length === 0 ? (
          <EmptyState compact icon="clock" title={t('admin.queue.noWorkers')} />
        ) : (
          <div className={FRAME}>
            <table className={TABLE}>
              <thead>
                <tr>
                  <th className={TH}>{t('admin.queue.worker')}</th>
                  <th className={TH}>{t('admin.queue.job')}</th>
                  <th className={TH}>{t('admin.queue.kind')}</th>
                  <th className={TH}>{t('admin.queue.heartbeat')}</th>
                </tr>
              </thead>
              <tbody>
                {workers.map((worker) => {
                  // Воркер, не бившийся дольше `lost_after_s`, — не «медленный»,
                  // а потерянный: по этому же числу задание поднимает соседний.
                  const age = worker.heartbeat_age_s
                  const lost = age === null || age > lost_after_s
                  return (
                    <tr key={worker.job_id} className="hover:bg-surface-2">
                      <td className={`${TD} font-mono text-ink`}>{worker.worker_id ?? '—'}</td>
                      <td className={`${TD} font-mono text-xs text-muted`}>
                        {worker.job_id.slice(0, 8)}…
                      </td>
                      <td className={TD}>
                        <div className="text-ink">{kindLabel(worker.kind)}</div>
                        <div className="font-mono text-xs text-muted">{worker.kind}</div>
                      </td>
                      <td className={TD}>
                        <Chip tone={lost ? 'err' : 'ok'}>
                          {age === null ? '—' : t('admin.queue.seconds', { n: age })}
                        </Chip>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}
