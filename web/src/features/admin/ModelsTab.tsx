/**
 * ModelsTab — «Модели»: какие модели общего ключа люди могут выбрать в чате
 * студии и какая из них по умолчанию.
 *
 * Правила службы (`/api/admin/shared-models`), которые экран повторяет, а не
 * придумывает:
 * - у поставщика не больше одной модели по умолчанию — отметка радиокнопкой,
 *   и служба сама снимает её с остальных;
 * - пустая цена — цена пресета; что служба посчитает на деле
 *   (`effective_prices`), показано рядом серым;
 * - ни одной строки у поставщика — всё по-старому: одна модель общего ключа
 *   (`SharedKey.model`). Это сказано прямо, иначе пустая таблица читалась бы
 *   как «моделей нет, работать не на чем».
 *
 * Выбор модели есть только в чате студии; сборка, карточки и доска берут
 * модель по умолчанию. Это написано в пояснении к карточке.
 */
import { useId, useMemo, useState } from 'react'

import { errorText, isApiError } from '@/api'
import { useT } from '@/i18n'
import { cn } from '@/lib/cn'
import {
  Button,
  Card,
  Chip,
  Dialog,
  EmptyState,
  ErrorState,
  Icon,
  Input,
  Select,
  SkeletonLines,
  Switch,
  useToast,
} from '@/ui'

import { useSharedKeys } from './api'
import {
  PRICE_KEYS,
  emptyForm,
  formBody,
  formOf,
  formatPrice,
  groupByProvider,
  knownPrices,
  modelTitle,
  priceCell,
  providerOptions,
  suggestions,
  validateForm,
  withDefault,
  type FormErrors,
  type ModelForm,
  type PriceKey,
} from './models'
import {
  isMissingRoute,
  useCreateSharedModel,
  useDeleteSharedModel,
  usePatchSharedModel,
  useSharedModels,
  type KnownModel,
  type SharedModel,
  type SharedModelPatch,
} from './modelsApi'
import { FRAME, NUM, TABLE, TD, TH } from './tableStyles'

/** Имя столбца цены в шапке и подписи поля в форме. */
const PRICE_COL: Record<PriceKey, string> = {
  input_per_mtok: 'input',
  cache_read_per_mtok: 'cache',
  output_per_mtok: 'output',
}

/** Что открыто: форма новой модели, правка строки или вопрос об удалении. */
type Окно =
  | { kind: 'add'; provider: string }
  | { kind: 'edit'; row: SharedModel }
  | { kind: 'delete'; row: SharedModel }
  | null

