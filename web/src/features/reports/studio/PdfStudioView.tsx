/**
 * PdfStudioView — собранный PDF отчёта с блоками студии поверх страниц.
 *
 * Страницы рисует pdf.js в `<canvas>` (`pdfDoc.ts`, ленивый кусок), а поверх
 * лежат прямоугольники блоков: где какой блок, ищется по тексту страниц
 * (`pdfMatch.ts`). Навёл — блок подсвечен и над ним та же панель, что в
 * документе блоками: «Переписать с агентом», «Править», «Вставить ниже»,
 * «Удалить». Щелчок выделяет, Shift — диапазон, Ctrl/⌘ — добавить; рамкой
 * мышью — несколько сразу. Выделение общее с видом «Документ» и со списком
 * блоков сбоку: выбрал в списке — PDF прокручен к блоку, и наоборот.
 *
 * Блоки, которых в PDF не нашлось (формула, правка после сборки, текст, сильно
 * изменённый шаблоном), отмечены в списке «не найден в PDF» — их правят в виде
 * «Документ».
 *
 * PDF — снимок на момент сборки: правка блока его не меняет. После правки
 * вверху «PDF устарел» и кнопка «Обновить PDF» — та же сборка, что на экране
 * отчёта (`useBuild`), и та же цена.
 *
 * Текст PDF в страницу не вставляется никак: строки нужны только ради
 * координат, а подписи списка берутся из Markdown блоков и показываются
 * текстом React.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react'

import { errorText } from '@/api'
import { useT } from '@/i18n'
import { cn } from '@/lib/cn'
import { Button, EmptyState, Icon, Spinner } from '@/ui'

import type { BuildState } from '../useBuild'
import { BlockActions, Editor, InsertBelow } from './BlockPreview'
import type { Block, BlockOp, BlockTag } from './blocks'
import type { PdfHandle } from './pdfDoc'
import { blockKey, blockPlainText, matchBlocks, type PageRect } from './pdfMatch'
import { isPlainClick, selectMods, type SelectMods } from './selection'
import { useRubberBand } from './useRubberBand'

type Loaded =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; handle: PdfHandle }
  | { status: 'error'; message: string }

type Placed = { key: string; rect: PageRect; first: boolean; last: boolean }

type Editing = { key: string; mode: 'edit' | 'insert' } | null

const ЗАПАС = 0.004

/** Одна страница: холст рисуется, когда страница близко к окну. */
function PdfPage({
  handle,
  index,
  width,
  children,
}: {
  handle: PdfHandle
  index: number
  width: number
  children: ReactNode
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined')
  const size = handle.layout.pages[index] ?? { width: 595, height: 842 }

  useEffect(() => {
    if (near || !wrap.current) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true)
      },
      { rootMargin: '800px 0px' },
    )
    io.observe(wrap.current)
    return () => io.disconnect()
  }, [near])

  useEffect(() => {
    if (!near || width <= 0 || !canvas.current) return
    const el = canvas.current
    let job: ReturnType<PdfHandle['render']> | null = null
    const timer = setTimeout(() => {
      job = handle.render(index, el, width)
      job.promise.catch(() => undefined)
    }, 80)
    return () => {
      clearTimeout(timer)
      job?.cancel()
    }
  }, [near, width, handle, index])

  return (
    <div
      ref={wrap}
      className="relative mx-auto bg-white shadow-md"
      style={{ width, height: (width * size.height) / size.width }}
    >
      <canvas ref={canvas} aria-hidden className="absolute inset-0 h-full w-full" />
      {children}
    </div>
  )
}

function percent(v: number): string {
  return `${(v * 100).toFixed(3)}%`
}

