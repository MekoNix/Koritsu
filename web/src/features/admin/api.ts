/**
 * api — запросы админки.
 *
 * **Список людей берётся целиком.** Служба отдаёт `GET /api/admin/users` одним
 * куском (`limit` до 1000) и не умеет ни поиска, ни страниц, ни сортировки —
 * см. `packages/api/admin/routes.py`. Поэтому и поиск, и страницы считает
 * сайт (`filter.ts`), а не притворяется, что ходит за ними на службу: запрос
 * `?search=` служба молча проигнорировала бы, и человек получил бы полный
 * список под видом найденного.
 *
 * **Очередь перезапрашивается сама.** Это страница «жива ли машина», и
 * цифра, застывшая на месте, читается как поломка. Пять секунд — компромисс:
 * чаще незачем, реже уже не «сейчас».
 */
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'

import { api, keys as cacheKeys, unwrap } from '@/api'
import { withBase } from '@/lib/basePath'
import type { ProviderModels } from '@/features/settings/types'

import type {
  AdminPlan,
  AdminPlansPage,
  AdminQueue,
  AdminStats,
  AdminFilesPage,
  AdminJobDetail,
  AdminJobsFilter,
  AdminJobsPage,
  AdminUser,
  AdminUserDeleted,
  AdminUserDetail,
  AdminUsersPage,
  CreatedUser,
  SecurityEvent,
  SecurityEventsPage,
  SharedBudget,
  SharedKey,
  SharedKeyPut,
  SharedKeysPage,
  UserCreate,
  UserLlmUsage,
  UserPatch,
} from './types'

/** Сколько людей просить у службы за раз. Потолок маршрута — 1000. */
export const USERS_LIMIT = 1000

/** Как часто перезапрашивается очередь, мс. */
export const QUEUE_REFETCH_MS = 5000

/** Сколько событий безопасности показывать. Потолок маршрута — 1000. */
export const EVENTS_LIMIT = 200

/** Периоды «Обзора». Потолок маршрута — 365 дней. */
export const PERIODS = [7, 30, 90] as const
export type Period = (typeof PERIODS)[number]

export function useAdminUsers(limit = USERS_LIMIT): UseQueryResult<AdminUser[]> {
  return useQuery({
    queryKey: cacheKeys.admin.users(limit),
    queryFn: async () =>
      (await unwrap<AdminUsersPage>(api.GET('/api/admin/users', { params: { query: { limit } } })))
        .users,
  })
}

export function usePatchAdminUser() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ userId, patch }: { userId: string; patch: UserPatch }) =>
      unwrap<AdminUser>(
        api.PATCH('/api/admin/users/{user_id}', {
          params: { path: { user_id: userId } },
          body: patch,
        }),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: cacheKeys.admin.all })
      // Себе же можно снять право админа — тогда `/admin` обязан закрыться
      // сразу, а не после перезагрузки страницы.
      void qc.invalidateQueries({ queryKey: cacheKeys.me })
    },
  })
}

/**
 * Справочник планов — то, из чего выбирается план в карточке человека и из
 * чего построена вкладка «Планы».
 *
 * Он и правда справочник: `PATCH /api/admin/users` принимает **только** эти
 * имена и на любое другое отвечает `unknown_plan`. Поэтому план на сайте —
 * выпадающий список, а не поле ввода: поле ввода предлагало бы человеку
 * набрать то, за что служба откажет.
 *
 * `staleTime` большой намеренно: список планов меняется вместе с кодом службы,
 * а не по ходу работы, и перезапрашивать его на каждое открытие карточки
 * незачем.
 */
export function useAdminPlans(): UseQueryResult<AdminPlan[]> {
  return useQuery({
    queryKey: cacheKeys.admin.plans,
    queryFn: async () => (await unwrap<AdminPlansPage>(api.GET('/api/admin/plans'))).plans,
    staleTime: 10 * 60 * 1000,
  })
}

/**
 * Завести человека. В ответе — карточка и ссылка сброса пароля.
 *
 * Ссылку показывает вызывающий и один раз: открытой её служба не хранит
 * (в базе sha256), второго способа увидеть её нет.
 */
export function useCreateAdminUser() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: UserCreate) => unwrap<CreatedUser>(api.POST('/api/admin/users', { body })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: cacheKeys.admin.all })
    },
  })
}

export function useAdminQueue(): UseQueryResult<AdminQueue> {
  return useQuery({
    queryKey: cacheKeys.admin.queue,
    queryFn: () => unwrap<AdminQueue>(api.GET('/api/admin/queue')),
    refetchInterval: QUEUE_REFETCH_MS,
  })
}

/**
 * Ряды для графиков. Отдельный маршрут, а не выкладка из списка людей: тот
 * знает расход одним числом за календарный месяц и про время не говорит
 * ничего.
 */
