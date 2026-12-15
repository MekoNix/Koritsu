import type { SharedKeySpend, SpendPart } from '@/api'

/**
 * types — формы ответов админки. Служба объявляет их как `-> dict`, поэтому в
 * OpenAPI у них «объект произвольной формы»; здесь их прочтение, со ссылкой на
 * место в службе.
 */

/** `packages/api/admin/service.py: карточка_человека()`. */
export type AdminUser = {
  id: string
  email: string
  /** Ник: имя человека на экране. */
  nickname: string
  plan: string
  is_admin: boolean
  /** Личные лимиты поверх плановых. Пусто — берутся значения плана. */
  limits: Record<string, unknown>
  quota_bytes: number
  bytes_used: number
  /** Расход за календарный месяц во внутренних единицах. */
  spent_units: number
  /**
   * Настоящий расход у поставщика за месяц (свой и общий ключ раздельно) и
   * потолок общего ключа: `packages/api/runs/spend.py: сводка()`.
   */
  llm_spend?: SharedKeySpend | null
  email_confirmed: boolean
  created_at: string | null
  /** Аккаунт удалён (мягко) — человек убрал себя сам. */
  deleted_at: string | null
  /**
   * Аккаунт заблокирован администратором службы. Не то же, что `deleted_at`, и
   * не то же, что замок за перебор пароля: этот снимает только администратор.
   */
  blocked_at: string | null
  /** Аккаунт стёрт администратором: от строки осталось надгробие без почты и ника. */
  erased?: boolean
}

/** Тело `GET /api/admin/users`. */
export type AdminUsersPage = { users: AdminUser[] }

/** `packages/api/admin/service.py: очередь()`. */
export type AdminQueue = {
  queued: number
  running: number
  by_kind: Record<string, { queued: number; running: number }>
  slots: { per_machine: number; per_user: number }
  workers: {
    worker_id: string | null
    job_id: string
    kind: string
    /** Сколько секунд назад воркер бился. `null` — не бился ни разу. */
    heartbeat_age_s: number | null
  }[]
  /** Через сколько секунд без сердцебиения воркер считается потерянным. */
  lost_after_s: number
}

/** `packages/api/admin/service.py: карточка_события()`. */
export type SecurityEvent = {
  id: string
  user_id: string | null
  ip: string
  kind: string
  detail: Record<string, unknown>
  created_at: string | null
}

/** Тело `GET /api/admin/security`. */
export type SecurityEventsPage = { events: SecurityEvent[] }

/** Точка ряда по дням из `GET /api/admin/stats`. */
export type StatsDay = { day: string; units: number }

/** Точка ряда регистраций. Поле другое, поэтому и тип другой. */
export type StatsRegistration = { day: string; count: number }

/** Задания периода одного вида: сколько всего и сколько упало. */
export type StatsKind = { kind: string; count: number; failed: number }

/** `packages/api/admin/service.py: сводка()` — ряды для графиков «Обзора». */
export type AdminStats = {
  /** Сколько дней в ряду. Ряд плотный: дни идут подряд, включая пустые. */
  days: number
  /** Начало периода, 00:00 UTC первого дня. */
  since: string
  usage_by_day: StatsDay[]
  jobs_by_kind: StatsKind[]
  registrations_by_day: StatsRegistration[]
  /** Сколько людей запускало за период хоть что-то (не «сколько заведено»). */
  active_users: number
}

/** Тело `PATCH /api/admin/users/{user_id}` (`UserPatchIn`). */
export type UserPatch = {
  /** Только имя из справочника (`GET /api/admin/plans`); иное — `unknown_plan`. */
  plan?: string
  is_admin?: boolean
  /**
   * Заменяются целиком: не заданное поле — не «оставить», а «убрать».
   * `shared_usd_monthly` — личный потолок общего ключа в долларах.
   */
  limits?: Record<string, number>
  /** Заблокировать или разблокировать. Блокировка отзывает все сессии. */
  blocked?: boolean
}

