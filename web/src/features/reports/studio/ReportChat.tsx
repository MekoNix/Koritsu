/**
 * ReportChat — разговор с агентом об отчёте, левая колонка студии.
 *
 * Разговор хранит служба (`/api/projects/{id}/reports/{run_id}/chat`), и она же
 * отправляет модели прежние реплики, текущие значения тегов и выбранный блок.
 * Каждый ответ агента — задание `agent` в режиме правки: ход виден по потоку
 * задания (шаги, предложенные теги), а правки приходят карточками «было —
 * стало» тем же компонентом, что в панели агента (`AgentProposals`).
 * Решения о правках запоминаются в реплике, чтобы пережить перезагрузку.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { keys } from '@/api'
import { useJobStream } from '@/api/hooks'
import type { JobEvent } from '@/api/types'
import { t as translate, useT } from '@/i18n'
import { Button, Chip, ErrorState, Icon, Spinner, Textarea, useToast } from '@/ui'
import { AgentProposals, type ProposalsSource } from '@/features/agent/AgentProposals'
import { useCancelJob } from '@/features/agent/data'
import { proposalsOf } from '@/features/agent/stream'
import { TASK_MAX } from '@/features/agent/types'
import type { ProposalDecision } from '@/features/agent/useAgentRun'
import { useDefaultEndpoint, useProviders } from '@/features/reports/data'
import { ModelPicker } from '@/features/reports/runControls'

import {
  useClearChat,
  useReportChat,
  useSaveDecisions,
  useSendChat,
  type ChatMessage,
} from './chatData'

type Focus = { tagKey: string; blockId: string; text: string }

export function ReportChat(props: {
  projectId: string
  runId: string
  focus?: Focus | null
  onClearFocus?: () => void
  onDocumentChanged?: () => void
}): JSX.Element {
  const { projectId, runId, focus, onClearFocus, onDocumentChanged } = props
  const t = useT()
  const toast = useToast()
  const chat = useReportChat(projectId, runId)
  const send = useSendChat(projectId, runId)
  const clear = useClearChat(projectId, runId)
  const providers = useProviders()
  const умолчание = useDefaultEndpoint()
  const [endpoint, setEndpoint] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const низ = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (endpoint === null && умолчание) setEndpoint(умолчание)
  }, [умолчание, endpoint])

  const messages = useMemo(() => chat.data ?? [], [chat.data])
  const ждёт = messages.some((m) => m.status === 'pending')
  const занято = ждёт || send.isPending
  const можно = !!endpoint && !!draft.trim() && !занято

  useEffect(() => {
    низ.current?.scrollIntoView({ block: 'end' })
  }, [messages.length])

  const отправить = () => {
    if (!можно || !endpoint) return
    send.mutate(
      {
        text: draft.trim(),
        endpoint,
        focus: focus ? { tag: focus.tagKey, block: focus.blockId, text: focus.text } : null,
      },
      {
        onSuccess: () => {
          setDraft('')
          onClearFocus?.()
        },
        onError: (беда) => toast.fail(беда, t('studioChat.sendFailed')),
      },
    )
  }

  const начать_заново = () => {
    if (!messages.length || занято) return
    if (!window.confirm(t('studioChat.clearConfirm'))) return
    clear.mutate(undefined, { onError: (беда) => toast.fail(беда) })
  }

  return (
    <section
      className="flex h-full min-h-0 flex-col bg-surface"
      aria-label={t('studioChat.title')}
    >
      <header className="flex items-center gap-s2 border-b border-line px-s3 py-s2">
        <Icon name="agent" size={16} />
        <span className="flex-1 text-sm font-semibold text-ink-strong">
          {t('studioChat.title')}
        </span>
        <Button
          variant="ghost"
          size="sm"
          disabled={!messages.length || занято}
          loading={clear.isPending}
          onClick={начать_заново}
          title={t('studioChat.clear')}
        >
          <Icon name="refresh" size={14} />
          {t('studioChat.clear')}
        </Button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-s3 overflow-y-auto p-s3">
        {chat.isLoading && <Spinner size={16} />}
        {chat.isError && (
          <ErrorState error={chat.error} onRetry={() => void chat.refetch()} />
        )}
        {!chat.isLoading && !chat.isError && messages.length === 0 && (
          <p className="text-sm text-muted">{t('studioChat.empty')}</p>
        )}
        {messages.map((m) =>
          m.role === 'user' ? (
            <UserBubble key={m.id} message={m} />
          ) : (
            <AgentTurn
              key={m.id}
              message={m}
              projectId={projectId}
              runId={runId}
              onDocumentChanged={onDocumentChanged}
            />
          ),
        )}
        <div ref={низ} />
      </div>

      <footer className="flex flex-col gap-s2 border-t border-line bg-surface-2 p-s3">
        {focus && (
          <div className="flex items-start gap-s2 rounded-sm border border-agent bg-surface p-s2 text-xs">
            <span className="shrink-0 font-semibold text-ink">{t('studioChat.focus')}</span>
            <span className="line-clamp-2 min-w-0 flex-1 text-muted">{focus.text}</span>
            {onClearFocus && (
              <button
                type="button"
                className="shrink-0 text-muted hover:text-ink"
                aria-label={t('studioChat.clearFocus')}
                title={t('studioChat.clearFocus')}
                onClick={onClearFocus}
              >
                <Icon name="close" size={12} />
              </button>
            )}
          </div>
        )}
        <Textarea
          label={t('studioChat.label')}
          hint={ждёт ? t('studioChat.busy') : t('studioChat.hint')}
          placeholder={
            focus ? t('studioChat.placeholderFocus') : t('studioChat.placeholder')
          }
          maxLength={TASK_MAX}
          value={draft}
          disabled={занято}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // Enter — отправить, Shift+Enter — перенос строки (как в чате).
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              отправить()
            }
          }}
          className="min-h-[64px]"
        />
        <div className="flex flex-wrap items-center justify-between gap-s2">
          <ModelPicker
            providers={providers.data}
            value={endpoint}
            onChange={setEndpoint}
            disabled={занято}
          />
          <Button
            variant="agent"
            size="sm"
            disabled={!можно}
            loading={send.isPending}
            onClick={отправить}
          >
            <Icon name="agent" size={14} />
            {t('studioChat.send')}
          </Button>
        </div>
      </footer>
    </section>
  )
}

function UserBubble({ message }: { message: ChatMessage }) {
  const t = useT()
  return (
    <div className="flex flex-col items-end gap-1">
      {message.focus?.text && (
        <span
          className="max-w-[85%] truncate text-xs text-muted"
          title={message.focus.text}
        >
          {t('studioChat.aboutBlock', { tag: message.focus.tag })}
        </span>
      )}
      <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-sm bg-surface-2 px-s3 py-s2 text-sm text-ink">
        {message.text}
      </p>
    </div>
  )
}

/** Шаги хода из потока задания: события `step` и `tag_proposed`. */
function readSteps(events: JobEvent[]): { notes: string[]; proposed: string[] } {
  const notes: string[] = []
  const proposed: string[] = []
  for (const e of events) {
    const d = (e.data ?? {}) as { note?: unknown; key?: unknown }
    if (e.kind === 'step' && typeof d.note === 'string' && d.note) notes.push(d.note)
    if (e.kind === 'tag_proposed' && typeof d.key === 'string') proposed.push(d.key)
  }
  return { notes, proposed }
}