export function useAdminStats(days: number): UseQueryResult<AdminStats> {
  return useQuery({
    queryKey: cacheKeys.admin.stats(days),
    queryFn: () => unwrap<AdminStats>(api.GET('/api/admin/stats', { params: { query: { days } } })),
  })
}

export function useSecurityEvents(
  kind: string | null,
  limit = EVENTS_LIMIT,
): UseQueryResult<SecurityEvent[]> {
  return useQuery({
    queryKey: cacheKeys.admin.security(kind, limit),
    queryFn: async () =>
      (
        await unwrap<SecurityEventsPage>(
          api.GET('/api/admin/security', {
            params: { query: kind ? { kind, limit } : { limit } },
          }),
        )
      ).events,
  })
}

// ── общие ключи службы ───────────────────────────────────────────────────────

export function useSharedKeys(): UseQueryResult<SharedKeysPage> {
  return useQuery({
    queryKey: cacheKeys.admin.sharedKeys,
    queryFn: () => unwrap<SharedKeysPage>(api.GET('/api/admin/shared-keys')),
  })
}

/**
 * Сбросить всё, что зависит от общего ключа: список админки и — у самого
 * администратора, который тоже человек со своими настройками, — ответ
 * поставщиков и списки моделей. Общий ключ меняет `has_key` и `source` у всех,
 * у кого своего ключа нет, и у него в том числе.
 */
function сбросить_общее(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: cacheKeys.admin.all })
  void qc.invalidateQueries({ queryKey: cacheKeys.keyProviders })
  void qc.invalidateQueries({ queryKey: ['provider-models'] })
}

/**
 * Завести, сменить общий ключ или сменить только его модель.
 *
 * Одна дверь на три дела, как и у службы: `key` задан — новый ключ, не задан —
 * правится модель живого.
 */
export function useSetSharedKey() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ provider, body }: { provider: string; body: SharedKeyPut }) =>
      unwrap<SharedKey>(
        api.PUT('/api/admin/shared-keys/{provider}', {
          params: { path: { provider } },
          body,
        }),
      ),
    onSuccess: () => сбросить_общее(qc),
  })
}

export function useRevokeSharedKey() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (provider: string) =>
      unwrap(
        api.DELETE('/api/admin/shared-keys/{provider}', {
          params: { path: { provider } },
        }),
      ),
    onSuccess: () => сбросить_общее(qc),
  })
}

/**
 * Модели поставщика по общему ключу. Форма та же, что у списка моделей в
 * настройках человека, — поэтому и выбирается модель тем же `ModelCombobox`.
 */
export function useSharedKeyModels(
  provider: string,
  enabled = true,
): UseQueryResult<ProviderModels> {
  return useQuery({
    queryKey: cacheKeys.admin.sharedModels(provider),
    enabled: !!provider && enabled,
    staleTime: 30 * 60_000,
    queryFn: () =>
      unwrap<ProviderModels>(
        api.GET('/api/admin/shared-keys/{provider}/models', {
          params: { path: { provider } },
        }),
      ),
  })
}

/** Перечитать список моделей мимо кэша службы: кнопка «обновить». */
export function useRefreshSharedKeyModels() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (provider: string) =>
      unwrap<ProviderModels>(
        api.GET('/api/admin/shared-keys/{provider}/models', {
          params: { path: { provider }, query: { refresh: true } },
        }),
      ),
    onSuccess: (тело, provider) => {
      qc.setQueryData(cacheKeys.admin.sharedModels(provider), тело)
    },
  })
}

// ── потолок общего ключа и расход поставщика ─────────────────────────────────

/** Потолок общего ключа по умолчанию и расход всей службы за месяц. */
export function useSharedBudget(): UseQueryResult<SharedBudget> {
  return useQuery({
    queryKey: cacheKeys.admin.sharedBudget,
    queryFn: () => unwrap<SharedBudget>(api.GET('/api/admin/shared-budget')),
  })
}

/**
 * Поставить потолок по умолчанию. Гасится весь корень админки: потолок по
 * умолчанию стоит в карточке каждого, у кого нет личного.
 */
export function useSetSharedBudget() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (usd: number) =>
      unwrap<SharedBudget>(api.PUT('/api/admin/shared-budget', { body: { default_cap_usd: usd } })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: cacheKeys.admin.all })
      void qc.invalidateQueries({ queryKey: cacheKeys.usage })
    },
  })
}

/** Расход одного человека по месяцам и по заданиям — для его карточки. */
export function useUserLlmUsage(userId: string | null): UseQueryResult<UserLlmUsage> {
  return useQuery({
    queryKey: cacheKeys.admin.userLlmUsage(userId ?? ''),
    enabled: !!userId,
    queryFn: () =>
      unwrap<UserLlmUsage>(
        api.GET('/api/admin/users/{user_id}/llm-usage', {
          params: { path: { user_id: userId ?? '' } },
        }),
      ),
  })
}

// ── карточка человека, его файлы и удаление ──────────────────────────────────

