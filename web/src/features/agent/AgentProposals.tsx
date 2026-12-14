/**
 * AgentProposals — правки, которые агент предложил в режиме `propose`.
 *
 * Агент в этом режиме ничего не пишет сам: каждое значение, которое он поставил
 * бы, лежит в итоге задания (`result.proposals`), и здесь человек видит его
 * сравнением «было — стало» и решает. Принятая правка — обычная новая версия
 * тега (`…/values/{key}/accept`), прежняя остаётся в истории, и «Отменить»
 * возвращает её тем же возвратом, что и история версий (`rollback`). Отклонённая
 * правка не трогает ничего — её можно вернуть в список до конца прогона.
 *
 * «Было» — текущее значение тега, а не версия, поверх которой агент писал: если
 * тег успел измениться (человек правил рукой, пока агент работал), карточка
 * говорит об этом прямо и предлагает принять поверх — тогда служба не откажет
 * `proposal_stale`.
 */
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'

import { isApiError, keys } from '@/api'
import { useT } from '@/i18n'
import { Button, Chip, DiffText, Icon, useToast } from '@/ui'
import {
  useAcceptProposal,
  useProjectTags,
  useProjectValues,
  useRollbackValue,
} from '@/features/reports/data'
import { valueText } from '@/features/reports/tags'

import { tagHref } from './context'
import type { AgentProposal } from './types'
import type { AgentRunState } from './useAgentRun'

/**
 * Откуда карточки берут правки и куда пишут решения. Ровно то, что нужно
 * списку: прогон панели (`AgentRunState`) подходит целиком, а чат отчёта
 * собирает такое же из реплики агента (`studio/ReportChat.tsx`).
 */
export type ProposalsSource = Pick<
  AgentRunState,
  'proposals' | 'decisions' | 'decide' | 'runReport'
> & { job?: { id: string } | undefined }

export function AgentProposals({ run, projectId }: { run: ProposalsSource; projectId: string }) {
  // Без правок — ни одного запроса: прогон без режима правки (и прогон вне
  // отчёта) не должен спрашивать службу о значениях ради пустого места.
  if (!run.proposals.length || !run.job?.id) return null
  return <ProposalList run={run} projectId={projectId} jobId={run.job.id} />
}

function ProposalList({
  run,
  projectId,
  jobId,
}: {
  run: ProposalsSource
  projectId: string
  jobId: string
}) {
  const t = useT()
  const report = run.runReport
  const values = useProjectValues(projectId || undefined, report)
  const tags = useProjectTags(projectId || undefined, report)

  const ждут = run.proposals.filter((п) => !run.decisions[п.key]).length

  return (
    <section className="flex flex-col gap-s2" aria-label={t('agent.proposals.title')}>
      <div className="flex items-center gap-s2">
        <span className="text-xs font-semibold text-ink-strong">
          {t('agent.proposals.title')}
        </span>
        {ждут > 0 && <Chip tone="accent">{t('agent.proposals.waiting', { n: ждут })}</Chip>}
      </div>
      {run.proposals.map((правка) => (
        <ProposalCard
          key={правка.key}
          proposal={правка}
          projectId={projectId}
          report={report}
          jobId={jobId}
          current={values.data?.[правка.key]}
          currentVersion={tags.data?.tags.find((x) => x.key === правка.key)?.version ?? null}
          run={run}
        />
      ))}
    </section>
  )
}

