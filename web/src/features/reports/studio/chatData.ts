/**
 * chatData — запросы чата отчёта (`packages/api/chat/routes.py`).
 *
 * Маршруты новые, и в `api/schema.d.ts` их пока нет: схема пересобирается
 * после слияния. Поэтому вызов идёт тем же клиентом (`api`: cookie, CSRF, 401),
 * но без вывода типов по пути — формы ответов описаны здесь же, по службе.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, keys, unwrap } from '@/api'
import type { Job } from '@/api/hooks'
import type { ProposalDecision } from '@/features/agent/useAgentRun'

/** Выбранный блок в том виде, в каком его хранит служба. */
export type ChatFocusBlock = { tag: string; block?: string; text: string }
/** Фокус реплики: один блок (прежняя форма) или несколько (`blocks`). */
export type ChatFocus = ChatFocusBlock | { blocks: ChatFocusBlock[] }

/** Ход агента, как его докладывает задание (`result.trace`). */
export type ChatStep = { tool: string; ok: boolean; note: string }

/** Блоки фокуса одним списком, какая бы форма ни пришла. */
export function focusBlocks(focus: ChatFocus | null | undefined): ChatFocusBlock[] {
  if (!focus) return []
  if ('blocks' in focus && Array.isArray(focus.blocks)) return focus.blocks.filter((b) => b?.text)
  return 'text' in focus && focus.text ? [focus] : []
}

/** Реплика чата (`chat/routes.py: _карточка`). */
export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  focus: ChatFocus | null
  job_id: string | null
  /** `pending` — агент ещё отвечает; итог задания переносится при чтении. */
  status: 'pending' | 'done' | 'failed' | 'cancelled'
  result: {
    proposals?: unknown
    outcome?: string
    ok?: boolean
    steps?: number
    filled?: string[]
    /** Размышления модели — отдельно от ответа, показываются свёрнутыми. */
    reasoning?: string
    /** Ходы прогона: что агент делал, фразами для человека. */
    trace?: ChatStep[]
  } | null
  error: { code?: string; message?: string } | null
  decisions: Record<string, ProposalDecision>
  created_at: string | null
  /** Модель, которой ответил агент (у реплики человека — запрошенная или
   * пусто). Нет поля — служба старее выбора моделей. */
  model?: string | null
}

type SendBlock = { tag: string; block: string; text: string }

/** Блок, выбранный в студии (`BlockFocus`). */
export type ChatFocusInput = { tagKey: string; blockId: string; text: string }

/** Потолок текста выбранных блоков на одну реплику — тот же, что у службы
 * (`ФОКУС_МАКС`): блоки сверх него не уезжают, последний режется. */
export const FOCUS_MAX = 15_000

/** Фокус для службы: один блок прежней формой, несколько — `{ blocks }`. */
export function focusBody(blocks: ChatFocusInput[]): SendBody['focus'] {
  const out: SendBlock[] = []
  let total = 0
  for (const b of blocks) {
    const room = FOCUS_MAX - total
    if (room <= 0) break
    const text = b.text.slice(0, room)
    total += text.length
    out.push({ tag: b.tagKey, block: b.blockId, text })
  }
  if (out.length === 0) return null
  return out.length === 1 ? (out[0] as SendBlock) : { blocks: out.slice(0, 50) }
}

export type SendBody = {
  text: string
  endpoint: string
  /** Один блок (прежняя форма) или несколько: `{ blocks: [...] }`. */
  focus?: SendBlock | { blocks: SendBlock[] } | null
  /** Модель общего ключа (`modelsApi`); пусто — умолчание. На своём ключе
   * служба поле не читает, и его не шлют вовсе. */
  model?: string | null
}

type FetchResult = { data?: unknown; error?: unknown; response: Response }
type Init = { body?: unknown }
/** Клиент без вывода типов по пути — до пересборки схемы. */
const loose = api as unknown as {
  GET: (path: string, init?: Init) => Promise<FetchResult>
  POST: (path: string, init?: Init) => Promise<FetchResult>
  PATCH: (path: string, init?: Init) => Promise<FetchResult>
  DELETE: (path: string, init?: Init) => Promise<FetchResult>
}

const путь = (projectId: string, runId: string) =>
  `/api/projects/${encodeURIComponent(projectId)}/reports/${encodeURIComponent(runId)}/chat`

export const chatKey = (projectId: string, runId: string) =>
  [...keys.projects.one(projectId), 'reportChat', runId] as const

export function useReportChat(projectId: string, runId: string) {
  return useQuery({
    queryKey: chatKey(projectId, runId),
    enabled: !!projectId && !!runId,
    queryFn: async () =>
      (await unwrap<{ messages: ChatMessage[] }>(loose.GET(путь(projectId, runId)))).messages,
  })
}

export function useSendChat(projectId: string, runId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: SendBody) =>
      unwrap<{ user: ChatMessage; assistant: ChatMessage; job: Job }>(
        loose.POST(путь(projectId, runId), { body }),
      ),
    onSuccess: (ответ) => {
      qc.setQueryData<ChatMessage[]>(chatKey(projectId, runId), (было) => [
        ...(было ?? []),
        ответ.user,
        ответ.assistant,
      ])
      void qc.invalidateQueries({ queryKey: keys.jobs.all })
    },
  })
}

export function useSaveDecisions(projectId: string, runId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      messageId,
      decisions,
    }: {
      messageId: string
      decisions: Record<string, ProposalDecision | null>
    }) =>
      unwrap<ChatMessage>(
        loose.PATCH(`${путь(projectId, runId)}/${encodeURIComponent(messageId)}`, {
          body: { decisions },
        }),
      ),
    onSuccess: (m) =>
      qc.setQueryData<ChatMessage[]>(chatKey(projectId, runId), (было) =>
        (было ?? []).map((x) => (x.id === m.id ? m : x)),
      ),
  })
}

export function useClearChat(projectId: string, runId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => unwrap<unknown>(loose.DELETE(путь(projectId, runId))),
    onSuccess: () => qc.setQueryData<ChatMessage[]>(chatKey(projectId, runId), []),
  })
}