export function ModelsTab() {
  const t = useT()
  const toast = useToast()
  const модели = useSharedModels()
  const ключи = useSharedKeys()
  const править = usePatchSharedModel()
  const [окно, setОкно] = useState<Окно>(null)

  const items = useMemo(() => модели.data?.items ?? [], [модели.data])
  const known = useMemo(() => модели.data?.known ?? [], [модели.data])
  // Пока служба назначает умолчание, отметка уже стоит на новой строке.
  const ждём = править.isPending && править.variables.patch.is_default ? править.variables.id : null
  const строки = useMemo(() => (ждём ? withDefault(items, ждём) : items), [items, ждём])
  const группы = useMemo(() => groupByProvider(строки), [строки])
  const сКлючом = useMemo(
    () => new Map((ключи.data?.keys ?? []).map((к) => [к.provider, к])),
    [ключи.data],
  )
  const поставщики = useMemo(
    () => providerOptions(ключи.data?.providers ?? [], known, items),
    [ключи.data, known, items],
  )

  if (модели.isLoading) return <SkeletonLines count={6} />
  if (модели.error && isMissingRoute(модели.error))
    return (
      <EmptyState
        icon="agent"
        title={t('adminModels.missingTitle')}
        text={t('adminModels.missingText')}
      />
    )
  if (модели.error) return <ErrorState error={модели.error} onRetry={() => void модели.refetch()} />

  const первый = поставщики[0] ?? ''

  function патч(row: SharedModel, patch: SharedModelPatch, ok?: string) {
    править.mutate(
      { id: row.id, patch },
      {
        onSuccess: () => ok && toast.success(ok),
        onError: (е) => toast.fail(е),
      },
    )
  }

  return (
    <div className="flex flex-col gap-s4">
      <Card
        title={t('adminModels.title')}
        desc={t('adminModels.desc')}
        action={
          <Button
            variant="primary"
            size="sm"
            disabled={!первый}
            onClick={() => setОкно({ kind: 'add', provider: первый })}
          >
            <Icon name="plus" size={16} />
            {t('adminModels.add')}
          </Button>
        }
      >
        <p className="text-xs text-muted">{t('adminModels.pricesNote')}</p>
      </Card>

      {items.length === 0 && (
        <EmptyState
          icon="agent"
          title={t('adminModels.emptyTitle')}
          text={
            <>
              {t('adminModels.emptyText')}
              {[...сКлючом.values()].map((к) => (
                <span key={к.provider} className="mt-s2 block text-xs">
                  <span className="font-semibold text-ink">{к.provider}</span>:{' '}
                  {t('adminModels.legacy', {
                    model: к.model || t('adminModels.legacyPreset'),
                  })}
                </span>
              ))}
            </>
          }
          action={
            первый ? (
              <Button
                variant="secondary"
                onClick={() => setОкно({ kind: 'add', provider: первый })}
              >
                <Icon name="plus" size={16} />
                {t('adminModels.add')}
              </Button>
            ) : undefined
          }
        />
      )}

      {[...группы.entries()].map(([provider, rows]) => {
        const включено = rows.filter((r) => r.enabled).length
        const естьУмолчание = rows.some((r) => r.is_default)
        return (
          <Card
            key={provider}
            title={
              <span className="inline-flex items-center gap-s2">
                <Icon
                  name="key"
                  size={16}
                  className={сКлючом.has(provider) ? 'text-ok' : 'text-muted'}
                />
                {provider}
              </span>
            }
            desc={t('adminModels.providerCount', { enabled: включено, total: rows.length })}
            action={
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setОкно({ kind: 'add', provider })}
                aria-label={`${t('adminModels.add')}: ${provider}`}
              >
                <Icon name="plus" size={16} />
                {t('adminModels.add')}
              </Button>
            }
          >
            {!сКлючом.has(provider) && ключи.data && (
              <p className="flex items-center gap-1.5 text-xs text-warn">
                <Icon name="warning" size={14} />
                {t('adminModels.noKey')}
              </p>
            )}
            {!естьУмолчание && (
              <p className="flex items-center gap-1.5 text-xs text-warn">
                <Icon name="info" size={14} />
                {t('adminModels.noDefault')}
              </p>
            )}
            <div className={FRAME}>
              <table className={TABLE}>
                <thead>
                  <tr>
                    <th className={cn(TH, 'w-0 text-center')}>{t('adminModels.col.default')}</th>
                    <th className={TH}>{t('adminModels.col.model')}</th>
                    {PRICE_KEYS.map((key) => (
                      <th key={key} className={cn(TH, 'text-right')}>
                        {t(`adminModels.col.${PRICE_COL[key]}`)}
                      </th>
                    ))}
                    <th className={cn(TH, 'text-center')}>{t('adminModels.col.enabled')}</th>
                    <th className={cn(TH, 'text-right')}>
                      <span className="sr-only">{t('adminModels.col.actions')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <ModelRow
                      key={row.id}
                      row={row}
                      busy={править.isPending && править.variables.id === row.id}
                      onDefault={() =>
                        патч(
                          row,
                          { is_default: true },
                          t('adminModels.defaultSaved', { model: modelTitle(row) }),
                        )
                      }
                      onToggle={(enabled) => патч(row, { enabled })}
                      onEdit={() => setОкно({ kind: 'edit', row })}
                      onDelete={() => setОкно({ kind: 'delete', row })}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )
      })}

      {(окно?.kind === 'add' || окно?.kind === 'edit') && (
        <ModelDialog
          key={окно.kind === 'edit' ? окно.row.id : `add-${окно.provider}`}
          editing={окно.kind === 'edit' ? окно.row : null}
          provider={окно.kind === 'add' ? окно.provider : окно.row.provider}
          providers={поставщики}
          rows={items}
          known={known}
          onClose={() => setОкно(null)}
        />
      )}
      <DeleteDialog row={окно?.kind === 'delete' ? окно.row : null} onClose={() => setОкно(null)} />
    </div>
  )
}

