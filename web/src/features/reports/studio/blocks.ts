/**
 * blocks — блоки текста отчёта для студии: формы ответа и запросы.
 *
 * Блок — взгляд на значение тега Markdown, а не второе хранилище
 * (`packages/orchestrator/blocks.py`): правка блока пишет новую версию всего
 * значения тега (`POST …/reports/{run_id}/blocks/{tag_key}`), и откатывается
 * она той же историей версий, что правка поля руками.
 *
 * Маршрутов студии в `schema.d.ts` пока нет (его пересобирают после слияния),
 * поэтому запросы идут через тот же клиент `api` с локальными типами: тот же
 * CSRF, та же обработка 401 и та же форма ошибки (`unwrap`).
 */
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'

import { api, keys, unwrap } from '@/api'

export type BlockKind =
  'heading' | 'paragraph' | 'list' | 'table' | 'code' | 'image' | 'formula' | 'other'

export type BlockImage = { src: string; caption?: string; width?: number }

/** Блок: идентификатор стабилен, пока блок не меняли (номер и хеш содержимого). */
export type Block = {
  id: string
  kind: BlockKind
  /** Markdown-исходник блока. */
  text: string
  /** Уровень заголовка, 1–6. */
  level?: number
  image?: BlockImage
}

/** Тег Markdown отчёта и его текущее значение блоками. */
export type BlockTag = {
  key: string
  label: string
  type: string
  version: number | null
  source: string | null
  blocks: Block[]
}

export type BlocksBody = { tags: BlockTag[] }

export type BlockOp =
  | { op: 'replace'; block_id: string; text: string }
  | { op: 'insert_after'; block_id?: string | null; text: string }
  | { op: 'delete'; block_id: string }
  | { op: 'move'; block_id: string; after?: string | null }

/** Один блок в фокусе чата. */
export type BlockRef = { tagKey: string; blockId: string; text: string }

/**
 * Фокус чата: блок, который человек просит переписать агентом. Выделено
 * несколько — первый лежит в полях верхнего уровня (как раньше), а все по
 * порядку документа — в `blocks`.
 */
export type BlockFocus = BlockRef & { blocks?: BlockRef[] }

// Маршруты, которых ещё нет в `schema.d.ts`: тот же клиент без проверки путей.
type FetchResult = { data?: unknown; error?: unknown; response: Response }
type LooseClient = {
  GET: (path: string, init?: Record<string, unknown>) => Promise<FetchResult>
  POST: (path: string, init?: Record<string, unknown>) => Promise<FetchResult>
}
const loose = api as unknown as LooseClient

function base(projectId: string, runId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/reports/${encodeURIComponent(runId)}/blocks`
}

/** Ключ кэша блоков: под `projects.one`, чтобы сброс работы гасил и его. */
export function blocksKey(projectId: string, runId: string) {
  return ['projects', 'one', projectId, 'studioBlocks', runId] as const
}

export function useReportBlocks(projectId: string, runId: string): UseQueryResult<BlocksBody> {
  return useQuery({
    queryKey: blocksKey(projectId, runId),
    enabled: !!projectId && !!runId,
    queryFn: () => unwrap<BlocksBody>(loose.GET(base(projectId, runId))),
  })
}

/** Правка одного блока. После неё гаснут и блоки, и значения с историей тега. */
export function useBlockOp(projectId: string, runId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ tagKey, op }: { tagKey: string; op: BlockOp }) =>
      unwrap<BlockTag>(
        loose.POST(`${base(projectId, runId)}/${encodeURIComponent(tagKey)}`, { body: op }),
      ),
    onSuccess: (tag) => {
      qc.setQueryData<BlocksBody>(blocksKey(projectId, runId), (old) =>
        old ? { tags: old.tags.map((x) => (x.key === tag.key ? tag : x)) } : old,
      )
    },
    onSettled: (_data, _error, { tagKey }) => {
      void qc.invalidateQueries({ queryKey: blocksKey(projectId, runId) })
      void qc.invalidateQueries({ queryKey: keys.reports.tags(projectId, runId) })
      void qc.invalidateQueries({ queryKey: keys.reports.values(projectId, runId) })
      void qc.invalidateQueries({ queryKey: keys.reports.versions(projectId, runId, tagKey) })
    },
  })
}

/** Markdown картинки в синтаксисе студии: `![Подпись](asset:<id>){width=60}`. */
export function imageMarkdown(image: BlockImage): string {
  const caption = (image.caption ?? '').replace(/[[\]\n]/g, ' ').trim()
  const width = image.width ? `{width=${Math.round(image.width)}}` : ''
  return `![${caption}](${image.src})${width}`
}
