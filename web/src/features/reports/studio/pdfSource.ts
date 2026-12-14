/**
 * pdfSource — какой PDF показать в студии, пока в этот раз ничего не собирали.
 *
 * Ссылки на последний собранный PDF у записи отчёта нет (там только картинка
 * первой страницы, `preview_artifact_id`). Зато есть свои задания: последнее
 * законченное задание `build` этого отчёта несёт артефакт PDF в результате.
 * Собирать заново на каждом входе в студию — платить за сборку (`price_build`)
 * за то, что уже лежит на томе.
 */
import { useQuery } from '@tanstack/react-query'

import { api } from '@/api'

import { BUILD, type BuildResult } from '../types'

type JobCard = {
  kind?: string
  payload?: { report?: unknown } | null
  result?: BuildResult | null
  finished_at?: string | null
}

export type LastPdf = { artifact: string; finishedAt: string | null }

export function useLastBuiltPdf(projectId: string, runId: string) {
  return useQuery({
    // Под `jobs`: постановка задания гасит этот ключ (`useEnqueueJob`).
    queryKey: ['jobs', 'list', 'lastBuildPdf', projectId, runId] as const,
    enabled: !!projectId && !!runId,
    staleTime: 60_000,
    queryFn: async (): Promise<LastPdf | null> => {
      const { data } = await api.GET('/api/jobs', {
        params: { query: { project_id: projectId, status: 'done', limit: 100 } },
      })
      const jobs = ((data as { jobs?: JobCard[] } | undefined)?.jobs ?? []) as JobCard[]
      for (const job of jobs) {
        if (job.kind !== BUILD || job.payload?.report !== runId) continue
        const pdf = (job.result?.artifacts as { pdf?: unknown } | undefined)?.pdf
        if (typeof pdf === 'string' && pdf)
          return { artifact: pdf, finishedAt: job.finished_at ?? null }
      }
      return null
    },
  })
}
