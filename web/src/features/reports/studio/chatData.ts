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

/** Реплика чата (`chat/routes.py: _карточка`). */
export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  focus: { tag: string; block?: string; text: string } | null
  job_id: string | null
  /** `pending` — агент ещё отвечает; итог задания переносится при чтении. */
  status: 'pending' | 'done' | 'failed' | 'cancelled'
  result: {
    proposals?: unknown
    outcome?: string
    ok?: boolean
    steps?: number
    filled?: string[]
  } | null
  error: { code?: string; message?: string } | null
  decisions: Record<string, ProposalDecision>
  created_at: string | null
}

export type SendBody = {
  text: string
  endpoint: string
  focus?: { tag: string; block: string; text: string } | null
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
