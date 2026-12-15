/**
 * modelsApi — модели общего ключа: какие модели люди могут выбрать в чате
 * студии и какая из них по умолчанию (`/api/admin/shared-models`).
 *
 * Типы объявлены здесь, а не взяты из `api/schema.d.ts`: маршрут появился в
 * службе одновременно с этим экраном, и схему перегенерирует тот, кто меняет
 * службу. Поэтому и клиент — тот же `api`, но без проверки пути по схеме
 * (`свободный`): пути в схеме нет, а запрос, CSRF и разбор ошибок те же.
 *
 * Старой службе маршрут незнаком — она отвечает 404, и экран говорит об этом
 * прямо (`isMissingRoute`), а не показывает «что-то сломалось».
 */
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'

import { api, isApiError, unwrap } from '@/api'

/** Три цены за миллион токенов, в долларах. */
export type ModelPrices = {
  input_per_mtok: number | null
  cache_read_per_mtok: number | null
  output_per_mtok: number | null
}

/** Строка `GET /api/admin/shared-models`. Пустая цена — цена пресета. */
export type SharedModel = ModelPrices & {
  id: string
  provider: string
  model: string
  label: string
  /** Чем служба посчитает на деле: своя цена строки, иначе пресет. */
  effective_prices: ModelPrices | null
  enabled: boolean
  is_default: boolean
  position: number
}

/** Модель, которую служба знает сама (пресет), — подсказка при добавлении. */
export type KnownModel = {
  provider: string
  model: string
  prices: ModelPrices | null
}

export type SharedModelsPage = { items: SharedModel[]; known: KnownModel[] }

/** Тело `POST`; у `PATCH` — любое подмножество. */
export type SharedModelIn = Partial<ModelPrices> & {
  provider: string
  model: string
  label?: string
  enabled?: boolean
  is_default?: boolean
}

export type SharedModelPatch = Partial<SharedModelIn>

type Ответ = Promise<{ data?: unknown; error?: unknown; response: Response }>
type Запрос = { params?: { path?: Record<string, string> }; body?: unknown }

/** Тот же клиент, но путь не сверяется со схемой: в ней его ещё нет. */
const свободный = api as unknown as {
  GET: (path: string, init?: Запрос) => Ответ
  POST: (path: string, init?: Запрос) => Ответ
  PATCH: (path: string, init?: Запрос) => Ответ
  DELETE: (path: string, init?: Запрос) => Ответ
}

/** Под `['admin', …]`, чтобы общий сброс кэша админки задевал и модели. */
export const MODELS_KEY = ['admin', 'models-list'] as const

/** Служба этого маршрута не знает: старая версия. */
export function isMissingRoute(error: unknown): boolean {
  return isApiError(error) && error.status === 404
}

export function useSharedModels(): UseQueryResult<SharedModelsPage> {
  return useQuery({
    queryKey: MODELS_KEY,
    queryFn: () => unwrap<SharedModelsPage>(свободный.GET('/api/admin/shared-models')),
    retry: (count, error) => !isMissingRoute(error) && count < 2,
  })
}

function useResetModels() {
  const qc = useQueryClient()
  return () => {
    void qc.invalidateQueries({ queryKey: MODELS_KEY })
    // Задания показывают модель — пусть подхватят новые подписи.
    void qc.invalidateQueries({ queryKey: ['admin', 'jobs'] })
  }
}

export function useCreateSharedModel() {
  const сбросить = useResetModels()
  return useMutation({
    mutationFn: (body: SharedModelIn) =>
      unwrap<SharedModel>(свободный.POST('/api/admin/shared-models', { body })),
    onSuccess: сбросить,
  })
}

export function usePatchSharedModel() {
  const сбросить = useResetModels()
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: SharedModelPatch }) =>
      unwrap<SharedModel>(
        свободный.PATCH('/api/admin/shared-models/{id}', {
          params: { path: { id } },
          body: patch,
        }),
      ),
    onSuccess: сбросить,
  })
}

export function useDeleteSharedModel() {
  const сбросить = useResetModels()
  return useMutation({
    mutationFn: (id: string) =>
      unwrap<unknown>(
        свободный.DELETE('/api/admin/shared-models/{id}', { params: { path: { id } } }),
      ),
    onSuccess: сбросить,
  })
}
