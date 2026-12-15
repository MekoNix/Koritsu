/**
 * SharedKeysTab — «Общие ключи»: ключ поставщика, на котором работает служба
 * за тех, у кого своего ключа нет.
 *
 * Правило службы одно (`keys/service.resolve_key_source`): прогон идёт на
 * своём ключе человека, своего нет — на общем, нет и общего — отказ `no_key`.
 * Эта вкладка — единственное место, где общий ключ заводится, меняется и
 * отзывается: в `.env` его нет (`KORITSU_PROVIDER_KEY_*` не читается ничем), и
 * перезапуск службы ради смены ключа не нужен.
 *
 * Строка устроена как строка поставщика в настройках человека
 * (`settings/ProvidersSection`), и это намеренно: администратор — тоже человек
 * со своими ключами, и два разных вида одного и того же действия он читал бы
 * как два разных действия. Отличия два. Рядом с хвостом стоит, кто и когда
 * завёл: общий ключ меняют несколько человек, и «кто поставил этот» — первый
 * вопрос, когда что-то перестало работать. И модель здесь — модель для всех,
 * кто на ключе работает; человек свою модель выбирает только на своём ключе.
 *
 * Сам ключ служба не возвращает никогда, и админке тоже: здесь четыре
 * последних знака, и только они.
 *
 * Под ключами — **потолок общего ключа по умолчанию** и расход месяца
 * (`BudgetCard`): общий ключ оплачивает владелец, и сколько долларов в месяц
 * он готов платить за человека без личного потолка, решается здесь. Личный
 * потолок — в карточке человека.
 */
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

import { errorText } from '@/api'
import { useT } from '@/i18n'
import { ADMIN_HOME } from '@/lib/adminApp'
import {
  Button,
  Card,
  Chip,
  Dialog,
  ErrorState,
  Icon,
  Input,
  Row,
  SkeletonLines,
  useToast,
} from '@/ui'
import { formatDate, formatTokens, formatUsd } from '@/features/settings/format'
import { ModelCombobox } from '@/features/settings/ModelCombobox'

import {
  useRefreshSharedKeyModels,
  useRevokeSharedKey,
  useSetSharedBudget,
  useSetSharedKey,
  useSharedBudget,
  useSharedKeyModels,
  useSharedKeys,
} from './api'
import type { SharedKey } from './types'

