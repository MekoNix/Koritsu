/**
 * models — чистая логика экрана «Модели»: цены, умолчание, подсказки, форма.
 *
 * Отдельным файлом от компонента, чтобы её можно было проверить без React
 * (`models.test.ts`) и чтобы правило «у поставщика одна модель по умолчанию»
 * было записано на сайте ровно в одном месте.
 */
import type { KnownModel, ModelPrices, SharedModel, SharedModelIn } from './modelsApi'

export const PRICE_KEYS = ['input_per_mtok', 'cache_read_per_mtok', 'output_per_mtok'] as const
export type PriceKey = (typeof PRICE_KEYS)[number]

/**
 * Цена за миллион токенов: «$0,27», «$0,028», «$15». До четырёх знаков —
 * цены DeepSeek бывают в тысячных долях доллара, и «$0,03» вместо «$0,028»
 * было бы враньём на треть.
 */
export function formatPrice(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `$${new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 4,
  }).format(value)}`
}

/** Что показать в ячейке цены: своя цена строки или унаследованная (серым). */
export type PriceCell = { text: string; inherited: boolean }

export function priceCell(row: SharedModel, key: PriceKey): PriceCell {
  const own = row[key]
  if (typeof own === 'number') return { text: formatPrice(own), inherited: false }
  return { text: formatPrice(row.effective_prices?.[key]), inherited: true }
}

/**
 * Разбор поля цены. Пусто — `null` (цена пресета), число с точкой или запятой —
 * число, всё прочее — `undefined`, то есть «так нельзя».
 */
export function parsePrice(text: string): number | null | undefined {
  const s = text.trim()
  if (s === '') return null
  if (!/^\d{1,6}([.,]\d{1,6})?$/.test(s)) return undefined
  const n = Number(s.replace(',', '.'))
  return Number.isFinite(n) ? n : undefined
}

/** Число в поле формы: запятая, как пишут по-русски. */
export function priceToField(value: number | null | undefined): string {
  return typeof value === 'number' ? String(value).replace('.', ',') : ''
}

/** Как модель зовётся на экране: подпись, а нет её — само имя модели. */
export function modelTitle(row: Pick<SharedModel, 'label' | 'model'>): string {
  return row.label.trim() || row.model
}

/** Порядок строк: поставщик, затем `position`, затем имя. */
export function sortModels(rows: readonly SharedModel[]): SharedModel[] {
  return [...rows].sort(
    (a, b) =>
      a.provider.localeCompare(b.provider) ||
      a.position - b.position ||
      a.model.localeCompare(b.model),
  )
}

/** Строки по поставщикам, в порядке `sortModels`. */
export function groupByProvider(rows: readonly SharedModel[]): Map<string, SharedModel[]> {
  const out = new Map<string, SharedModel[]>()
  for (const row of sortModels(rows)) {
    const list = out.get(row.provider) ?? []
    list.push(row)
    out.set(row.provider, list)
  }
  return out
}

/** Модель по умолчанию у поставщика, если назначена. */
export function defaultOf(rows: readonly SharedModel[], provider: string): SharedModel | null {
  return rows.find((r) => r.provider === provider && r.is_default) ?? null
}

/**
 * Назначить умолчание так, как это сделает служба: у этого поставщика — одна
 * строка, остальные снимаются; чужие поставщики не трогаются. Нужна, чтобы
 * отметка переехала сразу, а не после ответа.
 */
export function withDefault(rows: readonly SharedModel[], id: string): SharedModel[] {
  const target = rows.find((r) => r.id === id)
  if (!target) return [...rows]
  return rows.map((r) => (r.provider === target.provider ? { ...r, is_default: r.id === id } : r))
}

/**
 * Каких моделей человек на деле может выбрать у поставщика. Ни одной строки —
 * значит, служба живёт по-старому: одна модель общего ключа.
 */
export function enabledCount(rows: readonly SharedModel[], provider: string): number {
  return rows.filter((r) => r.provider === provider && r.enabled).length
}

/** Известные службе модели поставщика, которых ещё нет в списке. */
export function suggestions(
  known: readonly KnownModel[],
  rows: readonly SharedModel[],
  provider: string,
): KnownModel[] {
  const есть = new Set(rows.filter((r) => r.provider === provider).map((r) => r.model))
  return known.filter((k) => k.provider === provider && !есть.has(k.model))
}

/** Цены пресета для модели, которую набирают в форме, — подсказка в полях. */
export function knownPrices(
  known: readonly KnownModel[],
  provider: string,
  model: string,
): ModelPrices | null {
  const m = model.trim()
  return known.find((k) => k.provider === provider && k.model === m)?.prices ?? null
}

/** Поставщики для выбора: с общим ключом, из пресетов и уже заведённые. */
export function providerOptions(
  fromKeys: readonly string[],
  known: readonly KnownModel[],
  rows: readonly SharedModel[],
): string[] {
  return [
    ...new Set([...fromKeys, ...known.map((k) => k.provider), ...rows.map((r) => r.provider)]),
  ]
}

/** Форма добавления и правки. Цены — строками, как их набрали. */
export type ModelForm = {
  provider: string
  model: string
  label: string
  prices: Record<PriceKey, string>
  enabled: boolean
  is_default: boolean
}

export function emptyForm(provider: string): ModelForm {
  return {
    provider,
    model: '',
    label: '',
    prices: { input_per_mtok: '', cache_read_per_mtok: '', output_per_mtok: '' },
    enabled: true,
    is_default: false,
  }
}

export function formOf(row: SharedModel): ModelForm {
  return {
    provider: row.provider,
    model: row.model,
    label: row.label,
    prices: {
      input_per_mtok: priceToField(row.input_per_mtok),
      cache_read_per_mtok: priceToField(row.cache_read_per_mtok),
      output_per_mtok: priceToField(row.output_per_mtok),
    },
    enabled: row.enabled,
    is_default: row.is_default,
  }
}

export type FormErrors = Partial<
  Record<'provider' | 'model' | PriceKey, 'required' | 'exists' | 'price'>
>

/** Что в форме не так. Пустой объект — можно отправлять. */
export function validateForm(
  form: ModelForm,
  rows: readonly SharedModel[],
  editingId: string | null,
): FormErrors {
  const errors: FormErrors = {}
  if (!form.provider.trim()) errors.provider = 'required'
  const model = form.model.trim()
  if (!model) errors.model = 'required'
  else if (
    rows.some((r) => r.id !== editingId && r.provider === form.provider && r.model === model)
  )
    errors.model = 'exists'
  for (const key of PRICE_KEYS)
    if (parsePrice(form.prices[key]) === undefined) errors[key] = 'price'
  return errors
}

/** Тело запроса из годной формы (проверять — `validateForm`). */
export function formBody(form: ModelForm): SharedModelIn {
  return {
    provider: form.provider.trim(),
    model: form.model.trim(),
    label: form.label.trim(),
    input_per_mtok: parsePrice(form.prices.input_per_mtok) ?? null,
    cache_read_per_mtok: parsePrice(form.prices.cache_read_per_mtok) ?? null,
    output_per_mtok: parsePrice(form.prices.output_per_mtok) ?? null,
    enabled: form.enabled,
    // Выключенная модель по умолчанию — это умолчание, которого никто не получит.
    is_default: form.enabled && form.is_default,
  }
}
