/**
 * ReportChat — разговор с агентом об отчёте, левая колонка студии.
 *
 * Разговор хранит служба (`/api/projects/{id}/reports/{run_id}/chat`), и она же
 * отправляет модели прежние реплики, текущие значения тегов и выбранные блоки.
 * Каждый ответ агента — задание `agent` в режиме правки: ход виден по потоку
 * задания (шаги, предложенные теги), а правки приходят карточками «было —
 * стало» тем же компонентом, что в панели агента (`AgentProposals`).
 * Решения о правках запоминаются в реплике, чтобы пережить перезагрузку.
 *
 * Ответ агента показывается Markdown (`ChatMarkdown`, без HTML-строк). Ход
 * работы и размышления модели — свёрнутыми списками под ответом: это не ответ,
 * и читать их надо только тому, кто хочет разобраться, как он получился.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useId,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { isApiError, keys } from '@/api'
import { useJobStream } from '@/api/hooks'
import type { JobEvent } from '@/api/types'
import { t as translate, useT } from '@/i18n'
import { cn } from '@/lib/cn'
import { Button, Chip, ErrorState, Icon, Skeleton, Spinner, useToast } from '@/ui'
import { AgentProposals, type ProposalsSource } from '@/features/agent/AgentProposals'
import { useCancelJob } from '@/features/agent/data'
import { proposalsOf } from '@/features/agent/stream'
import { TASK_MAX } from '@/features/agent/types'
import type { ProposalDecision } from '@/features/agent/useAgentRun'
import { useDefaultEndpoint, useProviders } from '@/features/reports/data'
import { ModelPicker } from '@/features/reports/runControls'

import { ChatMarkdown } from './ChatMarkdown'
import { ChatModelPicker, ModelBadge } from './ChatModelPicker'
import {
  focusBlocks,
  focusBody,
  useClearChat,
  useReportChat,
  useSaveDecisions,
  useSendChat,
  type ChatMessage,
  type ChatFocusInput,
  type ChatStep,
} from './chatData'
import { chatModelsKey, useChatModelChoice } from './modelsApi'

type FocusBlock = ChatFocusInput
/** Выбранный блок; `blocks` — если выбрано несколько (тогда главный — первый). */
type ChatFocusProp = FocusBlock & { blocks?: FocusBlock[] }

/** Ближе этого к низу — считаем, что человек читает конец, и докручиваем. */
const STICK_PX = 80

/** Подсказки пустого чата: нажатие кладёт текст в поле, а не отправляет. */
const SUGGESTIONS = ['shorten', 'table', 'check'] as const

function selected(focus: ChatFocusProp | null | undefined): FocusBlock[] {
  if (!focus) return []
  const list = focus.blocks?.length ? focus.blocks : [focus]
  return list.filter((b) => b.text.trim())
}

