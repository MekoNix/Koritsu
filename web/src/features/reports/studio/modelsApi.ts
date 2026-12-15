/**
 * modelsApi — какие модели доступны человеку в чате студии (`GET /api/models/chat`).
 *
 * Маршрут новый, и в `api/schema.d.ts` его пока нет: схема пересобирается после
 * слияния. Вызов идёт тем же клиентом (`api`: cookie, CSRF, 401), формы ответа
 * описаны здесь, по договору со службой.
 *
 * Правила выбора — чистыми функциями (`chatModelMode`, `resolveChatModel`),
 * чтобы проверять их без React и без сети:
 * - модели выбирают только на общем ключе и только если их больше одной;
 * - на своём ключе — подпись с моделью ключа, без выбора;
 * - выбор помнится в `localStorage` отдельно для каждого человека; если
 *   запомненную модель администратор выключил, берётся умолчание.
 * Старая служба отвечает на маршрут `404` — тогда выбора нет вовсе, а чат
 * работает как раньше (без поля `model`).
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'

import { api, isApiError, keys, unwrap } from '@/api'
import { useMe } from '@/api/hooks'
import type { KeySource } from '@/features/settings/types'

/** Модель общего ключа, открытая людям. Цен и ключей здесь нет — и не будет. */
export type ChatModelItem = { model: string; label: string; is_default: boolean }

/** Ответ `GET /api/models/chat`. */
export type ChatModelsBody = {
  /** Чьим ключом пойдёт чат: своим, общим (владельца) или никаким. */
  source: 'own' | 'shared' | 'none'
  /** Включённые модели общего ключа; пусто, если `source` не `shared`. */
  items: ChatModelItem[]
  default: string | null
  /** Модель своего ключа (`source === 'own'`). */
  own_model: string | null
}

/** Что показать в поле ввода. */
export type ChatModelMode =
  | { kind: 'hidden' }
  | { kind: 'own'; model: string }
  | { kind: 'shared'; model: string | null }
  | { kind: 'pick'; items: ChatModelItem[] }

type FetchResult = { data?: unknown; error?: unknown; response: Response }
const loose = api as unknown as { GET: (path: string) => Promise<FetchResult> }

export const chatModelsKey = [...keys.keyProviders, 'chatModels'] as const

/** Ответ службы; `null` — служба старее маршрута (404): выбора нет. */
export async function fetchChatModels(provider?: string | null): Promise<ChatModelsBody | null> {
  const query = provider ? `?provider=${encodeURIComponent(provider)}` : ''
  try {
    return normalize(await unwrap<unknown>(loose.GET(`/api/models/chat${query}`)))
  } catch (беда) {
    if (isApiError(беда) && (беда.status === 404 || беда.status === 405)) return null
    throw беда
  }
}

/** Привести ответ к форме договора: лишнее отбросить, пропуски — пустыми. */
export function normalize(raw: unknown): ChatModelsBody | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const source = r.source === 'own' || r.source === 'shared' ? r.source : 'none'
  const items = Array.isArray(r.items)
    ? r.items
        .filter(
          (i): i is Record<string, unknown> =>
            !!i && typeof i === 'object' && typeof (i as { model?: unknown }).model === 'string',
        )
        .map((i) => ({
          model: i.model as string,
          label: typeof i.label === 'string' ? i.label : '',
          is_default: i.is_default === true,
        }))
    : []
  return {
    source,
    items,
    default: typeof r.default === 'string' && r.default ? r.default : null,
    own_model: typeof r.own_model === 'string' && r.own_model ? r.own_model : null,
  }
}

export function useChatModels(provider?: string | null) {
  return useQuery({
    queryKey: [...chatModelsKey, provider ?? null],
    queryFn: () => fetchChatModels(provider),
    staleTime: 5 * 60_000,
    retry: false,
  })
}

/** Подпись модели: метка администратора, иначе имя модели. */
export function modelLabel(item: ChatModelItem | undefined, model: string): string {
  return item?.label.trim() || model
}