export function SharedKeysTab() {
  const t = useT()
  const страница = useSharedKeys()
  const [отзываем, setОтзываем] = useState<SharedKey | null>(null)
  const отозвать = useRevokeSharedKey()
  const toast = useToast()

  if (страница.isLoading) return <SkeletonLines count={4} />
  if (страница.error)
    return <ErrorState error={страница.error} onRetry={() => void страница.refetch()} />

  const ключи = new Map((страница.data?.keys ?? []).map((к) => [к.provider, к]))
  const имена = страница.data?.providers ?? []

  return (
    <>
      <Card title={t('admin.sharedKeys.title')} desc={t('admin.sharedKeys.text')}>
        <ul className="flex flex-col gap-s3">
          {имена.map((имя) => (
            <li key={имя}>
              <SharedKeyRow
                provider={имя}
                ключ={ключи.get(имя) ?? null}
                onRevoke={() => setОтзываем(ключи.get(имя) ?? null)}
              />
            </li>
          ))}
        </ul>
      </Card>

      <BudgetCard />

      <Dialog
        open={отзываем !== null}
        onOpenChange={(открыто) => !открыто && setОтзываем(null)}
        title={t('admin.sharedKeys.revokeTitle')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setОтзываем(null)}>
              {t('common.action.cancel')}
            </Button>
            <Button
              variant="danger"
              loading={отозвать.isPending}
              onClick={() => {
                if (!отзываем) return
                отозвать.mutate(отзываем.provider, {
                  onSuccess: () => {
                    setОтзываем(null)
                    toast.success(t('admin.sharedKeys.revoked'))
                  },
                  onError: (е) => toast.fail(е),
                })
              }}
            >
              {t('admin.sharedKeys.revoke')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-ink">{t('admin.sharedKeys.revokeText')}</p>
        {отзываем && (
          <div className="mt-s3">
            <Row label={отзываем.provider}>
              <Chip tone="muted">…{отзываем.last4}</Chip>
            </Row>
          </div>
        )}
      </Dialog>
    </>
  )
}

/**
 * Одна строка: поставщик, его общий ключ и модель общего ключа.
 *
 * Своим компонентом по той же причине, что `ProviderRow` в настройках: у
 * строки своё состояние (набранный ключ, открыта ли смена) и свой запрос
 * моделей.
 */
function SharedKeyRow({
  provider,
  ключ,
  onRevoke,
}: {
  provider: string
  ключ: SharedKey | null
  onRevoke: () => void
}) {
  const t = useT()
  const toast = useToast()
  const записать_ключ = useSetSharedKey()
  const выбрать = useSetSharedKey()
  const обновить = useRefreshSharedKeyModels()
  const модели = useSharedKeyModels(provider, !!ключ)

  const [строка, setСтрока] = useState('')
  const [меняем, setМеняем] = useState(false)
  const [беда, setБеда] = useState<string | null>(null)
  // Своё значение впереди ответа службы — то же, что в настройках человека.
  const [свежая, setСвежая] = useState<string | null>(null)

  const выбрана = свежая ?? ключ?.model ?? ''
  const список = модели.data?.models ?? []

  async function записать() {
    setБеда(null)
    try {
      await записать_ключ.mutateAsync({ provider, body: { key: строка.trim() } })
      setСтрока('')
      setМеняем(false)
      toast.success(t('admin.sharedKeys.saved'))
    } catch (е) {
      setБеда(errorText(е))
    }
  }

  return (
    <div className="flex flex-col gap-s2 rounded-sm border border-line bg-surface-2 px-s3 py-s3">
      <div className="flex flex-wrap items-center gap-s2">
        <Icon name="key" size={18} className={ключ ? 'text-ok' : 'text-muted'} />
        <span className="font-semibold text-ink-strong">{provider}</span>
        {ключ ? (
          <>
            <Chip tone="ok">{t('admin.sharedKeys.active')}</Chip>
            <span className="font-mono text-sm text-muted">…{ключ.last4}</span>
            <span className="text-xs text-muted">
              {t('admin.sharedKeys.created')}: {formatDate(ключ.created_at)},{' '}
              {t('admin.sharedKeys.createdBy')}{' '}
              {ключ.created_by_email ?? t('admin.sharedKeys.unknownUser')}
            </span>
            <div className="ml-auto flex items-center gap-s2">
              <Button variant="ghost" size="sm" onClick={() => setМеняем((было) => !было)}>
                {t('admin.sharedKeys.replace')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={onRevoke}
                aria-label={`${t('admin.sharedKeys.revoke')} ${provider}`}
              >
                <Icon name="trash" size={16} />
                {t('admin.sharedKeys.revoke')}
              </Button>
            </div>
          </>
        ) : (
          <Chip tone="muted">{t('admin.sharedKeys.noKey')}</Chip>
        )}
      </div>

      {(!ключ || меняем) && (
        <div className="flex flex-wrap items-end gap-s2">
          <Input
            label={t('admin.sharedKeys.keyLabel')}
            hint={t('admin.sharedKeys.keyHint')}
            type="password"
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            wrapperClassName="min-w-[16rem] flex-1"
            value={строка}
            onChange={(e) => setСтрока(e.target.value)}
          />
          <Button
            variant="primary"
            loading={записать_ключ.isPending}
            disabled={строка.trim().length < 8}
            onClick={() => void записать()}
          >
            <Icon name="plus" size={16} />
            {ключ ? t('admin.sharedKeys.replace') : t('admin.sharedKeys.set')}
          </Button>
        </div>
      )}
      {беда && <p className="text-sm text-err">{беда}</p>}

      {ключ && (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-end gap-s2">
            <div className="min-w-[16rem] flex-1">
              <ModelCombobox
                id={`shared-model-${provider}`}
                label={t('admin.sharedKeys.model')}
                value={выбрана}
                models={список}
                loading={модели.isLoading || выбрать.isPending}
                onChange={(значение) => {
                  setСвежая(значение)
                  выбрать.mutate(
                    { provider, body: { model: значение } },
                    {
                      onError: (е) => toast.fail(е),
                      onSettled: () => setСвежая(null),
                    },
                  )
                }}
              />
            </div>
            <Button
              variant="ghost"
              size="sm"
              loading={обновить.isPending}
              onClick={() => обновить.mutate(provider)}
            >
              <Icon name="refresh" size={16} />
              {t('admin.sharedKeys.refresh')}
            </Button>
          </div>
          <p className="text-xs text-muted">
            {модели.data?.source === 'preset'
              ? t(`settings.providers.note.${модели.data.note || 'error'}`)
              : t('admin.sharedKeys.modelHint', { n: список.length })}{' '}
            <Link
              to={`${ADMIN_HOME.replace(/\/$/, '')}/models`}
              className="text-accent no-underline hover:underline"
            >
              {t('admin.sharedKeys.modelsLink')}
            </Link>
          </p>
        </div>
      )}
    </div>
  )
}

/**
 * Потолок общего ключа по умолчанию и что служба потратила у поставщика за
 * месяц. Поле — доллары, точка или запятая; служба отказывает
 * `invalid_value` на мусор, но и сайт не шлёт то, что заведомо не число.
 */
function BudgetCard() {
  const t = useT()
  const toast = useToast()
  const бюджет = useSharedBudget()
  const поставить = useSetSharedBudget()
  const [поле, setПоле] = useState('')

  useEffect(() => {
    if (бюджет.data) setПоле(String(бюджет.data.default_cap_usd))
  }, [бюджет.data])

  if (бюджет.isLoading) return <SkeletonLines count={3} />
  if (бюджет.error) return <ErrorState error={бюджет.error} onRetry={() => void бюджет.refetch()} />
  if (!бюджет.data) return null

  const число = Number(поле.trim().replace(',', '.'))
  const годно = /^\d{1,6}([.,]\d{1,6})?$/.test(поле.trim()) && Number.isFinite(число)
  const { month } = бюджет.data
  const токены = (часть: typeof month.own) =>
    t('admin.sharedKeys.monthTokens', {
      input: formatTokens(часть.input_tokens),
      cache: formatTokens(часть.cache_hit_tokens),
      output: formatTokens(часть.output_tokens),
      calls: часть.calls,
    })
  const безЦены = month.own.unpriced_calls + month.shared.unpriced_calls

  return (
    <Card title={t('admin.sharedKeys.budgetTitle')} desc={t('admin.sharedKeys.budgetText')}>
      <form
        className="flex flex-wrap items-end gap-s3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          if (!годно) return
          поставить.mutate(число, {
            onSuccess: () => toast.success(t('admin.sharedKeys.budgetSaved')),
            onError: (е) => toast.fail(е),
          })
        }}
      >
        <Input
          label={t('admin.sharedKeys.defaultCap')}
          inputMode="decimal"
          className="font-mono"
          value={поле}
          onChange={(e) => setПоле(e.target.value)}
          error={поле.trim() !== '' && !годно ? t('admin.card.sharedCapInvalid') : undefined}
          wrapperClassName="w-[240px] max-w-full"
        />
        <Button type="submit" variant="primary" loading={поставить.isPending} disabled={!годно}>
          {t('admin.sharedKeys.budgetSave')}
        </Button>
      </form>

      <div className="flex flex-col">
        <div className="text-sm font-medium text-ink">{t('admin.sharedKeys.monthTitle')}</div>
        <Row label={t('admin.sharedKeys.monthShared')}>
          <span className="font-mono">{formatUsd(month.shared.cost_usd)}</span>
          <span className="ml-s2 text-xs text-muted">{токены(month.shared)}</span>
        </Row>
        <Row label={t('admin.sharedKeys.monthPeople')}>{month.shared_people}</Row>
        <Row label={t('admin.sharedKeys.monthOwn')}>
          <span className="font-mono">{formatUsd(month.own.cost_usd)}</span>
          <span className="ml-s2 text-xs text-muted">{токены(month.own)}</span>
        </Row>
      </div>
      {безЦены > 0 && (
        <p className="text-xs text-warn">{t('admin.sharedKeys.monthUnpriced', { n: безЦены })}</p>
      )}
    </Card>
  )
}