function ProposalCard({
  proposal,
  projectId,
  report,
  jobId,
  current,
  currentVersion,
  run,
}: {
  proposal: AgentProposal
  projectId: string
  report: string
  jobId: string
  current: AgentProposal['value'] | undefined
  currentVersion: number | null
  run: ProposalsSource
}) {
  const t = useT()
  const toast = useToast()
  const qc = useQueryClient()
  const accept = useAcceptProposal(projectId, report)
  const rollback = useRollbackValue(projectId, report)
  const решение = run.decisions[proposal.key]
  const устарела = !решение && currentVersion !== proposal.base

  const принять = (force: boolean) =>
    accept.mutate(
      { key: proposal.key, jobId, force },
      {
        onSuccess: (ответ) =>
          run.decide(proposal.key, {
            state: 'accepted',
            previous: ответ.previous,
            version: ответ.version.n,
          }),
        onError: (беда) => {
          // Тег изменился, пока человек смотрел: карточка перечитывает текущее
          // значение (сброс в `useAcceptProposal` не случился — отказ), и
          // человек видит новое «было» и кнопку «принять поверх».
          if (isApiError(беда) && беда.code === 'proposal_stale') {
            void qc.invalidateQueries({ queryKey: keys.reports.tags(projectId, report) })
            void qc.invalidateQueries({ queryKey: keys.reports.values(projectId, report) })
            toast.fail(беда, t('agent.proposals.staleTitle'))
            return
          }
          toast.fail(беда)
        },
      },
    )

  const отменить = () => {
    if (решение?.state !== 'accepted' || решение.previous === null) return
    rollback.mutate(
      { key: proposal.key, n: решение.previous },
      {
        onSuccess: () => run.decide(proposal.key, { state: 'undone' }),
        onError: (беда) => toast.fail(беда),
      },
    )
  }

  return (
    <article className="flex flex-col gap-s2 rounded-sm border border-agent bg-surface p-s3">
      <header className="flex items-center gap-s2">
        <Link
          to={tagHref(projectId, proposal.key, report)}
          className="min-w-0 flex-1 truncate font-mono text-xs text-ink underline"
          title={t('agent.proposals.open')}
        >
          {proposal.key}
        </Link>
        {решение?.state === 'accepted' && <Chip tone="ok">{t('agent.proposals.accepted')}</Chip>}
        {решение?.state === 'rejected' && (
          <Chip tone="muted">{t('agent.proposals.rejected')}</Chip>
        )}
        {решение?.state === 'undone' && <Chip tone="warn">{t('agent.proposals.undone')}</Chip>}
      </header>

      {!решение && (
        <>
          {устарела && <p className="text-xs text-warn">{t('agent.proposals.stale')}</p>}
          <div className="max-h-[320px] overflow-y-auto rounded-sm border border-line bg-surface-2 p-s2">
            <DiffText before={valueText(current)} after={valueText(proposal.value)} />
          </div>
          {!!proposal.flags?.length && (
            <ul className="flex flex-col gap-0.5 text-xs text-warn">
              {proposal.flags.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-s2">
            <Button
              variant="agent"
              size="sm"
              loading={accept.isPending}
              onClick={() => принять(устарела)}
            >
              <Icon name="check" size={14} />
              {устарела ? t('agent.proposals.acceptOver') : t('agent.proposals.accept')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={accept.isPending}
              onClick={() => run.decide(proposal.key, { state: 'rejected' })}
            >
              <Icon name="close" size={14} />
              {t('agent.proposals.reject')}
            </Button>
          </div>
        </>
      )}

      {решение?.state === 'accepted' && (
        <div className="flex flex-wrap items-center gap-s2 text-xs text-muted">
          <span>{t('agent.proposals.acceptedHint', { n: решение.version })}</span>
          {решение.previous !== null ? (
            <Button variant="ghost" size="sm" loading={rollback.isPending} onClick={отменить}>
              <Icon name="refresh" size={14} />
              {t('agent.proposals.undo')}
            </Button>
          ) : (
            <span>{t('agent.proposals.noPrevious')}</span>
          )}
        </div>
      )}

      {решение?.state === 'rejected' && (
        <div>
          <Button variant="ghost" size="sm" onClick={() => run.decide(proposal.key, null)}>
            {t('agent.proposals.reconsider')}
          </Button>
        </div>
      )}
    </article>
  )
}