export function ReportChat(props: {
  projectId: string
  runId: string
  focus?: ChatFocusProp | null
  onClearFocus?: () => void
  onDocumentChanged?: () => void
}): JSX.Element {
  const { projectId, runId, focus, onClearFocus, onDocumentChanged } = props
  const t = useT()
  const toast = useToast()
  const qc = useQueryClient()
  const chat = useReportChat(projectId, runId)
  const send = useSendChat(projectId, runId)
  const clear = useClearChat(projectId, runId)
  const providers = useProviders()
  const умолчание = useDefaultEndpoint()
  const [endpoint, setEndpoint] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const лента = useRef<HTMLDivElement>(null)
  const поле = useRef<HTMLTextAreaElement>(null)
  const прилип = useRef(true)
  const подсказка_id = useId()
  const выбор = useChatModelChoice(
    endpoint ? providers.data?.source?.[endpoint] : undefined,
    endpoint,
  )

  useEffect(() => {
    if (endpoint === null && умолчание) setEndpoint(умолчание)
  }, [умолчание, endpoint])

  const messages = useMemo(() => chat.data ?? [], [chat.data])
  const ждёт = messages.some((m) => m.status === 'pending')
  const занято = ждёт || send.isPending
  const можно = !!endpoint && !!draft.trim() && !занято
  const блоки = useMemo(() => selected(focus), [focus])
  // Выбор поставщика нужен, только если платить есть кем больше одного или
  // некем вовсе (тогда он же говорит «добавьте ключ»). Иначе в поле ввода —
  // одна строка модели, а не два списка с одним и тем же словом «Модель».
  const поставщиков = useMemo(() => {
    const p = providers.data
    return (p?.providers ?? []).filter(
      (x) => (p?.kind?.[x] ?? 'model') === 'model' && p?.has_key?.[x],
    ).length
  }, [providers.data])
  const показать_поставщика = поставщиков !== 1 || выбор.mode.kind === 'hidden'

  // Автопрокрутка — только если человек и так внизу: читающего старую реплику
  // приход нового шага не должен утаскивать.
  const вниз = useCallback(() => {
    const el = лента.current
    if (el && прилип.current) el.scrollTop = el.scrollHeight
  }, [])
  useLayoutEffect(вниз, [messages, вниз])

  const отправить = () => {
    if (!можно || !endpoint) return
    прилип.current = true
    send.mutate(
      {
        text: draft.trim(),
        endpoint,
        focus: focusBody(блоки),
        ...(выбор.model ? { model: выбор.model } : {}),
      },
      {
        onSuccess: () => {
          setDraft('')
          onClearFocus?.()
        },
        onError: (беда) => {
          // Модель выключили, пока вкладка была открыта, — перечитать список:
          // выбор сам уступит умолчанию.
          if (isApiError(беда) && беда.code === 'model_not_allowed')
            void qc.invalidateQueries({ queryKey: chatModelsKey })
          toast.fail(беда, t('studioChat.sendFailed'))
        },
      },
    )
  }

  const начать_заново = () => {
    if (!messages.length || занято) return
    if (!window.confirm(t('studioChat.clearConfirm'))) return
    clear.mutate(undefined, { onError: (беда) => toast.fail(беда) })
  }

  return (
    <section className="flex h-full min-h-0 flex-col bg-surface" aria-label={t('studioChat.title')}>
      <header className="flex min-h-[44px] items-center gap-s2 border-b border-line px-s3 py-s1">
        <span
          aria-hidden="true"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-agent-bg text-agent"
        >
          <Icon name="agent" size={14} />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-strong">
          {t('studioChat.title')}
        </span>
        <Button
          variant="ghost"
          size="sm"
          disabled={!messages.length || занято}
          loading={clear.isPending}
          onClick={начать_заново}
          title={t('studioChat.clear')}
          aria-label={t('studioChat.clear')}
        >
          <Icon name="refresh" size={14} />
          <span className="hidden sm:inline">{t('studioChat.clear')}</span>
        </Button>
      </header>

      <div
        ref={лента}
        className="flex min-h-0 flex-1 flex-col gap-s4 overflow-y-auto overscroll-contain px-s3 py-s4"
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-busy={chat.isLoading || undefined}
        onScroll={(e) => {
          const el = e.currentTarget
          прилип.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX
        }}
      >
        {chat.isLoading && <ChatSkeleton />}
        {chat.isError && (
          <ErrorState
            error={chat.error}
            onRetry={() => void chat.refetch()}
            className="my-auto p-s5"
          />
        )}
        {!chat.isLoading && !chat.isError && messages.length === 0 && (
          <div className="m-auto flex max-w-[36ch] flex-col items-center gap-s3 py-s4 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-agent-bg text-agent">
              <Icon name="agent" size={20} />
            </span>
            <p className="text-sm font-semibold text-ink-strong">{t('studioChat.emptyTitle')}</p>
            <p className="text-sm leading-relaxed text-muted">{t('studioChat.empty')}</p>
            <div className="flex flex-wrap justify-center gap-s2 pt-s1">
              {SUGGESTIONS.map((k) => (
                <button
                  key={k}
                  type="button"
                  className="rounded-full border border-line bg-surface-2 px-s3 py-1 text-xs text-ink transition-colors hover:border-agent hover:text-agent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-45"
                  disabled={занято}
                  onClick={() => {
                    setDraft(t(`studioChat.suggest.${k}`))
                    поле.current?.focus()
                  }}
                >
                  {t(`studioChat.suggest.${k}`)}
                </button>
              ))}
            </div>
          </div>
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
              onGrow={вниз}
              labelOf={выбор.labelOf}
            />
          ),
        )}
      </div>

      <footer className="flex flex-col gap-s2 border-t border-line bg-surface-2 p-s2 sm:p-s3">
        {блоки.length > 0 && <FocusChip blocks={блоки} onClear={onClearFocus} />}
        <div
          className={cn(
            'flex flex-col rounded-md border border-line-strong bg-surface transition-colors',
            'focus-within:border-agent focus-within:ring-[3px] focus-within:ring-agent-bg',
            занято && 'opacity-80',
          )}
        >
          <textarea
            ref={поле}
            aria-label={t('studioChat.label')}
            aria-describedby={подсказка_id}
            placeholder={
              блоки.length > 1
                ? t('studioChat.placeholderFocusMany')
                : блоки.length
                  ? t('studioChat.placeholderFocus')
                  : t('studioChat.placeholder')
            }
            maxLength={TASK_MAX}
            value={draft}
            disabled={занято}
            rows={2}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter — отправить, Shift+Enter — перенос строки (как в чате).
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                отправить()
              }
            }}
            className="max-h-[40vh] min-h-[64px] w-full resize-y rounded-t-md border-0 bg-transparent px-s3 pb-1 pt-s2 text-sm leading-normal text-ink placeholder:text-muted focus:outline-none disabled:cursor-not-allowed"
          />
          <div className="flex flex-wrap items-center gap-s2 px-s2 pb-s2">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-s2">
              {показать_поставщика && (
                <ModelPicker
                  providers={providers.data}
                  value={endpoint}
                  onChange={setEndpoint}
                  disabled={занято}
                />
              )}
              <ChatModelPicker choice={выбор} disabled={занято} />
            </div>
            <Button
              variant="agent"
              size="sm"
              disabled={!можно}
              loading={send.isPending}
              onClick={отправить}
              className="ml-auto"
            >
              <Icon name="agent" size={14} />
              {t('studioChat.send')}
            </Button>
          </div>
        </div>
        <p id={подсказка_id} className="hidden px-s1 text-[11px] text-muted sm:block">
          {ждёт ? t('studioChat.busy') : t('studioChat.hint')}
        </p>
      </footer>
    </section>
  )
}