export function useAdminUser(userId: string): UseQueryResult<AdminUserDetail> {
  return useQuery({
    queryKey: cacheKeys.admin.user(userId),
    enabled: !!userId,
    queryFn: () =>
      unwrap<AdminUserDetail>(
        api.GET('/api/admin/users/{user_id}', { params: { path: { user_id: userId } } }),
      ),
  })
}

export function useRevokeUserSessions() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (userId: string) =>
      unwrap<{ revoked: number }>(
        api.POST('/api/admin/users/{user_id}/sessions/revoke', {
          params: { path: { user_id: userId } },
        }),
      ),
    onSuccess: () => void qc.invalidateQueries({ queryKey: cacheKeys.admin.all }),
  })
}

export function useDeleteAdminUser() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ userId, confirmEmail }: { userId: string; confirmEmail: string }) =>
      unwrap<AdminUserDeleted>(
        api.DELETE('/api/admin/users/{user_id}', {
          params: { path: { user_id: userId } },
          body: { confirm_email: confirmEmail },
        }),
      ),
    onSuccess: () => void qc.invalidateQueries({ queryKey: cacheKeys.admin.all }),
  })
}

export function useUserFiles(userId: string): UseQueryResult<AdminFilesPage> {
  return useQuery({
    queryKey: cacheKeys.admin.userFiles(userId),
    enabled: !!userId,
    queryFn: () =>
      unwrap<AdminFilesPage>(
        api.GET('/api/admin/users/{user_id}/files', { params: { path: { user_id: userId } } }),
      ),
  })
}

export function useDeleteUserFile() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ userId, path }: { userId: string; path: string }) =>
      unwrap(
        api.DELETE('/api/admin/users/{user_id}/files', {
          params: { path: { user_id: userId }, query: { path } },
        }),
      ),
    onSuccess: (_, { userId }) => {
      void qc.invalidateQueries({ queryKey: cacheKeys.admin.userFiles(userId) })
      void qc.invalidateQueries({ queryKey: cacheKeys.admin.user(userId) })
    },
  })
}

/** Адрес скачивания одного файла: обычная ссылка, cookie сессии едет сама. */
export function userFileUrl(userId: string, path: string): string {
  return withBase(
    `/api/admin/users/${encodeURIComponent(userId)}/files/download?path=${encodeURIComponent(path)}`,
  )
}

export function userFilesArchiveUrl(userId: string): string {
  return withBase(`/api/admin/users/${encodeURIComponent(userId)}/files/archive`)
}

/** Как часто перезапрашивать задания, пока хоть одно ждёт или работает, мс. */
export const JOBS_REFETCH_MS = 3000

const ЖИВЫЕ = new Set(['queued', 'running'])

/**
 * Задания всех людей. Пока в выдаче есть ждущее или работающее — список
 * перезапрашивается сам; всё закончилось — стоит, пока не спросят.
 */
export function useAdminJobs(filter: AdminJobsFilter): UseQueryResult<AdminJobsPage> {
  return useQuery({
    queryKey: cacheKeys.admin.jobs(filter),
    queryFn: () =>
      unwrap<AdminJobsPage>(
        api.GET('/api/admin/jobs', {
          params: {
            query: {
              status: filter.status && filter.status.length ? filter.status : undefined,
              kind: filter.kind || undefined,
              q: filter.q?.trim() || undefined,
              user_id: filter.user_id || undefined,
              since_hours: filter.since_hours || undefined,
              limit: filter.limit ?? 100,
            },
          },
        }),
      ),
    placeholderData: (prev) => prev,
    refetchInterval: (query) =>
      query.state.data?.jobs.some((j) => ЖИВЫЕ.has(j.status)) ? JOBS_REFETCH_MS : false,
  })
}

/** Одно задание с событиями; живое — перезапрашивается само. */
export function useAdminJob(jobId: string | null): UseQueryResult<AdminJobDetail> {
  return useQuery({
    queryKey: cacheKeys.admin.job(jobId ?? ''),
    enabled: !!jobId,
    queryFn: () =>
      unwrap<AdminJobDetail>(
        api.GET('/api/admin/jobs/{job_id}', { params: { path: { job_id: jobId ?? '' } } }),
      ),
    refetchInterval: (query) =>
      query.state.data && ЖИВЫЕ.has(query.state.data.status) ? JOBS_REFETCH_MS : false,
  })
}

/** Остановить чужое задание. Служба пишет это в журнал безопасности. */
export function useCancelAdminJob() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (jobId: string) =>
      unwrap<AdminJobDetail>(
        api.POST('/api/admin/jobs/{job_id}/cancel', { params: { path: { job_id: jobId } } }),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'jobs'] })
      void qc.invalidateQueries({ queryKey: ['admin', 'job'] })
      void qc.invalidateQueries({ queryKey: cacheKeys.admin.queue })
    },
  })
}