function ModelRow({
  row,
  busy,
  onDefault,
  onToggle,
  onEdit,
  onDelete,
}: {
  row: SharedModel
  busy: boolean
  onDefault: () => void
  onToggle: (enabled: boolean) => void
  onEdit: () => void
  onDelete: () => void
}) {
  const t = useT()
  const title = modelTitle(row)
  // Выключить умолчание нельзя: человек без выбора получил бы модель, которой
  // нет в списке. Сначала — другое умолчание.
  const заперто = row.is_default && row.enabled
  return (
    <tr className={cn(!row.enabled && 'text-muted')}>
      <td className={cn(TD, 'text-center align-middle')}>
        <input
          type="radio"
          name={`default-${row.provider}`}
          checked={row.is_default}
          disabled={!row.enabled || busy}
          onChange={onDefault}
          aria-label={t('adminModels.makeDefault', { model: title })}
          className="h-4 w-4 cursor-pointer accent-[var(--accent)] disabled:cursor-not-allowed"
        />
      </td>
      <td className={cn(TD, 'align-middle')}>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={cn('font-medium', row.enabled ? 'text-ink-strong' : 'text-muted')}>
            {title}
          </span>
          {row.is_default && <Chip tone="accent">{t('adminModels.defaultChip')}</Chip>}
          {!row.enabled && <Chip tone="muted">{t('adminModels.disabledChip')}</Chip>}
        </div>
        {row.label.trim() && <div className="font-mono text-xs text-muted">{row.model}</div>}
      </td>
      {PRICE_KEYS.map((key) => {
        const cell = priceCell(row, key)
        return (
          <td
            key={key}
            className={cn(
              TD,
              NUM,
              'align-middle text-xs',
              cell.inherited ? 'text-muted opacity-70' : 'text-ink-strong',
            )}
            title={cell.inherited ? t('adminModels.inherited') : undefined}
          >
            {cell.text}
          </td>
        )
      })}
      <td className={cn(TD, 'text-center align-middle')}>
        <Switch
          checked={row.enabled}
          disabled={busy || заперто}
          title={заперто ? t('adminModels.defaultLocked') : undefined}
          aria-label={t('adminModels.toggle', { model: title })}
          onChange={(e) => onToggle(e.target.checked)}
        />
      </td>
      <td className={cn(TD, 'whitespace-nowrap text-right align-middle')}>
        <span className="inline-flex gap-1">
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            onClick={onEdit}
            aria-label={`${t('adminModels.edit')}: ${title}`}
            title={t('adminModels.edit')}
          >
            <Icon name="edit" size={16} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            onClick={onDelete}
            aria-label={`${t('adminModels.delete')}: ${title}`}
            title={t('adminModels.delete')}
          >
            <Icon name="trash" size={16} />
          </Button>
        </span>
      </td>
    </tr>
  )
}

