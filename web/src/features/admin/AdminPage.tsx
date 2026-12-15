/**
 * AdminPage — оболочка админки: заголовок и вкладки.
 *
 * В сайдбаре пункта нет ни у кого: тот же SPA по `/admin`, виден только с
 * `is_admin`, плюс белый список IP на Caddy. Поэтому попасть сюда можно только
 * по прямому адресу, а право проверяет `RequireAdmin` в `routes.tsx` — и, что
 * важнее, сама служба: весь `/api/admin` закрыт зависимостью `require_admin`.
 *
 * Вкладок семь, и первая — «Обзор» с графиками: администратор, открывший
 * админку, первым делом спрашивает «что происходит», а не «покажи всех по
 * алфавиту». Список людей после этого никуда не делся — он второй.
 *
 * «Общие ключи» стоят после «Планов»: это тоже настройка того, на чём люди
 * работают, а не наблюдение за машиной, как очередь и события безопасности.
 * «Модели» — сразу за ними: какие модели общего ключа можно выбрать в чате.
 *
 * На узком экране полоса вкладок прокручивается вбок, а не переносится:
 * перенесённая вторая строка вкладок читается как второй уровень меню.
 */
import { NavLink, Outlet } from 'react-router-dom'

import { useT } from '@/i18n'
import { ADMIN_APP, ADMIN_HOME } from '@/lib/adminApp'
import { cn } from '@/lib/cn'
import { Icon } from '@/ui'

import { ADMIN_TABS as TABS } from './nav'

export function AdminPage() {
  const t = useT()
  return (
    <section className="flex flex-col gap-s4">
      <header>
        <h1 className="font-display text-xl font-bold tracking-tight text-ink-strong">
          {t('admin.title')}
        </h1>
        <p className="mt-1 max-w-[80ch] text-sm text-muted">{t('admin.subtitle')}</p>
      </header>

      {/* В отдельной сборке вкладки живут в сайдбаре. */}
      {!ADMIN_APP && (
        <nav
          className="-mx-s1 flex gap-s1 overflow-x-auto border-b border-line px-s1"
          aria-label={t('admin.title')}
        >
          {TABS.map((tab) => (
            <NavLink
              key={tab.to}
              // От корня админки, а не от текущего адреса: в отдельной сборке
              // (`lib/adminApp`) область сидит на `*`, и относительная ссылка
              // дописалась бы к открытой вкладке — `/overview/users`.
              to={`${ADMIN_HOME.replace(/\/$/, '')}/${tab.to}`}
              className={({ isActive }) =>
                cn(
                  '-mb-px inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-sm font-medium no-underline',
                  isActive
                    ? 'border-accent text-ink-strong'
                    : 'border-transparent text-muted hover:text-ink',
                )
              }
            >
              <Icon name={tab.icon} size={16} />
              {t(`admin.tab.${tab.key}`)}
            </NavLink>
          ))}
        </nav>
      )}

      <Outlet />
    </section>
  )
}