/** Строка справочника планов: `packages/api/runs/limits.py: справочник()`. */
export type AdminPlan = {
  plan: string
  /** Месячный потолок расхода во внутренних единицах. */
  monthly_units: number
  /** Квота места на томе, байт. */
  quota_bytes: number
}

/** Тело `GET /api/admin/plans`. */
export type AdminPlansPage = { plans: AdminPlan[] }

/** Тело `POST /api/admin/users` (`UserCreateIn`). */
export type UserCreate = {
  email: string
  plan?: string
  /** Не названный — берётся из почты службой. */
  nickname?: string
}

/**
 * Ответ `POST /api/admin/users`: карточка и ссылка сброса.
 *
 * `reset_url` показывается **один раз**: открытой её служба нигде не хранит
 * (в базе только sha256), и второго способа её увидеть нет — как у строки
 * ключа для скриптов.
 */
export type CreatedUser = { user: AdminUser; reset_url: string }

/**
 * `packages/api/keys/models.py: SharedKey.to_dict()` — общий ключ службы по
 * одному поставщику. Самого ключа здесь нет и не будет: только четыре
 * последних знака.
 */
export type SharedKey = {
  id: string
  provider: string
  last4: string
  /** Модель общего ключа. Пусто — умолчание пресета. */
  model: string
  created_at: string | null
  updated_at: string | null
  /** Кто из администраторов завёл. `null` — его аккаунта больше нет. */
  created_by: string | null
  created_by_email: string | null
}

/** Тело `GET /api/admin/shared-keys`: живые ключи и для кого их можно завести. */
export type SharedKeysPage = { providers: string[]; keys: SharedKey[] }

/** Тело `PUT /api/admin/shared-keys/{provider}`. Не заданное — не трогается. */
export type SharedKeyPut = { key?: string; model?: string }

/** Итог месяца всей службы: `packages/api/runs/spend.py: итог_месяца()`. */
export type SpendMonth = {
  own: SpendPart
  shared: SpendPart
  /** Сколько людей запускало хоть что-то на общем ключе. */
  shared_people: number
  period_start: string
}

/** Тело `GET`/`PUT /api/admin/shared-budget`. */
export type SharedBudget = {
  default_cap_micros: number
  /** Потолок общего ключа по умолчанию, $ в месяц. 0 — общего ключа нет. */
  default_cap_usd: number
  month: SpendMonth
}

/** Строка расхода одного задания: `packages/api/runs/models.py: LlmUsage.to_dict()`. */
export type LlmUsageJob = {
  job_id: string | null
  project_id: string | null
  kind: string
  period_at: string | null
  provider: string
  model: string
  key_source: string
  calls: number
  estimated_calls: number
  unpriced_calls: number
  input_tokens: number
  cache_hit_tokens: number
  output_tokens: number
  cost_micros: number
  cost_usd: number
  /** Прогон остановлен потолком общего ключа посреди работы. */
  budget_stopped: boolean
}

/** Тело `GET /api/admin/users/{user_id}/llm-usage`. */
export type UserLlmUsage = {
  user_id: string
  summary: SharedKeySpend
  months: ({ month: string } & Record<'own' | 'shared', SpendPart>)[]
  jobs: LlmUsageJob[]
}

/** Сессия сайта человека: `packages/api/admin/users.py: подробно()`. */
export type AdminSession = {
  id: string
  created_at: string | null
  last_seen_at: string | null
  expires_at: string | null
  revoked_at: string | null
  user_agent: string
  ip: string
  active: boolean
}

export type AdminApiToken = {
  id: string
  name: string
  prefix: string
  scopes: string[]
  created_at: string | null
  last_used_at: string | null
  revoked_at: string | null
}

export type AdminModelKey = {
  id: string
  provider: string
  last4: string
  model: string
  created_at: string | null
  revoked_at: string | null
}

export type AdminWorkspace = {
  id: string
  name: string
  personal: boolean
  owner: boolean
  role: string
  status?: string
  members: number | null
  deleted_at: string | null
}

export type AdminProject = {
  id: string
  name: string
  module: string
  workspace_id: string
  workspace_name: string | null
  created_at: string | null
  updated_at: string | null
  deleted_at: string | null
  bytes: number
}