export function PdfStudioView({
  projectId,
  tags,
  pdfUrl,
  pdfDownloadUrl,
  build,
  stale,
  canEdit,
  busy,
  selected,
  focusKey,
  initialReveal,
  onSelect,
  onSelectMany,
  onClear,
  onRewrite,
  onOp,
}: {
  projectId: string
  tags: BlockTag[]
  /** Адрес PDF для показа (`?inline=1`); `null` — показывать нечего. */
  pdfUrl: string | null
  pdfDownloadUrl: string | null
  build: BuildState
  /** PDF собран раньше последней правки текста. */
  stale: boolean
  canEdit: boolean
  busy: boolean
  selected: ReadonlySet<string>
  /** Блок в фокусе чата. */
  focusKey: string | null
  /** Куда прокрутить, когда страницы готовы: последний выбранный блок. */
  initialReveal: string | null
  onSelect: (key: string, mods: SelectMods) => void
  onSelectMany: (keys: string[], additive: boolean) => void
  onClear: () => void
  onRewrite: (tagKey: string, block: Block) => void
  onOp: (tagKey: string, op: BlockOp) => Promise<unknown>
}) {
  const t = useT()
  const [loaded, setLoaded] = useState<Loaded>({ status: 'idle' })
  const [width, setWidth] = useState(0)
  const [hovered, setHovered] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing>(null)
  const [listOpen, setListOpen] = useState(false)
  const pagesBox = useRef<HTMLDivElement>(null)
  const listBox = useRef<HTMLDivElement>(null)
  const revealed = useRef(false)

  // Открыть PDF. Новый адрес — новый документ; прежний закрывается.
  useEffect(() => {
    if (!pdfUrl) {
      setLoaded({ status: 'idle' })
      return
    }
    let alive = true
    let handle: PdfHandle | null = null
    setLoaded({ status: 'loading' })
    import('./pdfDoc')
      .then((m) => m.openPdf(pdfUrl))
      .then((h) => {
        handle = h
        if (alive) setLoaded({ status: 'ready', handle: h })
        else h.destroy()
      })
      .catch((e: unknown) => {
        if (alive) setLoaded({ status: 'error', message: errorText(e) })
      })
    return () => {
      alive = false
      handle?.destroy()
    }
  }, [pdfUrl])

  // Ширина страниц — по колонке, но не шире листа на большом экране.
  useEffect(() => {
    const el = pagesBox.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      setWidth(Math.max(240, Math.min(el.clientWidth - 24, 920)))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [loaded.status])

  const handle = loaded.status === 'ready' ? loaded.handle : null
  const match = useMemo(() => (handle ? matchBlocks(tags, handle.layout) : null), [handle, tags])

  const byKey = useMemo(() => {
    const m = new Map<string, { tagKey: string; block: Block }>()
    for (const tag of tags)
      for (const b of tag.blocks) m.set(blockKey(tag.key, b.id), { tagKey: tag.key, block: b })
    return m
  }, [tags])

  const perPage = useMemo(() => {
    const pages = new Map<number, Placed[]>()
    if (!match) return pages
    for (const [key, place] of match.found) {
      place.rects.forEach((rect, i) => {
        const list = pages.get(rect.page) ?? []
        list.push({ key, rect, first: i === 0, last: i === place.rects.length - 1 })
        pages.set(rect.page, list)
      })
    }
    return pages
  }, [match])

  const missing = useMemo(() => new Set(match?.missing ?? []), [match])

  const scrollTo = useCallback(
    (box: HTMLElement | null, attr: string, key: string, block: ScrollLogicalPosition) => {
      if (!box) return
      for (const el of box.querySelectorAll<HTMLElement>(`[${attr}]`)) {
        if (el.getAttribute(attr) === key) {
          el.scrollIntoView?.({ block, behavior: 'smooth' })
          return
        }
      }
    },
    [],
  )

  // Один раз, когда страницы готовы: к блоку, выбранному в другом виде.
  useEffect(() => {
    if (!match || revealed.current || !initialReveal || width <= 0) return
    revealed.current = true
    requestAnimationFrame(() => scrollTo(pagesBox.current, 'data-pdf-key', initialReveal, 'center'))
  }, [match, initialReveal, width, scrollTo])

  const band = useRubberBand(onSelectMany)

  const run = (tagKey: string, op: BlockOp) =>
    onOp(tagKey, op)
      .then(() => setEditing(null))
      .catch(() => undefined)

  const onPick = (key: string, e: MouseEvent) => {
    onSelect(key, selectMods(e))
  }

  const single = selected.size === 1 ? [...selected][0] : null

  // ── шапка ─────────────────────────────────────────────────────────────────
  const шапка = (
    <div className="flex flex-wrap items-center gap-s2 border-b border-line bg-surface px-s3 py-s2">
      <Button
        variant={stale || !pdfUrl ? 'primary' : 'secondary'}
        size="sm"
        disabled={!canEdit || build.running}
        onClick={build.start}
      >
        {build.running ? <Spinner size={14} /> : <Icon name="refresh" size={14} />}
        {pdfUrl ? t('studio.pdf.refresh') : t('studio.pdf.build')}
      </Button>
      <span className="min-w-0 text-xs text-muted">
        {build.running ? (
          t('studio.pdf.building')
        ) : build.error ? (
          <span className="text-err">{build.error}</span>
        ) : stale ? (
          t('studio.pdf.stale')
        ) : match ? (
          t('studio.pdf.matched', { found: match.found.size, total: byKey.size })
        ) : (
          ''
        )}
      </span>
      <span className="ml-auto flex items-center gap-s2">
        {match && (
          <Button
            variant={listOpen ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={listOpen}
            onClick={() => setListOpen((v) => !v)}
          >
            <Icon name="menu" size={14} />
            {t('studio.pdf.list')}
            {missing.size > 0 && (
              <span className="rounded-sm bg-warn-bg px-1 text-xs text-ink">
                {t('studio.pdf.missingCount', { n: missing.size })}
              </span>
            )}
          </Button>
        )}
        {build.docxUrl && (
          <Button variant="ghost" size="sm" asChild>
            <a href={build.docxUrl} download>
              {t('reports.pdf.downloadDocx')}
            </a>
          </Button>
        )}
        {pdfDownloadUrl && (
          <Button variant="ghost" size="sm" asChild>
            <a href={pdfDownloadUrl} download>
              {t('reports.pdf.downloadPdf')}
            </a>
          </Button>
        )}
      </span>
    </div>
  )

  // ── тело ──────────────────────────────────────────────────────────────────
  let тело: ReactNode
  if (!pdfUrl) {
    тело = build.running ? (
      <div className="flex h-full min-h-[320px] flex-col items-center justify-center gap-s3 text-sm text-muted">
        <Spinner size={28} />
        {t('studio.pdf.building')}
      </div>
    ) : (
      <EmptyState
        icon="file"
        title={t('studio.pdf.emptyTitle')}
        text={t('studio.pdf.emptyText')}
        action={
          <Button variant="primary" size="sm" onClick={build.start} disabled={!canEdit}>
            {t('studio.pdf.build')}
          </Button>
        }
      />
    )
  } else if (loaded.status === 'error') {
    тело = (
      <div className="flex min-h-[320px] flex-col items-center justify-center gap-s3 p-s5 text-center">
        <Icon name="error" size={32} className="text-err" />
        <p className="max-w-[48ch] text-sm text-ink">
          {t('studio.pdf.openFailed')} {loaded.message}
        </p>
        <Button variant="secondary" size="sm" asChild>
          <a href={pdfUrl} target="_blank" rel="noreferrer noopener">
            {t('studio.pdf.openTab')}
          </a>
        </Button>
      </div>
    )
  } else if (!handle) {
    тело = (
      <div className="flex min-h-[320px] flex-col items-center justify-center gap-s3 text-sm text-muted">
        <Spinner size={28} />
        {t('studio.pdf.opening')}
      </div>
    )
  } else {
    const editBlock = editing ? byKey.get(editing.key) : undefined
    тело = (
      <div
        className="flex min-h-0 flex-1"
        onPointerDown={band.onPointerDown}
        onClickCapture={band.onClickCapture}
      >
        {listOpen && (
          <nav
            ref={listBox}
            aria-label={t('studio.pdf.list')}
            className="w-64 shrink-0 select-none overflow-auto border-r border-line bg-surface py-s2 text-sm"
          >
            {tags.map((tag) => (
              <div key={tag.key}>
                {tags.length > 1 && (
                  <p className="px-s3 pb-1 pt-s2 font-mono text-xs text-muted">{`{{${tag.key}}}`}</p>
                )}
                <ul>
                  {tag.blocks.map((b) => {
                    const key = blockKey(tag.key, b.id)
                    const текст =
                      blockPlainText(b).trim() ||
                      (b.kind === 'image' ? t('studio.pdf.image') : b.text)
                    const нет = missing.has(key)
                    return (
                      <li key={b.id}>
                        <button
                          type="button"
                          data-select-key={key}
                          data-list-key={key}
                          aria-pressed={selected.has(key)}
                          className={cn(
                            'flex w-full flex-col items-start gap-0.5 px-s3 py-1 text-left hover:bg-surface-2',
                            selected.has(key) && 'bg-accent-bg',
                            hovered === key && 'bg-surface-2',
                          )}
                          onMouseEnter={() => setHovered(key)}
                          onMouseLeave={() => setHovered((h) => (h === key ? null : h))}
                          onClick={(e) => {
                            onSelect(key, selectMods(e))
                            if (!нет) scrollTo(pagesBox.current, 'data-pdf-key', key, 'center')
                          }}
                        >
                          <span
                            className={cn(
                              'line-clamp-2 w-full',
                              b.kind === 'heading' ? 'font-semibold text-ink-strong' : 'text-ink',
                              нет && 'text-muted',
                            )}
                          >
                            {текст}
                          </span>
                          {нет && (
                            <span className="text-xs text-warn">{t('studio.pdf.missing')}</span>
                          )}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </nav>
        )}
        <div
          ref={pagesBox}
          className="flex min-w-0 flex-1 select-none flex-col items-center gap-s4 overflow-auto bg-surface-2 py-s4"
          onClick={(e) => {
            if (e.target === e.currentTarget || (e.target as Element).tagName === 'CANVAS')
              onClear()
          }}
        >
          {width > 0 &&
            handle.layout.pages.map((_, index) => (
              <PdfPage key={index} handle={handle} index={index} width={width}>
                {(perPage.get(index) ?? []).map(({ key, rect, first, last }) => {
                  const it = byKey.get(key)
                  if (!it) return null
                  const isHover = hovered === key
                  const isSel = selected.has(key)
                  const showBar =
                    canEdit &&
                    first &&
                    !editing &&
                    (isHover || (hovered === null && single === key))
                  return (
                    <div
                      key={`${key}:${rect.page}`}
                      data-pdf-key={key}
                      data-select-key={key}
                      role="button"
                      tabIndex={first ? 0 : -1}
                      aria-label={blockPlainText(it.block).slice(0, 80) || it.block.kind}
                      aria-pressed={isSel}
                      className={cn(
                        'absolute cursor-pointer rounded-sm outline-none transition-colors',
                        'focus-visible:ring-2 focus-visible:ring-accent',
                        isHover &&
                          'bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] ring-1 ring-accent',
                        isSel &&
                          'bg-[color-mix(in_srgb,var(--accent)_16%,transparent)] ring-2 ring-accent',
                        focusKey === key && 'ring-2 ring-agent',
                      )}
                      style={{
                        left: percent(rect.x - ЗАПАС),
                        top: percent(rect.y - ЗАПАС),
                        width: percent(rect.w + 2 * ЗАПАС),
                        height: percent(rect.h + 2 * ЗАПАС),
                      }}
                      onMouseEnter={() => setHovered(key)}
                      onMouseLeave={() => setHovered((h) => (h === key ? null : h))}
                      onClick={(e) => {
                        if (!isPlainClick(e.target)) return
                        e.stopPropagation()
                        onPick(key, e)
                        if (listOpen) scrollTo(listBox.current, 'data-list-key', key, 'nearest')
                      }}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          onSelect(key, selectMods(e))
                        }
                      }}
                    >
                      {showBar && (
                        <BlockActions
                          busy={busy}
                          className="absolute -top-4 right-0 z-20"
                          onRewrite={() => onRewrite(it.tagKey, it.block)}
                          onEdit={() => setEditing({ key, mode: 'edit' })}
                          onInsert={() => setEditing({ key, mode: 'insert' })}
                          onDelete={() =>
                            void run(it.tagKey, { op: 'delete', block_id: it.block.id })
                          }
                        />
                      )}
                      {last && editing?.key === key && editBlock && (
                        <div
                          data-no-band
                          className="absolute left-0 top-full z-30 mt-1 w-[min(640px,92vw)] max-w-[calc(100vw-2rem)] cursor-auto select-text rounded-md bg-surface shadow-lg"
                          style={{ minWidth: 'min(100%, 420px)' }}
                          onClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => e.stopPropagation()}
                        >
                          {editing.mode === 'edit' ? (
                            <Editor
                              initial={editBlock.block.text}
                              busy={busy}
                              onCancel={() => setEditing(null)}
                              onSave={(text) =>
                                void run(editBlock.tagKey, {
                                  op: 'replace',
                                  block_id: editBlock.block.id,
                                  text,
                                })
                              }
                            />
                          ) : (
                            <div className="p-s2">
                              <InsertBelow
                                projectId={projectId}
                                busy={busy}
                                onCancel={() => setEditing(null)}
                                onInsert={(text) =>
                                  void run(editBlock.tagKey, {
                                    op: 'insert_after',
                                    block_id: editBlock.block.id,
                                    text,
                                  })
                                }
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </PdfPage>
            ))}
        </div>
        {band.band}
      </div>
    )
  }

  return (
    <div className="flex min-h-[600px] flex-1 flex-col overflow-hidden rounded-md border border-line bg-surface-2">
      {шапка}
      {тело}
      {build.unfilled.length > 0 && (
        <p className="border-t border-line bg-warn-bg px-s3 py-s2 text-xs text-ink">
          {t('reports.pdf.unfilled', {
            n: build.unfilled.length,
            keys: build.unfilled.slice(0, 5).join(', '),
          })}
        </p>
      )}
    </div>
  )
}
