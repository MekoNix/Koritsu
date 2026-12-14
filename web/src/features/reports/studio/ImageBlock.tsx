/**
 * Рисунок в студии отчёта: показ, подпись, ширина, замена и удаление.
 *
 * Источник правды — абзац markdown `![Подпись](asset:<id>){width=60}`; блок
 * только показывает его и отдаёт наверх новое `{src, caption, width}` через
 * `onChange` — собрать из него markdown может `imageMarkdown` из `assets.ts`.
 *
 * `InsertImageButton` — «вставить рисунок»: выбор файла, перетаскивание и
 * вставка из буфера (на фокусе зоны). Наверх уходит готовый абзац markdown.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type JSX,
} from 'react'

import { useT } from '@/i18n'
import { Button, Icon, Spinner, useToast } from '@/ui'

import {
  DEFAULT_IMAGE_WIDTH,
  IMAGE_ACCEPT,
  MAX_IMAGE_BYTES,
  assetUrl,
  cleanCaption,
  imageFiles,
  imageMarkdown,
  uploadAsset,
} from './assets'

type ImageValue = { src: string; caption?: string; width?: number }

/** Загрузка с проверкой размера и понятными отказами; `null` — не вышло. */
function useUpload(projectId: string) {
  const t = useT()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const upload = useCallback(
    async (file: File): Promise<string | null> => {
      if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
        toast.error(t('studioImages.notImage'), t('studioImages.notImageText'))
        return null
      }
      if (file.size > MAX_IMAGE_BYTES) {
        toast.error(t('studioImages.tooLarge'), t('studioImages.tooLargeText'))
        return null
      }
      setBusy(true)
      try {
        return (await uploadAsset(projectId, file)).src
      } catch (беда) {
        toast.fail(беда, t('studioImages.uploadFailed'))
        return null
      } finally {
        setBusy(false)
      }
    },
    [projectId, t, toast],
  )
  return { upload, busy }
}

function clampWidth(w: number | undefined): number {
  if (w === undefined || !Number.isFinite(w)) return DEFAULT_IMAGE_WIDTH
  return Math.round(Math.min(100, Math.max(10, w)))
}

