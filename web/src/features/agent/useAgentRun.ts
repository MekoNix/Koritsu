/**
 * useAgentRun — один прогон агента от постановки до итога.
 *
 * Отдельно от компонента, потому что это состояние переживает закрытие панели:
 * панель монтирована всегда (`AgentPanel` рисует пустоту, пока закрыта), и
 * прогон, начатый и спрятанный, продолжает идти, а поток — приходить. Если бы
 * состояние жило в разметке панели, «закрыл окно — работа продолжается» из
 * макета работало бы только на словах.
 *
 * Что здесь есть и чего нет:
 *
 * * **тоста на провал задания нет.** Его показывает оболочка (`useUserEvents`)
 *   по коду из уведомления, и второй был бы дублем. Свой тост остаётся только
 *   на отказ постановки (обычный запрос, не задание);
 * * **после конца прогона запросы проекта сбрасываются** — теги, значения,
 *   версии и схемы. Экран под панелью не перезагружают руками: агент менял
 *   именно то, на что человек смотрит.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { keys } from '@/api'
import { useJobStream, type Job } from '@/api/hooks'
import { useT } from '@/i18n'
import { useToast } from '@/ui'
import { useEnqueueJob } from '@/features/projects/data'

import { useCancelJob } from './data'
import {
  buildAgentPayload,
  changedKeys,
  proposalsOf,
  readAgentStream,
  type AgentMove,
} from './stream'
import { AGENT, type AgentJobResult, type AgentProposal } from './types'

/**
 * Что человек решил о правке. Живёт в прогоне, а не в карточке: панель
 * разбирается при закрытии, и принятая правка не должна снова стать «ждущей».
 * `previous` — номер версии до принятия; по нему правку откатывают.
 */
export type ProposalDecision =
  | { state: 'accepted'; previous: number | null; version: number }
  | { state: 'rejected' }
  | { state: 'undone' }

export type AgentRunState = {
  /** Задание, которое панель показывает сейчас (идущее или последнее). */
  job: Job | undefined
  /** Идёт ли прогон прямо сейчас. */
  running: boolean
  /** Постановка задания в пути. */
  starting: boolean
  /** Ходы: по одному на поставленный тег. */
  moves: AgentMove[]
  /** Текст ответа модели по мере прихода. */
  text: string
  step: number
  total: number
  /** Месячный остаток кончился до первого вызова модели. */
  limitExhausted: boolean
  /** Итог задания, когда он есть. */
  result: AgentJobResult | null
  /** Какие теги изменились. */
  changed: string[]
  /** Правки режима `propose`, ждущие решения человека. */
  proposals: AgentProposal[]
  /** Отчёт, в котором шёл прогон: правки принимаются в него, а не в открытый сейчас. */
  runReport: string
  /** Решения человека о правках этого прогона, по ключу тега. */
  decisions: Record<string, ProposalDecision>
  decide: (key: string, decision: ProposalDecision | null) => void
  /** Задача последнего прогона — её повторяет «перегенерировать». */
  lastTask: string
  /** Отказ постановки задания (лимит, нет ключа) — показывается в панели. */
  startError: unknown
  start: (task: string) => void
  regenerate: () => void
  cancel: () => void
}

export function useAgentRun(
  projectId: string | null,
  endpoint: string | null,
  overwrite: boolean,
  report = '',
  propose = false,
): AgentRunState {
  const t = useT()
  const toast = useToast()
  const qc = useQueryClient()
  const enqueue = useEnqueueJob()
  const cancelJob = useCancelJob()

  const [jobId, setJobId] = useState<string | null>(null)
  const [lastTask, setLastTask] = useState('')
  // Отчёт прогона запоминается при постановке: человек может уйти на соседний
  // отчёт, пока агент работает, а правки принадлежат тому, где их просили.
  const [runReport, setRunReport] = useState('')
  const [decisions, setDecisions] = useState<Record<string, ProposalDecision>>({})
  const decide = useCallback((key: string, decision: ProposalDecision | null) => {
    setDecisions((было) => {
      const стало = { ...было }
      if (decision) стало[key] = decision
      else delete стало[key]
      return стало
    })
  }, [])
  const stream = useJobStream(jobId)
  // Чтобы не сбросить кэш проекта дважды: поток закрывается, карточка
  // перечитывается, и `done` становится истиной не один раз.
  const закрыто = useRef<string | null>(null)

  const разбор = useMemo(() => readAgentStream(stream.events), [stream.events])
  const result = (stream.job?.result ?? null) as AgentJobResult | null
  const running = !!jobId && !stream.done

  useEffect(() => {
    if (!jobId || !stream.done || закрыто.current === jobId || !projectId) return
    закрыто.current = jobId
    // Один сброс на весь проект: теги, значения и версии лежат под ключом
    // `projects.one` (`api/queryKeys.ts`), схемы — своим корнем области схем:
    // прогон агента строит и их, а какой именно модуль он тронул, отсюда не
    // видно.
    void qc.invalidateQueries({ queryKey: keys.projects.one(projectId) })
    void qc.invalidateQueries({ queryKey: keys.diagrams.all })
  }, [jobId, stream.done, projectId, qc])

  const поставить = useCallback(
    (task: string) => {
      if (!projectId || !endpoint) return
      const текст = task.trim()
      if (!текст) return
      enqueue.mutate(
        {
          kind: AGENT,
          projectId,
          payload: buildAgentPayload({ endpoint, task: текст, overwrite, report, propose }),
        },
        {
          onSuccess: (задание) => {
            закрыто.current = null
            setLastTask(текст)
            setRunReport(report)
            setDecisions({})
            setJobId(задание.id)
          },
          onError: (беда) => toast.fail(беда, t('agent.toast.startFailed')),
        },
      )
    },
    [enqueue, endpoint, overwrite, projectId, report, propose, toast, t],
  )

  const regenerate = useCallback(() => поставить(lastTask), [поставить, lastTask])

  const cancel = useCallback(() => {
    if (!jobId) return
    cancelJob.mutate(jobId, {
      onError: (беда) => toast.fail(беда, t('agent.toast.cancelFailed')),
    })
  }, [cancelJob, jobId, toast, t])

  return {
    job: stream.job,
    running,
    starting: enqueue.isPending,
    moves: разбор.moves,
    text: разбор.text,
    step: разбор.step,
    total: разбор.total,
    limitExhausted: разбор.limitExhausted,
    result,
    changed: changedKeys(result, разбор.moves),
    proposals: proposalsOf(result),
    runReport,
    decisions,
    decide,
    lastTask,
    startError: enqueue.error,
    start: поставить,
    regenerate,
    cancel,
  }
}
