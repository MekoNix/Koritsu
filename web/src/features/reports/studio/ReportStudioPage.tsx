/**
 * ReportStudioPage — студия отчёта: `/reports/:projectId/:runId/studio`.
 *
 * Слева — разговор с агентом об этом отчёте (`ReportChat`), справа — сам
 * документ. По умолчанию это собранный PDF с блоками поверх страниц
 * (`PdfStudioView`): видно, что где лежит на листе. Вторым видом — документ
 * блоками (`BlockPreview`): заголовки, абзацы, списки, таблицы, картинки.
 * В обоих человек наводит на блок и переписывает его агентом, правит руками,
 * удаляет или вставляет новый ниже. Источник правды прежний — значения тегов
 * Markdown с историей версий; итоговые DOCX и PDF собирает тот же `hokoku`.
 *
 * Выделение блоков — общее для обоих видов: щелчок, Shift — диапазон,
 * Ctrl/⌘ — добавить или убрать, рамка мышью — несколько сразу. Выделено
 * несколько — над документом полоса: переписать все с агентом (в чат уходят
 * все блоки по порядку), удалить все, снять выделение.
 *
 * Чат — 40% ширины, документ — остальное: читают и правят документ, а чат —
 * то, чем правят. На узком окне колонки встают одна под другую.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'

import { isApiError } from '@/api'
import { useDocumentCrumb } from '@/app/shell/breadcrumbs'
import { useWidePage } from '@/app/shell/widePage'
import { useT } from '@/i18n'
import { cn } from '@/lib/cn'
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
import { artifactUrl, canEditWorkspace, useProject, useWorkspace } from '@/features/projects/data'
import { runTitle } from '@/features/projects/format'

import { useAddBodyTag, useProjectReports } from '../data'
import { useBuild } from '../useBuild'
import { BlockPreview } from './BlockPreview'
import { PdfStudioView } from './PdfStudioView'
import { ReportChat } from './ReportChat'
import {
  useBlockOp,
  useReportBlocks,
  type Block,
  type BlockFocus,
  type BlockOp,
  type BlockRef,
} from './blocks'
import { blockKey } from './pdfMatch'
import { useLastBuiltPdf } from './pdfSource'
import type { SelectMods } from './selection'
import { useRubberBand } from './useRubberBand'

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

  const lastPdf = useLastBuiltPdf(projectId, runId)

  const [view, setView] = useState<View>('pdf')
  const [focus, setFocus] = useState<BlockFocus | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [lastKey, setLastKey] = useState<string | null>(null)
  const anchor = useRef<string | null>(null)
  const docBox = useRef<HTMLElement>(null)

  // Свежесть PDF: счётчик правок текста и его значение на момент сборки.
  const [edits, setEdits] = useState(0)
  const [pdfAt, setPdfAt] = useState<{ artifact: string; edits: number } | null>(null)
  // Пока идёт новая сборка, на экране остаётся прежний PDF.
  const pdfArtifact = build.artifacts.pdf ?? lastPdf.data?.artifact
  useEffect(() => {
    if (pdfArtifact && pdfArtifact !== pdfAt?.artifact) setPdfAt({ artifact: pdfArtifact, edits })
  }, [pdfArtifact, pdfAt, edits])
  const stale = !!pdfAt && pdfAt.artifact === pdfArtifact && edits > pdfAt.edits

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
      op
        .mutateAsync({ tagKey, op: body })
        .then((r) => {
          setEdits((n) => n + 1)
          return r
        })
        .catch((e: unknown) => {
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
    setEdits((n) => n + 1)
    void refetchBlocks()
  }, [refetchBlocks])

  // ── выделение ──────────────────────────────────────────────────────────────
  const теги = useMemo(() => blocks.data?.tags ?? [], [blocks.data])
  const order = useMemo(() => {
    const out: (BlockRef & { index: number })[] = []
    for (const tag of теги)
      tag.blocks.forEach((b, index) =>
        out.push({ tagKey: tag.key, blockId: b.id, text: b.text, index }),
      )
    return out
  }, [теги])
  const orderIndex = useMemo(
    () => new Map(order.map((r, i) => [blockKey(r.tagKey, r.blockId), i])),
    [order],
  )
  // Блоки, которых больше нет (удалены, переписаны), из выделения выпадают.
  const selected = useMemo(
    () => new Set(picked.filter((k) => orderIndex.has(k))),
    [picked, orderIndex],
  )
  const выбранные = useMemo(
    () =>
      [...selected]
        .sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0))
        .map((k) => order[orderIndex.get(k) as number] as BlockRef & { index: number }),
    [selected, order, orderIndex],
  )

  const onSelect = useCallback(
    (key: string, mods: SelectMods) => {
      setLastKey(key)
      setPicked((was) => {
        if (mods.range && anchor.current && orderIndex.has(anchor.current)) {
          const a = orderIndex.get(anchor.current) as number
          const b = orderIndex.get(key) ?? a
          const range = order
            .slice(Math.min(a, b), Math.max(a, b) + 1)
            .map((r) => blockKey(r.tagKey, r.blockId))
          return mods.toggle ? [...new Set([...was, ...range])] : range
        }
        anchor.current = key
        if (mods.toggle) return was.includes(key) ? was.filter((k) => k !== key) : [...was, key]
        return [key]
      })
    },
    [order, orderIndex],
  )
  const onSelectMany = useCallback((keys: string[], additive: boolean) => {
    if (keys.length) {
      anchor.current = keys[0] ?? null
      setLastKey(keys[0] ?? null)
    }
    setPicked((was) => (additive ? [...new Set([...was, ...keys])] : keys))
  }, [])
  const clearSelection = useCallback(() => setPicked([]), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as Element | null
      if (e.key === 'Escape' && !el?.closest?.('input,textarea')) setPicked([])
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const rewriteSelected = () => {
    const [first] = выбранные
    if (!first) return
    const refs = выбранные.map(({ tagKey, blockId, text }) => ({ tagKey, blockId, text }))
    setFocus({ tagKey: first.tagKey, blockId: first.blockId, text: first.text, blocks: refs })
  }

  const [deleting, setDeleting] = useState(false)
  const deleteSelected = async () => {
    // С конца тега к началу: номер в идентификаторе блока у тех, что выше,
    // от удаления ниже не меняется.
    const сначала_нижние = [...выбранные].sort((a, b) =>
      a.tagKey === b.tagKey ? b.index - a.index : 0,
    )
    setDeleting(true)
    try {
      for (const r of сначала_нижние) await onOp(r.tagKey, { op: 'delete', block_id: r.blockId })
      setPicked([])
    } catch {
      // Тост уже показан в `onOp`; остальное выделение остаётся.
    } finally {
      setDeleting(false)
    }
  }

  // В «Документ» — к блоку, выбранному в PDF.
  useEffect(() => {
    if (view !== 'document' || !lastKey || !docBox.current) return
    for (const el of docBox.current.querySelectorAll<HTMLElement>('[data-select-key]')) {
      if (el.dataset.selectKey === lastKey) {
        el.scrollIntoView?.({ block: 'center' })
        break
      }
    }
    // Только при смене вида: щелчок по блоку в документе прокручивать не должен.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view])

  const docBand = useRubberBand(onSelectMany)

  if (project.isError) {
    const запрет = isApiError(project.error) && project.error.status === 403
    return запрет ? (
      <ForbiddenState />
    ) : (
      <ErrorState error={project.error} onRetry={() => project.refetch()} />
    )
  }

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
      <article
        ref={docBox}
        onPointerDown={docBand.onPointerDown}
        onClickCapture={docBand.onClickCapture}
        className="mx-auto flex w-full max-w-[760px] flex-col gap-s4 rounded-md border border-line bg-surface px-s6 py-s6 font-body text-md leading-relaxed text-ink shadow-sm"
      >
        {теги.map((tag) => (
          <BlockPreview
            key={tag.key}
            projectId={projectId}
            tag={tag}
            canEdit={canEdit}
            busy={op.isPending}
            focusId={focus?.tagKey === tag.key ? focus.blockId : null}
            showLabel={теги.length > 1}
            selected={selected}
            onSelect={onSelect}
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
              { value: 'pdf', label: t('studio.viewPdf'), icon: 'eye' },
              { value: 'document', label: t('studio.viewDocument'), icon: 'file' },
            ]}
          />
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-s3 lg:[grid-template-columns:minmax(320px,2fr)_3fr]">
        <section
          aria-label={t('studio.chat')}
          className="flex h-[min(78dvh,680px)] min-h-[420px] flex-col overflow-hidden rounded-md border border-line bg-surface lg:sticky lg:top-s3 lg:h-[calc(100vh-var(--topbar-h)-140px)]"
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
          className={cn(
            'flex min-h-[420px] min-w-0 flex-col gap-s2 rounded-md bg-surface-2 lg:h-[calc(100vh-var(--topbar-h)-140px)]',
            view === 'pdf' ? 'overflow-hidden' : 'overflow-auto p-s3',
          )}
        >
          {selected.size > 1 && (
            <div
              role="toolbar"
              aria-label={t('studio.selection.toolbar')}
              className="sticky top-0 z-30 flex flex-wrap items-center gap-s2 rounded-md border border-accent bg-surface px-s3 py-s1 shadow-sm"
            >
              <span className="text-sm font-semibold text-ink-strong">
                {t('studio.selection.count', { n: selected.size })}
              </span>
              <Button size="sm" variant="ghost" onClick={rewriteSelected}>
                <Icon name="agent" size={14} />
                {t('studio.block.rewrite')}
              </Button>
              {canEdit && (
                <Button
                  size="sm"
                  variant="ghost"
                  loading={deleting}
                  disabled={op.isPending}
                  onClick={() => void deleteSelected()}
                >
                  <Icon name="trash" size={14} />
                  {t('studio.block.delete')}
                </Button>
              )}
              <Button size="sm" variant="ghost" className="ml-auto" onClick={clearSelection}>
                <Icon name="close" size={14} />
                {t('studio.selection.clear')}
              </Button>
            </div>
          )}
          {view === 'pdf' && теги.length > 0 ? (
            <PdfStudioView
              projectId={projectId}
              tags={теги}
              pdfUrl={pdfArtifact ? artifactUrl(projectId, pdfArtifact, { inline: true }) : null}
              pdfDownloadUrl={pdfArtifact ? artifactUrl(projectId, pdfArtifact) : null}
              build={build}
              stale={stale}
              canEdit={canEdit}
              busy={op.isPending}
              selected={selected}
              focusKey={focus ? blockKey(focus.tagKey, focus.blockId) : null}
              initialReveal={lastKey}
              onSelect={onSelect}
              onSelectMany={onSelectMany}
              onClear={clearSelection}
              onRewrite={onRewrite}
              onOp={onOp}
            />
          ) : (
            <div className={cn(view === 'pdf' && 'overflow-auto p-s3')}>{документ}</div>
          )}
          {docBand.band}
        </section>
      </div>
    </div>
  )
}