export type AdminTemplate = { id: string; name: string; bytes: number; created_at: string | null }

export type AdminJob = {
  id: string
  kind: string
  status: string
  project_id: string | null
  spent_units: number
  created_at: string | null
  finished_at: string | null
}

/** Тело `GET /api/admin/users/{user_id}`. */
export type AdminUserDetail = {
  user: AdminUser
  sessions: AdminSession[]
  api_tokens: AdminApiToken[]
  model_keys: AdminModelKey[]
  workspaces: AdminWorkspace[]
  projects: AdminProject[]
  /** Работы других людей в пространствах этого человека: уйдут при удалении. */
  others_projects_in_workspaces: number
  templates: AdminTemplate[]
  jobs: AdminJob[]
  erased: boolean
}

export type AdminFileKind = 'material' | 'artifact' | 'upload' | 'template' | 'avatar' | 'internal'

/** Файл человека на томе: путь — от его каталога. */
export type AdminFile = {
  path: string
  name: string
  /** Имя, под которым файл знает человек (оригинал материала, артефакт, шаблон). */
  label: string | null
  kind: AdminFileKind
  size: number
  modified_at: string
  project_id: string | null
  project_name: string | null
  /** Что внутри артефакта по первым байтам: `docx`, `pdf`, `png`, … */
  content_type?: string | null
  /** Какая сборка положила артефакт (по строкам заданий `build`). */
  build?: AdminFileBuild | null
}

export type AdminFileBuild = {
  job_id: string
  report_id: string | null
  report_name: string | null
  report_n: number | null
  built_at: string | null
  role: 'docx' | 'pdf' | 'preview' | string
}

/** Тело `GET /api/admin/users/{user_id}/files`. */
export type AdminFilesPage = { user_id: string; files: AdminFile[]; total_bytes: number }

/** Ответ `DELETE /api/admin/users/{user_id}`. */
export type AdminUserDeleted = {
  deleted: boolean
  user_id: string
  removed: Record<string, number>
  others_projects: number
}

export type AdminJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

/** Расход поставщика одним заданием (`llm_usage`), если задание звало модель. */
export type AdminJobUsage = {
  provider: string
  model: string
  key_source: string
  calls: number
  input_tokens: number
  output_tokens: number
  cost_micros: number
  cost_usd: number
  budget_stopped: boolean
}

/** Строка `GET /api/admin/jobs`: задание любого человека. */
export type AdminJobRow = {
  id: string
  kind: string
  status: AdminJobStatus | string
  project_id: string | null
  progress: { step?: number; total?: number; note?: string } | null
  result: Record<string, unknown> | null
  error: { code?: string; message?: string } | null
  spent_units: number
  cancel_requested: boolean
  created_at: string | null
  started_at: string | null
  finished_at: string | null
  user: { id: string; email: string | null; nickname: string | null }
  project_name: string | null
  project_module: string | null
  report_id: string | null
  report_name: string | null
  /** Реплика студии отчёта (`report_chat_messages.job_id`). */
  studio: boolean
  duration_s: number | null
  wait_s: number | null
  attempt: number
  worker_id: string | null
  heartbeat_at: string | null
  usage: AdminJobUsage | null
  /**
   * Модель, на которой задание звало поставщика (из `llm_usage`). Поле новое:
   * старая служба его не шлёт — тогда модель берётся из `usage`.
   */
  model?: string | null
}

export type AdminJobsPage = {
  jobs: AdminJobRow[]
  counts: Record<AdminJobStatus, number>
  kinds: string[]
}

export type AdminJobEvent = {
  seq: number
  kind: string
  data: Record<string, unknown>
  at: string | null
}

/** Тело `GET /api/admin/jobs/{id}`. */
export type AdminJobDetail = AdminJobRow & {
  payload: Record<string, unknown>
  events: AdminJobEvent[]
}

export type AdminJobsFilter = {
  status?: AdminJobStatus[]
  kind?: string
  q?: string
  user_id?: string
  since_hours?: number
  limit?: number
}