function failedText(error: ChatMessage['error']): string {
  const code = error?.code
  if (code) {
    const ключ = `errors.${code}.what`
    const что = translate(ключ)
    if (что !== ключ) return что
  }
  return translate('studioChat.failed')
}

function AgentTurn({
  message,
  projectId,
  runId,
  onDocumentChanged,
}: {
  message: ChatMessage
  projectId: string
  runId: string
  onDocumentChanged?: () => void
}) {
  const t = useT()
  if (message.status === 'pending' && message.job_id) {
    return <LiveTurn jobId={message.job_id} projectId={projectId} runId={runId} />
  }
  return (
    <div className="flex flex-col gap-s2">
      {message.text && (
        <p className="whitespace-pre-wrap break-words text-sm text-ink">{message.text}</p>
      )}
      {message.status === 'failed' && (
        <p className="text-xs text-err">{failedText(message.error)}</p>
      )}
      {message.status === 'cancelled' && (
        <p className="text-xs text-warn">{t('studioChat.cancelled')}</p>
      )}
      {message.status === 'done' && message.result?.ok === false && (
        <p className="text-xs text-warn">{t('studioChat.partial')}</p>
      )}
      {message.status === 'done' &&
        !message.text &&
        proposalsOf(message.result).length === 0 && (
          <p className="text-xs text-muted">{t('studioChat.nothing')}</p>
        )}
      {message.job_id && (
        <TurnProposals
          message={message}
          projectId={projectId}
          runId={runId}
          onDocumentChanged={onDocumentChanged}
        />
      )}
    </div>
  )
}