export function ImageBlock(props: {
  projectId: string
  src: string
  caption?: string
  width?: number
  editable?: boolean
  onChange?: (next: { src: string; caption?: string; width?: number }) => void
  onDelete?: () => void
}): JSX.Element {
  const { projectId, src, caption = '', width, editable = false, onChange, onDelete } = props
  const t = useT()
  const { upload, busy } = useUpload(projectId)
  const fileRef = useRef<HTMLInputElement>(null)
  const [draftCaption, setDraftCaption] = useState(caption)
  const [draftWidth, setDraftWidth] = useState(clampWidth(width))
  const [broken, setBroken] = useState(false)

  // Пришло новое значение сверху (принятая правка, другой блок) — показать его.
  useEffect(() => setDraftCaption(caption), [caption])
  useEffect(() => setDraftWidth(clampWidth(width)), [width])
  useEffect(() => setBroken(false), [src])

  const current = (): ImageValue => ({ src, caption, width: clampWidth(width) })

  const commitCaption = () => {
    const next = cleanCaption(draftCaption)
    if (next !== caption) onChange?.({ ...current(), caption: next })
  }
  const commitWidth = () => {
    if (draftWidth !== clampWidth(width)) onChange?.({ ...current(), width: draftWidth })
  }
  const replace = async (file: File | undefined) => {
    if (!file) return
    const next = await upload(file)
    if (next) onChange?.({ ...current(), src: next })
  }

  const url = assetUrl(projectId, src)
  const shown = editable ? draftWidth : clampWidth(width)
  const подпись = editable ? draftCaption : caption

  return (
    <figure className="group my-2 flex flex-col items-center gap-2">
      <div className="flex w-full justify-center" style={{ width: '100%' }}>
        {url && !broken ? (
          <img
            src={url}
            alt={подпись ? t('studioImages.alt', { caption: подпись }) : t('studioImages.altEmpty')}
            style={{ width: `${shown}%` }}
            className="h-auto max-w-full rounded-sm border border-line bg-surface"
            loading="lazy"
            draggable={false}
            onError={() => setBroken(true)}
          />
        ) : (
          <div
            className="flex min-h-[80px] items-center justify-center gap-2 rounded-sm border border-dashed border-line-strong text-sm text-muted"
            style={{ width: `${shown}%` }}
          >
            <Icon name="warning" size={16} />
            {t('studioImages.broken')}
          </div>
        )}
      </div>

      {editable ? (
        <figcaption className="flex w-full flex-col gap-2 text-sm">
          <label className="flex items-center gap-2">
            <span className="shrink-0 text-muted">{t('studioImages.figure')} —</span>
            <input
              type="text"
              value={draftCaption}
              placeholder={t('studioImages.captionPlaceholder')}
              aria-label={t('studioImages.caption')}
              maxLength={300}
              onChange={(e) => setDraftCaption(e.target.value)}
              onBlur={commitCaption}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  commitCaption()
                } else if (e.key === 'Escape') {
                  setDraftCaption(caption)
                }
              }}
              className="min-w-0 flex-1 rounded-sm border border-line bg-surface px-2 py-1 text-ink"
            />
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex flex-1 items-center gap-2">
              <span className="shrink-0 text-muted">{t('studioImages.width')}</span>
              <input
                type="range"
                min={10}
                max={100}
                step={5}
                value={draftWidth}
                aria-label={t('studioImages.width')}
                onChange={(e) => setDraftWidth(clampWidth(Number(e.target.value)))}
                onPointerUp={commitWidth}
                onKeyUp={commitWidth}
                onBlur={commitWidth}
                className="min-w-[120px] flex-1"
              />
              <span className="w-10 text-right tabular-nums text-muted">
                {t('studioImages.widthValue', { n: draftWidth })}
              </span>
            </label>
            <input
              ref={fileRef}
              type="file"
              accept={IMAGE_ACCEPT}
              hidden
              onChange={(e) => {
                void replace(e.target.files?.[0])
                e.target.value = ''
              }}
            />
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              {busy ? <Spinner size={14} /> : <Icon name="upload" size={14} />}
              {busy ? t('studioImages.uploading') : t('studioImages.replace')}
            </Button>
            {onDelete && (
              <Button
                size="sm"
                variant="ghost"
                onClick={onDelete}
                aria-label={t('studioImages.delete')}
                title={t('studioImages.delete')}
              >
                <Icon name="trash" size={14} />
              </Button>
            )}
          </div>
        </figcaption>
      ) : (
        <figcaption className="text-center text-sm text-muted">
          {t('studioImages.figure')}
          {caption ? ` — ${caption}` : ''}
        </figcaption>
      )}
    </figure>
  )
}

export function InsertImageButton(props: {
  projectId: string
  onInserted: (markdown: string) => void
}): JSX.Element {
  const { projectId, onInserted } = props
  const t = useT()
  const { upload, busy } = useUpload(projectId)
  const fileRef = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)

  const take = async (files: File[]) => {
    for (const file of files) {
      const src = await upload(file)
      if (!src) return
      onInserted(imageMarkdown({ src, caption: '', width: DEFAULT_IMAGE_WIDTH }))
    }
  }

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setOver(false)
    if (busy) return
    const files = imageFiles(e.dataTransfer.files)
    const first = e.dataTransfer.files[0]
    if (files.length) void take(files)
    else if (first) void upload(first) // покажет отказ «это не картинка»
  }
  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const files = imageFiles(e.clipboardData.items)
    if (!files.length || busy) return
    e.preventDefault()
    void take(files)
  }

  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={t('studioImages.insert')}
      onPaste={onPaste}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes('Files')) {
          e.preventDefault()
          setOver(true)
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
      className={[
        'flex flex-wrap items-center gap-2 rounded-md border border-dashed px-3 py-2 text-sm outline-none',
        'focus-visible:border-accent',
        over ? 'border-accent bg-surface-2' : 'border-line',
      ].join(' ')}
    >
      <input
        ref={fileRef}
        type="file"
        accept={IMAGE_ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          void take(imageFiles(e.target.files))
          e.target.value = ''
        }}
      />
      <Button
        size="sm"
        variant="secondary"
        disabled={busy}
        onClick={() => fileRef.current?.click()}
      >
        {busy ? <Spinner size={14} /> : <Icon name="plus" size={14} />}
        {busy ? t('studioImages.uploading') : t('studioImages.insert')}
      </Button>
      <span className="text-muted">
        {over ? t('studioImages.dropHere') : t('studioImages.insertHint')}
      </span>
    </div>
  )
}
