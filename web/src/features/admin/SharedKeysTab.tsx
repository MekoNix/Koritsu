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
 */
import { useState } from 'react'

import { errorText } from '@/api'
import { useT } from '@/i18n'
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
import { formatDate } from '@/features/settings/format'
import { ModelCombobox } from '@/features/settings/ModelCombobox'

import {
  useRefreshSharedKeyModels,
  useRevokeSharedKey,
  useSetSharedKey,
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
              : t('admin.sharedKeys.modelHint', { n: список.length })}
          </p>
        </div>
      )}
    </div>
  )
}
