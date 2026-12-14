/**
 * api/types — формы ответов, которых нет в документе OpenAPI.
 *
 * Часть обработчиков службы объявлена как `-> dict`, и FastAPI записывает в
 * схему честное «объект произвольной формы». Генератор превращает это в
 * `Record<string, unknown>`, и экран, которому нужен `me.email`, вынужден
 * приводить тип у себя — то есть описывать форму заново в каждом файле.
 *
 * Поэтому формы, нужные оболочке, описаны здесь **один раз**, рядом со ссылкой
 * на место в службе, откуда они берутся. Это не второй договор: договор один и
 * лежит в службе, здесь — его прочтение. Если служба поменяет форму, ломаться
 * должно в одном файле, а не в семи.
 *
 * Что делать в областях: формы своих областей описывать так же — своим файлом
 * `features/<область>/types.ts`, не дописывая сюда.
 */

/**
 * `packages/api/accounts/routes.py: профиль()`.
 *
 * Внимание: `GET /api/auth/me` отдаёт это ВНУТРИ обёртки — `{"user": {…}}`.
 * Обёртку снимает `hooks/useMe.ts`, и снимать её больше нигде не надо.
 */
export type Me = {
  id: string
  email: string
  /**
   * Ник — имя человека на экране. Своего имени и
   * фамилии у аккаунта нет и не будет: показывается ник, почта — мелко и
   * частично скрытой (`lib/maskEmail`).
   */
  nickname: string
  plan: string
  email_confirmed: boolean
  totp_enabled: boolean
  /** Признак админа. По нему и только по нему открывается `/admin`. */
  is_admin: boolean
  /**
   * Пресет модели, выбранный человеком по умолчанию (`null` — не выбран, и
   * тогда решает правило сайта: сначала свой ключ, потом общий). Живёт в
   * профиле, а не в браузере: выбор обязан быть тем же на втором устройстве.
   */
  default_endpoint: string | null
  /** Переписывать ли агенту значения, правленные рукой человека. */
  agent_overwrite: boolean
  /**
   * Сколько раз человек менял свою картинку. Ноль — своей картинки нет, и
   * аватар рисуется из идентификатора (`ui/Avatar`). Число едет в адрес
   * картинки: служба разрешает держать её в кэше год, и без меняющегося
   * адреса замена была бы не видна самому человеку.
   */
  avatar_version: number
  created_at: string
}

/** `packages/api/modules/__init__.py: ModuleInfo.to_dict()`. */
export type ModuleInfo = {
  id: string
  /** По-английски: перевод делает интерфейс (`shell.nav.<id>`). */
  title: string
  /** Префикс маршрутов модуля, например `/api/projects`. */
  routes: string
}

/** `packages/api/runs/limits.py: Расход.наружу()` + цены видов. */
export type Usage = {
  plan: string
  limit_units: number
  spent_units: number
  remaining_units: number
  /** ISO — первое число расчётного месяца. */
  period_start: string
  /** Цена одного задания каждого вида, во внутренних единицах. */
  prices: Record<string, number>
  /** Свой расход у поставщика и потолок общего ключа за этот месяц. */
  shared_key: SharedKeySpend
}

/**
 * Расход у поставщика одной части (свой ключ или общий) за месяц:
 * `packages/api/runs/spend.py: _сумма()`. Деньги — и микродолларами, и $.
 */
export type SpendPart = {
  cost_micros: number
  cost_usd: number
  /** Все входные токены, включая попавшие в кэш. */
  input_tokens: number
  cache_hit_tokens: number
  output_tokens: number
  calls: number
  jobs: number
  /** Вызовы, у модели которых нет цены: на общем ключе посчитаны по самой
   *  дорогой известной цене поставщика, на своём — без денег. */
  unpriced_calls: number
}

/**
 * Потолок общего ключа и расход: `packages/api/runs/spend.py: сводка()`.
 * `cap_personal` есть только в админке — человеку служба его не отдаёт.
 */
export type SharedKeySpend = {
  cap_micros: number
  cap_usd: number
  cap_personal?: boolean
  spent_micros: number
  spent_usd: number
  remaining_micros: number
  remaining_usd: number
  /** Потрачено не меньше потолка: прогон на общем ключе не начнётся. */
  exhausted: boolean
  period_start: string
  own: SpendPart
  shared: SpendPart
}

/** `packages/api/notifications/service.py: карточка()`. */
export type Notification = {
  id: string
  kind: string
  job_id: string | null
  data: Record<string, unknown>
  read_at: string | null
  created_at: string
}

/** Тело `GET /api/notifications`. */
export type NotificationsPage = {
  notifications: Notification[]
  unread_count: number
}

/** `packages/api/jobs/service.py: карточка_события()` — кадр потока задания. */
export type JobEvent = {
  seq: number
  kind: string
  data: Record<string, unknown>
  at: string
}

/** Конечные состояния задания (`packages/api/jobs/models.py: TERMINAL`). */
export const TERMINAL_STATUSES = ['done', 'failed', 'cancelled'] as const
export type JobStatus = 'queued' | 'running' | (typeof TERMINAL_STATUSES)[number]

export function isTerminal(status: string | undefined): boolean {
  return !!status && (TERMINAL_STATUSES as readonly string[]).includes(status)
}
