/**
 * Картинки отчёта: загрузка в проект и адрес для показа.
 *
 * Служба: `POST /api/projects/{id}/assets` (multipart `file`) отвечает
 * `{ id, src: "asset:<id>", width, height, bytes }`; `GET …/assets/{id}` отдаёт
 * PNG или JPEG (`packages/api/assets`). В markdown картинка — абзац
 * `![Подпись](asset:<id>){width=60}`, ширина в процентах ширины текста.
 *
 * Путей нет в `schema.d.ts` до перегенерации, поэтому клиент зовётся через
 * нетипизированную обёртку с локальными типами — тот же `api`, с CSRF.
 */
import { api, unwrap } from '@/api/client'
import { withBase } from '@/lib/basePath'

export const ASSET_PREFIX = 'asset:'

/** Потолок файла, как в службе (`assets.service.ПРЕДЕЛ_БАЙТ`). */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024

/** Что принимает служба (SVG — нет). */
export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/bmp,image/tiff'

export const DEFAULT_IMAGE_WIDTH = 80

export type AssetCard = { id: string; src: string; width: number; height: number; bytes: number }

type FetchResult = { data?: unknown; error?: unknown; response: Response }
type UntypedPost = {
  POST: (
    path: string,
    init: {
      params: { path: Record<string, string> }
      body: unknown
      bodySerializer: () => FormData
    },
  ) => Promise<FetchResult>
}

/** Идентификатор из `asset:<id>`; `null` — это не картинка проекта. */
export function assetId(src: string): string | null {
  if (!src.startsWith(ASSET_PREFIX)) return null
  const id = src.slice(ASSET_PREFIX.length)
  return /^[0-9a-f]{8,64}$/.test(id) ? id : null
}

/** Адрес для `<img src>`. Не `asset:` — пусто: чужие адреса не показываем. */
export function assetUrl(projectId: string, src: string): string {
  const id = assetId(src)
  if (!id) return ''
  return withBase(`/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(id)}`)
}

/** Загрузить картинку в проект → `{ src: "asset:<id>" }`. Бросает `ApiError`. */
export async function uploadAsset(projectId: string, file: File): Promise<{ src: string }> {
  const форма = new FormData()
  форма.append('file', file, file.name || 'image')
  const card = await unwrap<AssetCard>(
    (api as unknown as UntypedPost).POST('/api/projects/{project_id}/assets', {
      params: { path: { project_id: projectId } },
      body: {},
      bodySerializer: () => форма,
    }),
  )
  return { src: card.src }
}

/** Подпись в `![…]`: без переводов строк и без `]`, который закрыл бы скобку. */
export function cleanCaption(caption: string): string {
  return caption
    .replace(/[\r\n]+/g, ' ')
    .replace(/[[\]]/g, '')
    .trim()
}

/** Абзац markdown с картинкой — ровно та форма, которую понимает сборка. */
export function imageMarkdown(next: { src: string; caption?: string; width?: number }): string {
  const w =
    next.width === undefined ? '' : `{width=${Math.round(Math.min(100, Math.max(10, next.width)))}}`
  return `![${cleanCaption(next.caption ?? '')}](${next.src})${w}`
}

/** Картинки из буфера обмена или перетаскивания. */
export function imageFiles(list: FileList | DataTransferItemList | null | undefined): File[] {
  if (!list) return []
  const out: File[] = []
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    const file = item instanceof File ? item : item?.kind === 'file' ? item.getAsFile() : null
    if (file && file.type.startsWith('image/') && file.type !== 'image/svg+xml') out.push(file)
  }
  return out
}
