/**
 * ReportStudioPage — студия отчёта: `/reports/:projectId/:runId/studio`.
 *
 * Слева — разговор с агентом об этом отчёте (`ReportChat`), справа — сам
 * документ блоками (`BlockPreview`): заголовки, абзацы, списки, таблицы,
 * картинки. Человек наводит на блок и переписывает его агентом, правит руками,
 * удаляет или вставляет новый ниже. Источник правды прежний — значения тегов
 * Markdown с историей версий; итоговые DOCX и PDF собирает тот же `hokoku`, и
 * превью PDF здесь же, вкладкой справа.
 *
 * Чат — 40% ширины, документ — остальное: читают и правят документ, а чат —
 * то, чем правят. На узком окне колонки встают одна под другую.
 */
import { useCallback, useState } from 'react'
import { Link, useParams } from 'react-router-dom'

import { isApiError } from '@/api'
import { useDocumentCrumb } from '@/app/shell/breadcrumbs'
import { useWidePage } from '@/app/shell/widePage'
import { useT } from '@/i18n'
import {
  Button,
  EmptyState,
  ErrorState,
  ForbiddenState,
  Icon,
  Segmented,
  SkeletonLines,
  useToast,
} from '@/ui'
import { canEditWorkspace, useProject, useWorkspace } from '@/features/projects/data'
import { runTitle } from '@/features/projects/format'

import { PdfPreview } from '../PdfPreview'
import { useAddBodyTag, useProjectReports } from '../data'
import { useBuild } from '../useBuild'
import { BlockPreview } from './BlockPreview'
import { ReportChat } from './ReportChat'
import { useBlockOp, useReportBlocks, type Block, type BlockFocus, type BlockOp } from './blocks'

const ВЫСОТА = { minHeight: 'calc(100vh - var(--topbar-h) - 2 * var(--space-3) - 52px)' }

type View = 'document' | 'pdf'