/** Заглушка ленты, пока разговор грузится: два пузыря, а не крутилка в углу. */
function ChatSkeleton() {
  const t = useT()
  return (
    <div className="flex flex-col gap-s4" role="status" aria-label={t('studioChat.loading')}>
      <div className="flex justify-end pl-s6">
        <Skeleton className="h-9 w-3/5 rounded-lg" />
      </div>
      <div className="flex items-start gap-s2 pr-s4">
        <Skeleton className="h-6 w-6 shrink-0 rounded-full" />
        <div className="flex flex-1 flex-col gap-s2">
          <Skeleton className="w-full" />
          <Skeleton className="w-11/12" />
          <Skeleton className="w-2/5" />
        </div>
      </div>
    </div>
  )
}

/** Выбранные блоки над полем ввода: один — строкой, несколько — «N блоков» со списком. */
function FocusChip({ blocks, onClear }: { blocks: FocusBlock[]; onClear?: () => void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const many = blocks.length > 1
  const first = blocks[0] as FocusBlock
  return (
    <div className="flex flex-col gap-s1 rounded-sm border border-agent bg-surface p-s2 text-xs">
      <div className="flex items-start gap-s2">
        {many ? (
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-1 text-left font-semibold text-ink hover:text-agent"
            aria-expanded={open}
            title={open ? t('studioChat.focusHide') : t('studioChat.focusShow')}
            onClick={() => setOpen((v) => !v)}
          >
            <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
            {t('studioChat.focusMany', { n: blocks.length })}
          </button>
        ) : (
          <>
            <span className="shrink-0 font-semibold text-ink">{t('studioChat.focus')}</span>
            <span className="line-clamp-2 min-w-0 flex-1 text-muted">{first.text}</span>
          </>
        )}
        {onClear && (
          <button
            type="button"
            className="shrink-0 text-muted hover:text-ink"
            aria-label={many ? t('studioChat.clearFocusMany') : t('studioChat.clearFocus')}
            title={many ? t('studioChat.clearFocusMany') : t('studioChat.clearFocus')}
            onClick={onClear}
          >
            <Icon name="close" size={12} />
          </button>
        )}
      </div>
      {many && open && (
        <ol className="flex max-h-40 flex-col gap-1 overflow-y-auto border-t border-line pt-s1">
          {blocks.map((b) => (
            <li key={`${b.tagKey}:${b.blockId}`} className="flex min-w-0 gap-s2">
              <span className="shrink-0 font-mono text-[11px] text-muted">{b.tagKey}</span>
              <span className="line-clamp-1 min-w-0 flex-1 text-ink">{b.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/** Время реплики: «14:05», полная дата — подсказкой. */
function Stamp({ at }: { at: string | null }) {
  if (!at) return null
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return null
  return (
    <time
      dateTime={at}
      title={d.toLocaleString('ru-RU')}
      className="text-[11px] tabular-nums text-muted"
    >
      {d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}
    </time>
  )
}

function UserBubble({ message }: { message: ChatMessage }) {
  const t = useT()
  const блоки = focusBlocks(message.focus)
  return (
    <div className="flex flex-col items-end gap-1 pl-s6 sm:pl-s8">
      <span className="sr-only">{t('studioChat.you')}</span>
      {блоки.length > 0 && (
        <span
          className="inline-flex max-w-full items-center gap-1 truncate rounded-full bg-surface-2 px-s2 py-0.5 text-[11px] text-muted"
          title={блоки.map((b) => b.text).join('\n\n')}
        >
          <Icon name="paperclip" size={12} />
          {блоки.length > 1
            ? t('studioChat.aboutBlocks', { n: блоки.length })
            : t('studioChat.aboutBlock', { tag: (блоки[0] as { tag: string }).tag })}
        </span>
      )}
      <p className="max-w-full whitespace-pre-wrap break-words rounded-lg rounded-br-sm border border-[color-mix(in_srgb,var(--accent)_22%,transparent)] bg-accent-bg px-s3 py-s2 text-sm leading-relaxed text-ink shadow-sm">
        {message.text}
      </p>
      <Stamp at={message.created_at} />
    </div>
  )
}

/** Обёртка реплики агента: значок слева, пузырь справа. */
function AgentShell({
  children,
  at,
  model,
}: {
  children: ReactNode
  at?: string | null
  /** Модель ответа и её подпись — тихой отметкой рядом со временем. */
  model?: { name: string; label: string } | null
}) {
  const t = useT()
  return (
    <div className="flex items-start gap-s2 pr-s2 sm:pr-s5">
      <span
        aria-hidden="true"
        className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-agent-bg text-agent"
      >
        <Icon name="agent" size={14} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-s2">
        <span className="sr-only">{t('studioChat.agent')}</span>
        {children}
        {(at !== undefined || model) && (
          <div className="flex min-w-0 flex-wrap items-center gap-s2">
            {at !== undefined && <Stamp at={at} />}
            {model && <ModelBadge model={model.name} label={model.label} />}
          </div>
        )}
      </div>
    </div>
  )
}

/** Шаги хода из потока задания: события `step` и `tag_proposed`. */
function readSteps(events: JobEvent[]): { steps: ChatStep[]; proposed: string[] } {
  const steps: ChatStep[] = []
  const proposed: string[] = []
  for (const e of events) {
    const d = (e.data ?? {}) as { note?: unknown; key?: unknown; tool?: unknown; ok?: unknown }
    if (e.kind === 'step')
      steps.push({
        tool: typeof d.tool === 'string' ? d.tool : '',
        ok: d.ok !== false,
        note: typeof d.note === 'string' ? d.note : '',
      })
    if (e.kind === 'tag_proposed' && typeof d.key === 'string') proposed.push(d.key)
  }
  return { steps, proposed }
}

const TOOL_ICON: Record<string, Parameters<typeof Icon>[0]['name']> = {
  list_materials: 'folder',
  read_material: 'file',
  make_flowchart: 'flowchart',
  make_class_diagram: 'uml',
  make_object_diagram: 'uml',
  make_chart: 'chart',
  set_tag: 'edit',
  read_blocks: 'eye',
  edit_block: 'edit',
  insert_block: 'plus',
  delete_block: 'trash',
  insert_image: 'paperclip',
  preview: 'checkCircle',
}

/** Название шага для человека: фраза хода, иначе — имя действия, а не инструмента. */
function stepLabel(step: ChatStep): string {
  if (step.note) return step.note
  const key = `studioChat.tool.${step.tool}`
  const label = translate(key)
  return label !== key ? label : translate('studioChat.tool.other')
}

function StepList({ steps }: { steps: ChatStep[] }) {
  const t = useT()
  return (
    <ol className="flex flex-col gap-1 py-s1">
      {steps.map((s, i) => (
        <li key={i} className="flex items-start gap-s2">
          <Icon
            name={s.ok ? (TOOL_ICON[s.tool] ?? 'check') : 'warning'}
            size={12}
            className={cn('mt-0.5 shrink-0', s.ok ? 'text-muted' : 'text-warn')}
          />
          <span className="min-w-0 break-words">
            {stepLabel(s)}
            {!s.ok && <span className="sr-only"> — {t('studioChat.stepFailed')}</span>}
          </span>
        </li>
      ))}
    </ol>
  )
}

/** Свёрнутая секция под ответом: ход работы, размышления. */
function Fold({
  title,
  icon,
  children,
  defaultOpen,
}: {
  title: string
  icon?: Parameters<typeof Icon>[0]['name']
  children: ReactNode
  defaultOpen?: boolean
}) {
  return (
    <details
      className="group rounded-md text-xs text-muted open:bg-surface-2 open:pb-s2"
      open={defaultOpen}
    >
      <summary className="flex w-fit max-w-full cursor-pointer select-none list-none items-center gap-1.5 rounded-sm px-s2 py-1 hover:bg-surface-2 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent group-open:text-ink [&::-webkit-details-marker]:hidden">
        <Icon
          name="chevronRight"
          size={12}
          className="transition-transform motion-reduce:transition-none group-open:rotate-90"
        />
        {icon && <Icon name={icon} size={12} />}
        <span className="truncate">{title}</span>
      </summary>
      <div className="mx-s2 mt-1 border-l-2 border-line pl-s3">{children}</div>
    </details>
  )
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
  onGrow,
  labelOf,
}: {
  message: ChatMessage
  projectId: string
  runId: string
  onDocumentChanged?: () => void
  onGrow: () => void
  labelOf: (model: string) => string
}) {
  const t = useT()
  if (message.status === 'pending' && message.job_id) {
    return (
      <LiveTurn
        jobId={message.job_id}
        projectId={projectId}
        onGrow={onGrow}
        model={message.model ? { name: message.model, label: labelOf(message.model) } : null}
      />
    )
  }
  const steps = message.result?.trace ?? []
  const reasoning = (message.result?.reasoning ?? '').trim()
  const proposals = proposalsOf(message.result)
  return (
    <AgentShell
      at={message.created_at}
      model={message.model ? { name: message.model, label: labelOf(message.model) } : null}
    >
      {message.text && (
        <div className="rounded-lg rounded-tl-sm border border-line bg-surface-2 px-s3 py-s2 text-ink shadow-sm">
          <ChatMarkdown text={message.text} />
        </div>
      )}
      {message.status === 'failed' && (
        <div
          role="alert"
          className="flex items-start gap-s2 rounded-md border border-[color-mix(in_srgb,var(--err)_45%,transparent)] bg-err-bg px-s3 py-s2 text-sm text-ink"
        >
          <Icon name="error" size={16} className="mt-0.5 shrink-0 text-err" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="font-medium">{failedText(message.error)}</span>
            <span className="text-xs text-muted">{t('studioChat.failedHint')}</span>
          </div>
        </div>
      )}
      {message.status === 'cancelled' && (
        <p className="flex w-fit items-center gap-1 rounded-full bg-warn-bg px-s2 py-0.5 text-xs text-warn">
          <Icon name="info" size={12} />
          {t('studioChat.cancelled')}
        </p>
      )}
      {message.status === 'done' && message.result?.ok === false && (
        <p className="flex w-fit items-start gap-1 rounded-md bg-warn-bg px-s2 py-0.5 text-xs text-warn">
          <Icon name="warning" size={12} className="mt-0.5" />
          {t('studioChat.partial')}
        </p>
      )}
      {message.status === 'done' && !message.text && proposals.length === 0 && (
        <p className="text-xs text-muted">{t('studioChat.nothing')}</p>
      )}
      {message.job_id && proposals.length > 0 && (
        <TurnProposals
          message={message}
          projectId={projectId}
          runId={runId}
          onDocumentChanged={onDocumentChanged}
        />
      )}
      {(steps.length > 0 || reasoning) && (
        <div className="-ml-s2 flex flex-col gap-0.5">
          {steps.length > 0 && (
            <Fold title={t('studioChat.steps', { n: steps.length })} icon="tasks">
              <StepList steps={steps} />
            </Fold>
          )}
          {reasoning && (
            <Fold title={t('studioChat.reasoning')} icon="eye">
              <p className="pb-s1 pt-0.5 text-[11px] italic">{t('studioChat.reasoningHint')}</p>
              <p className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words pr-s2 font-mono text-[11.5px] leading-relaxed text-ink opacity-80">
                {reasoning}
              </p>
            </Fold>
          )}
        </div>
      )}
    </AgentShell>
  )
}

/** Идёт ход: «печатает», последний шаг, «остановить». Конец — перечитать чат. */
function LiveTurn({
  jobId,
  projectId,
  onGrow,
  model,
}: {
  jobId: string
  projectId: string
  onGrow: () => void
  model?: { name: string; label: string } | null
}) {
  const t = useT()
  const qc = useQueryClient()
  const toast = useToast()
  const cancel = useCancelJob()
  const stream = useJobStream(jobId)
  const { steps, proposed } = useMemo(() => readSteps(stream.events), [stream.events])
  const last = steps[steps.length - 1]

  useEffect(onGrow, [steps.length, proposed.length, onGrow])

  useEffect(() => {
    if (!stream.done) return
    // Конец хода: чат перечитывается (служба перенесёт итог в реплику), а с
    // ним и всё под ключом проекта — агент мог построить схемы.
    void qc.invalidateQueries({ queryKey: keys.projects.one(projectId) })
  }, [stream.done, qc, projectId])

  const queued = stream.job?.status === 'queued'
  return (
    <AgentShell model={model}>
      <div
        className="flex flex-col gap-s2 rounded-lg rounded-tl-sm border border-[color-mix(in_srgb,var(--agent)_55%,transparent)] bg-surface px-s3 py-s2 shadow-sm"
        aria-busy="true"
      >
        <div className="flex items-center gap-s2 text-xs text-muted">
          {queued ? (
            <Spinner size={12} />
          ) : (
            <span className="flex items-center gap-1" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <span
                  key={i}
                  className="h-1.5 w-1.5 animate-typing rounded-full bg-agent"
                  style={{ animationDelay: `${i * 0.2}s` }}
                />
              ))}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate" role="status">
            {queued ? t('studioChat.queued') : last ? stepLabel(last) : t('studioChat.typing')}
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
        {steps.length > 1 && (
          <Fold title={t('studioChat.steps', { n: steps.length })} icon="tasks">
            <StepList steps={steps.slice(-12)} />
          </Fold>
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
    </AgentShell>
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
