/**
 * StudioWidget — «Студия отчёта» на главной: последние отчёты с кнопкой
 * «Открыть в студии» и «Новый отчёт в студии».
 *
 * Студия — основной способ писать отчёт, а до неё было три экрана (работа →
 * отчёт → кнопка). Здесь — один клик. Отчёты из задания (`kind: live`) не
 * показываются: у них нет документа из блоков, и студии открывать нечего.
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { useCurrentWorkspace } from '@/api/hooks'
import { useT } from '@/i18n'
import { Button, EmptyState, ErrorState, Icon, Skeleton } from '@/ui'
import { canEditWorkspace } from '@/features/projects/data'
import { formatWhen, runTitle } from '@/features/projects/format'
import { useWorkspaceReports } from '@/features/reports/data'
import { NewStudioReportDialog, OpenInStudioButton } from '@/features/reports/StudioLaunch'

import { Widget } from './Widget'

const СКОЛЬКО = 5

export function StudioWidget() {
  const t = useT()
  const workspace = useCurrentWorkspace()
  const reports = useWorkspaceReports(workspace.data?.id)
  const [creating, setCreating] = useState(false)
  const canEdit = canEditWorkspace(workspace.data?.role)

  const последние = (reports.data ?? []).filter((r) => r.kind !== 'live').slice(0, СКОЛЬКО)

  const новый = canEdit ? (
    <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
      <Icon name="plus" size={16} />
      {t('studioLaunch.new')}
    </Button>
  ) : null

  return (
    <Widget
      title={
        <span className="inline-flex items-center gap-2">
          <Icon name="cards" size={16} className="text-accent" />
          {t('studioLaunch.title')}
        </span>
      }
      note={t('studioLaunch.note')}
      action={
        <div className="flex items-center gap-s2">
          <Button variant="ghost" size="sm" asChild>
            <Link to="/reports">{t('studioLaunch.all')}</Link>
          </Button>
          {новый}
        </div>
      }
      flush
    >
      {reports.isPending ? (
        <ul className="flex flex-col gap-s2 px-s4 pb-s4">
          {[0, 1, 2].map((i) => (
            <li key={i} className="flex items-center gap-s3">
              <Skeleton className="h-5 w-5 rounded-sm" />
              <Skeleton className="w-1/3" />
            </li>
          ))}
        </ul>
      ) : reports.isError ? (
        <div className="px-s4 pb-s4">
          <ErrorState error={reports.error} onRetry={() => void reports.refetch()} />
        </div>
      ) : последние.length === 0 ? (
        <EmptyState
          compact
          icon="cards"
          title={t('studioLaunch.empty')}
          text={t('studioLaunch.emptyHint')}
          action={новый}
        />
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {последние.map((r) => {
            const имя =
              r.name || runTitle(t, { module: 'reports', name: r.name, n: r.n }, r.project_name)
            return (
              <li
                key={r.id}
                className="flex min-w-0 items-center gap-s3 px-s4 py-s2 hover:bg-surface-2"
              >
                <Icon name="file" className="shrink-0 text-muted" />
                <Link
                  to={`/reports/${encodeURIComponent(r.project_id)}/${encodeURIComponent(r.id)}`}
                  className="flex min-w-0 flex-1 flex-col no-underline"
                >
                  <span className="truncate text-sm font-medium text-ink-strong">{имя}</span>
                  <span className="truncate text-xs text-muted">
                    {r.project_name} · {formatWhen(r.created_at)}
                  </span>
                </Link>
                <OpenInStudioButton projectId={r.project_id} runId={r.id} name={имя} />
              </li>
            )
          })}
        </ul>
      )}
      <NewStudioReportDialog
        open={creating}
        onOpenChange={setCreating}
        preferred={последние[0]?.project_id}
      />
    </Widget>
  )
}