export function ReportStudioPage() {
  const t = useT()
  const toast = useToast()
  const { projectId = '', runId = '' } = useParams()

  const project = useProject(projectId)
  const workspace = useWorkspace(project.data?.workspace_id)
  const reports = useProjectReports(projectId)
  const blocks = useReportBlocks(projectId, runId)
  const op = useBlockOp(projectId, runId)
  const build = useBuild(projectId, runId)
  const addBody = useAddBodyTag(projectId, runId)

  const [view, setView] = useState<View>('document')
  const [focus, setFocus] = useState<BlockFocus | null>(null)

  const отчёт = reports.data?.find((r) => r.id === runId)
  const заголовок = отчёт
    ? runTitle(t, { module: 'reports', name: отчёт.name, n: отчёт.n }, project.data?.name ?? '')
    : (project.data?.name ?? '')
  useDocumentCrumb(заголовок || project.data?.name)
  useWidePage()

  const canEdit = workspace.data ? canEditWorkspace(workspace.data.role) : true
  const reportLink = `/reports/${encodeURIComponent(projectId)}/${encodeURIComponent(runId)}`

  const onOp = useCallback(
    (tagKey: string, body: BlockOp) =>
      op.mutateAsync({ tagKey, op: body }).catch((e: unknown) => {
        if (isApiError(e) && e.code === 'block_stale') {
          toast.fail(e, t('studio.stale'))
        } else {
          toast.fail(e)
        }
        throw e
      }),
    [op, toast, t],
  )

  const onRewrite = useCallback((tagKey: string, block: Block) => {
    setFocus({ tagKey, blockId: block.id, text: block.text })
  }, [])

  const refetchBlocks = blocks.refetch
  const onDocumentChanged = useCallback(() => {
    void refetchBlocks()
  }, [refetchBlocks])

  if (project.isError) {
    const запрет = isApiError(project.error) && project.error.status === 403
    return запрет ? (
      <ForbiddenState />
    ) : (
      <ErrorState error={project.error} onRetry={() => project.refetch()} />
    )
  }

  const теги = blocks.data?.tags ?? []

  let документ
  if (blocks.isPending) {
    документ = <SkeletonLines count={12} />
  } else if (blocks.isError) {
    документ = <ErrorState error={blocks.error} onRetry={() => blocks.refetch()} />
  } else if (теги.length === 0) {
    документ = (
      <EmptyState
        icon="file"
        title={t('studio.noMarkdownTitle')}
        text={t('studio.noMarkdownText')}
        action={
          <div className="flex flex-wrap justify-center gap-s2">
            {canEdit && (
              <Button
                variant="primary"
                loading={addBody.isPending}
                onClick={() =>
                  addBody.mutate(undefined, {
                    onSuccess: () => void blocks.refetch(),
                    onError: (e) => toast.fail(e),
                  })
                }
              >
                <Icon name="edit" size={16} />
                {t('studio.addBody')}
              </Button>
            )}
            <Button variant="secondary" asChild>
              <Link to={reportLink}>{t('studio.toReport')}</Link>
            </Button>
          </div>
        }
      />
    )
  } else {
    документ = (
      <article className="mx-auto flex w-full max-w-[760px] flex-col gap-s4 rounded-md border border-line bg-surface px-s6 py-s6 font-body text-md leading-relaxed text-ink shadow-sm">
        {теги.map((tag) => (
          <BlockPreview
            key={tag.key}
            projectId={projectId}
            tag={tag}
            canEdit={canEdit}
            busy={op.isPending}
            focusId={focus?.tagKey === tag.key ? focus.blockId : null}
            showLabel={теги.length > 1}
            onRewrite={onRewrite}
            onOp={onOp}
          />
        ))}
      </article>
    )
  }

  return (
    <div className="flex flex-col gap-s3" style={ВЫСОТА}>
      <header className="flex flex-wrap items-center gap-s3">
        <Button variant="ghost" size="sm" iconOnly aria-label={t('studio.back')} asChild>
          <Link to={reportLink}>
            <Icon name="arrowLeft" size={16} />
          </Link>
        </Button>
        <div className="min-w-0">
          <h1 className="truncate font-display text-lg font-semibold text-ink-strong">
            {заголовок || t('studio.title')}
          </h1>
          <p className="text-xs text-muted">
            {t('studio.subtitle')}
            {!canEdit && ` · ${t('reports.work.readOnly')}`}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-s2">
          <Segmented<View>
            value={view}
            onChange={setView}
            label={t('studio.view')}
            size="sm"
            options={[
              { value: 'document', label: t('studio.viewDocument'), icon: 'file' },
              { value: 'pdf', label: t('studio.viewPdf'), icon: 'eye' },
            ]}
          />
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-s3 lg:[grid-template-columns:minmax(320px,2fr)_3fr]">
        <section
          aria-label={t('studio.chat')}
          className="flex min-h-[420px] flex-col overflow-hidden rounded-md border border-line bg-surface lg:h-[calc(100vh-var(--topbar-h)-140px)] lg:sticky lg:top-s3"
        >
          <ReportChat
            projectId={projectId}
            runId={runId}
            focus={focus}
            onClearFocus={() => setFocus(null)}
            onDocumentChanged={onDocumentChanged}
          />
        </section>

        <section
          aria-label={view === 'pdf' ? t('studio.viewPdf') : t('studio.viewDocument')}
          className="min-h-[420px] min-w-0 overflow-auto rounded-md bg-surface-2 p-s3 lg:h-[calc(100vh-var(--topbar-h)-140px)]"
        >
          {view === 'pdf' ? (
            <div className="h-full min-h-[600px] overflow-hidden rounded-md border border-line">
              <PdfPreview build={build} canBuild={canEdit} />
            </div>
          ) : (
            документ
          )}
        </section>
      </div>
    </div>
  )
}