/** Как показать выбор модели при таком ответе службы. */
export function chatModelMode(body: ChatModelsBody | null | undefined): ChatModelMode {
  if (!body) return { kind: 'hidden' }
  if (body.source === 'own')
    return body.own_model ? { kind: 'own', model: body.own_model } : { kind: 'hidden' }
  if (body.source !== 'shared') return { kind: 'hidden' }
  if (body.items.length > 1) return { kind: 'pick', items: body.items }
  const one = body.items[0]?.model ?? body.default
  return one ? { kind: 'shared', model: one } : { kind: 'hidden' }
}

/** Умолчание общего ключа: `default`, иначе отмеченная, иначе первая. */
export function defaultChatModel(body: ChatModelsBody): string | null {
  const есть = (m: string | null | undefined) => !!m && body.items.some((i) => i.model === m)
  if (есть(body.default)) return body.default
  return body.items.find((i) => i.is_default)?.model ?? body.items[0]?.model ?? body.default
}

/**
 * Какую модель отправить со следующей репликой.
 *
 * Запомненная — если она по-прежнему в списке; выключенная или удалённая
 * администратором молча уступает умолчанию. Не общий ключ — `null`: поле
 * `model` служба тогда не ждёт.
 */
export function resolveChatModel(
  body: ChatModelsBody | null | undefined,
  remembered: string | null,
): string | null {
  if (!body || body.source !== 'shared') return null
  if (remembered && body.items.some((i) => i.model === remembered)) return remembered
  return defaultChatModel(body)
}

const PREFIX = 'koritsu.studioChat.model'

/** Ключ памяти выбора: свой у каждого человека в одном браузере. */
export function storageKey(userId: string | null | undefined): string {
  return `${PREFIX}:${userId || 'anon'}`
}

export function readRememberedModel(userId: string | null | undefined): string | null {
  try {
    return window.localStorage.getItem(storageKey(userId)) || null
  } catch {
    return null
  }
}

export function rememberModel(userId: string | null | undefined, model: string | null): void {
  try {
    if (model) window.localStorage.setItem(storageKey(userId), model)
    else window.localStorage.removeItem(storageKey(userId))
  } catch {
    // Память браузера закрыта (приватный режим) — выбор живёт до перезагрузки.
  }
}

export type ChatModelChoice = {
  mode: ChatModelMode
  /** Что отправить полем `model`; `null` — поле не слать. */
  model: string | null
  choose: (model: string) => void
  /** Подпись модели по имени — для отметки на ответе агента. */
  labelOf: (model: string) => string
}

/**
 * Выбор модели для следующей реплики.
 *
 * `endpointSource` — чьим ключом пойдёт выбранный поставщик (`ProvidersBody.source`):
 * если своим, список общего ключа к нему не относится, и выбора нет.
 */
export function useChatModelChoice(
  endpointSource?: KeySource | null,
  provider?: string | null,
): ChatModelChoice {
  const me = useMe()
  const userId = me.data?.id ?? null
  const models = useChatModels(provider)
  // Выбор этой вкладки; память браузера читается заново, когда сменился человек.
  const [picked, setPicked] = useState<{ user: string | null; model: string } | null>(null)
  const remembered = picked && picked.user === userId ? picked.model : readRememberedModel(userId)

  const body = models.data
  let mode = chatModelMode(body)
  if (
    endpointSource &&
    endpointSource !== 'shared' &&
    (mode.kind === 'pick' || mode.kind === 'shared')
  )
    mode = { kind: 'hidden' }
  const model = mode.kind === 'pick' ? resolveChatModel(body, remembered) : null
  const items = body?.items ?? []

  return {
    mode,
    model,
    choose: (m) => {
      setPicked({ user: userId, model: m })
      rememberModel(userId, m)
    },
    labelOf: (m) =>
      modelLabel(
        items.find((i) => i.model === m),
        m,
      ),
  }
}