/** Добавление и правка. Поставщик у заведённой модели не меняется. */
function ModelDialog({
  editing,
  provider,
  providers,
  rows,
  known,
  onClose,
}: {
  editing: SharedModel | null
  provider: string
  providers: readonly string[]
  rows: readonly SharedModel[]
  known: readonly KnownModel[]
  onClose: () => void
}) {
  const t = useT()
  const toast = useToast()
  const listId = useId()
  const создать = useCreateSharedModel()
  const править = usePatchSharedModel()
  const [form, setForm] = useState<ModelForm>(() =>
    editing ? formOf(editing) : emptyForm(provider),
  )
  const [tried, setTried] = useState(false)
  const [беда, setБеда] = useState<string | null>(null)

  const errors: FormErrors = validateForm(form, rows, editing?.id ?? null)
  const годно = Object.keys(errors).length === 0
  const пресет = knownPrices(known, form.provider, form.model)
  const подсказки = suggestions(known, rows, form.provider)
  const pending = создать.isPending || править.isPending
  const показать = (key: keyof FormErrors) =>
    errors[key] && (tried || (key !== 'model' && key !== 'provider'))
      ? t(`adminModels.form.${errors[key]}`)
      : undefined

  async function сохранить() {
    setTried(true)
    setБеда(null)
    if (!годно) return
    const body = formBody(form)
    try {
      if (editing) {
        // Поставщик у заведённой модели не меняется — его и не шлём.
        const patch: SharedModelPatch = { ...body }
        delete patch.provider
        await править.mutateAsync({ id: editing.id, patch })
        toast.success(t('adminModels.saved'))
      } else {
        await создать.mutateAsync(body)
        toast.success(t('adminModels.created'))
      }
      onClose()
    } catch (е) {
      setБеда(
        isApiError(е) && е.code === 'model_exists' ? t('adminModels.form.exists') : errorText(е),
      )
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={
        editing
          ? t('adminModels.editTitle', { model: modelTitle(editing) })
          : t('adminModels.addTitle')
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.action.cancel')}
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={`${listId}-form`}
            loading={pending}
            disabled={tried && !годно}
          >
            {t('common.action.save')}
          </Button>
        </>
      }
    >
      <form
        id={`${listId}-form`}
        noValidate
        className="flex flex-col gap-s3"
        onSubmit={(e) => {
          e.preventDefault()
          void сохранить()
        }}
      >
        <div className="grid gap-s3 sm:grid-cols-2">
          <Select
            label={t('adminModels.form.provider')}
            value={form.provider}
            disabled={!!editing}
            error={показать('provider')}
            onChange={(e) => setForm({ ...form, provider: e.target.value })}
          >
            {providers.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </Select>
          <Input
            label={t('adminModels.form.model')}
            value={form.model}
            list={listId}
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            error={показать('model')}
            onChange={(e) => setForm({ ...form, model: e.target.value })}
          />
        </div>
        <datalist id={listId}>
          {подсказки.map((k) => (
            <option key={k.model} value={k.model} />
          ))}
        </datalist>
        <p className="-mt-s2 text-xs text-muted">{t('adminModels.form.modelHint')}</p>
        {подсказки.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {подсказки.slice(0, 8).map((k) => (
              <button
                key={k.model}
                type="button"
                onClick={() => setForm({ ...form, model: k.model })}
                className={cn(
                  'rounded-full border px-2.5 py-0.5 font-mono text-xs',
                  form.model.trim() === k.model
                    ? 'border-accent bg-accent-bg text-ink-strong'
                    : 'border-line bg-surface text-muted hover:text-ink',
                )}
              >
                {k.model}
              </button>
            ))}
          </div>
        )}

        <Input
          label={t('adminModels.form.label')}
          hint={t('adminModels.form.labelHint')}
          value={form.label}
          maxLength={80}
          onChange={(e) => setForm({ ...form, label: e.target.value })}
        />

        <fieldset className="flex flex-col gap-s2">
          <legend className="mb-1 text-sm font-medium text-ink">
            {t('adminModels.form.prices')}
          </legend>
          <div className="grid gap-s3 sm:grid-cols-3">
            {PRICE_KEYS.map((key) => (
              <Input
                key={key}
                label={t(`adminModels.form.${PRICE_COL[key]}`)}
                inputMode="decimal"
                className="font-mono"
                value={form.prices[key]}
                placeholder={
                  пресет?.[key] != null
                    ? t('adminModels.form.preset', { price: formatPrice(пресет[key]) })
                    : editing?.effective_prices?.[key] != null
                      ? formatPrice(editing.effective_prices[key])
                      : '—'
                }
                error={показать(key)}
                onChange={(e) =>
                  setForm({ ...form, prices: { ...form.prices, [key]: e.target.value } })
                }
              />
            ))}
          </div>
          <p className="text-xs text-muted">{t('adminModels.form.pricesHint')}</p>
        </fieldset>

        <label className="flex items-center gap-s2 text-sm text-ink">
          <Switch
            checked={form.enabled}
            disabled={!!editing?.is_default && editing.enabled}
            onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
          />
          {t('adminModels.form.enabled')}
        </label>
        <label className="flex items-center gap-s2 text-sm text-ink">
          <input
            type="checkbox"
            className="h-4 w-4 accent-[var(--accent)]"
            checked={form.enabled && form.is_default}
            disabled={!form.enabled || (!!editing?.is_default && editing.enabled)}
            onChange={(e) => setForm({ ...form, is_default: e.target.checked })}
          />
          {t('adminModels.form.isDefault')}
        </label>
        {беда && <p className="text-sm text-err">{беда}</p>}
      </form>
    </Dialog>
  )
}

function DeleteDialog({ row, onClose }: { row: SharedModel | null; onClose: () => void }) {
  const t = useT()
  const toast = useToast()
  const удалить = useDeleteSharedModel()
  return (
    <Dialog
      open={row !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t('adminModels.deleteTitle')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.action.cancel')}
          </Button>
          <Button
            variant="danger"
            loading={удалить.isPending}
            onClick={() => {
              if (!row) return
              удалить.mutate(row.id, {
                onSuccess: () => {
                  toast.success(t('adminModels.deleted'))
                  onClose()
                },
                onError: (е) => toast.fail(е),
              })
            }}
          >
            <Icon name="trash" size={16} />
            {t('adminModels.delete')}
          </Button>
        </>
      }
    >
      {row && (
        <div className="flex flex-col gap-s2 text-sm text-ink">
          <p>{t('adminModels.deleteText', { model: modelTitle(row) })}</p>
          {row.is_default && <p className="text-warn">{t('adminModels.deleteDefault')}</p>}
        </div>
      )}
    </Dialog>
  )
}