/** Идущий ход: шаги по мере прихода, «остановить». Конец — перечитать чат. */
function LiveTurn({
  jobId,
  projectId,
  runId,
}: {
  jobId: string
  projectId: string
  runId: string
}) {
  const t = useT()
  const qc = useQueryClient()
  const toast = useToast()
  const cancel = useCancelJob()
  const stream = useJobStream(jobId)
  const { notes, proposed } = useMemo(() => readSteps(stream.events), [stream.events])

  useEffect(() => {
    if (!stream.done) return
    // Конец хода: чат перечитывается (служба перенесёт итог в реплику), а с
    // ним и всё под ключом проекта — агент мог построить схемы.
    void qc.invalidateQueries({ queryKey: keys.projects.one(projectId) })
  }, [stream.done, qc, projectId, runId])

  return (
    <div className="flex flex-col gap-s2 rounded-sm border border-agent bg-surface p-s3">
      <div className="flex items-center gap-s2 text-xs text-muted">
        <Spinner size={14} />
        <span className="flex-1">
          {stream.job?.status === 'queued' ? t('studioChat.queued') : t('studioChat.thinking')}
        </span>
        <Button
          variant="ghost"
          size="sm"
          loading={cancel.isPending}
          onClick={() => cancel.mutate(jobId, { onError: (беда) => toast.fail(беда) })}
        >
          <Icon name="close" size={14} />
          {t('studioChat.stop')}
        </Button>
      </div>
      {notes.length > 0 && (
        <ol className="flex flex-col gap-0.5 text-xs text-muted">
          {notes.slice(-8).map((note, i) => (
            <li key={`${i}-${note}`} className="flex items-start gap-1">
              <Icon name="check" size={12} />
              <span className="min-w-0 break-words">{note}</span>
            </li>
          ))}
        </ol>
      )}
      {proposed.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {proposed.map((key) => (
            <Chip key={key} tone="accent">
              {t('studioChat.proposed', { key })}
            </Chip>
          ))}
        </div>
      )}
    </div>
  )
}

/** Правки реплики карточками `AgentProposals`; решения — в службу. */
function TurnProposals({
  message,
  projectId,
  runId,
  onDocumentChanged,
}: {
  message: ChatMessage
  projectId: string
  runId: string
  onDocumentChanged?: () => void
}) {
  const save = useSaveDecisions(projectId, runId)
  const toast = useToast()
  const [local, setLocal] = useState<Record<string, ProposalDecision>>({})
  const decisions = useMemo(
    () => ({ ...(message.decisions ?? {}), ...local }),
    [message.decisions, local],
  )
  const proposals = useMemo(() => proposalsOf(message.result), [message.result])

  const decide = useCallback(
    (key: string, decision: ProposalDecision | null) => {
      setLocal((было) => {
        const стало = { ...было }
        if (decision) стало[key] = decision
        else delete стало[key]
        return стало
      })
      if (decision?.state === 'accepted' || decision?.state === 'undone') onDocumentChanged?.()
      save.mutate(
        { messageId: message.id, decisions: { [key]: decision } },
        { onError: (беда) => toast.fail(беда) },
      )
    },
    [message.id, onDocumentChanged, save, toast],
  )

  const source: ProposalsSource = {
    proposals,
    decisions: decisions as ProposalsSource['decisions'],
    decide,
    runReport: runId,
    job: message.job_id ? { id: message.job_id } : undefined,
  }
  return <AgentProposals run={source} projectId={projectId} />
}
