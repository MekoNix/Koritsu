/**
 * AdminSidebar — сайдбар отдельной сборки админки (`lib/adminApp`).
 *
 * Модулей сайта, пространств и настроек здесь нет: в этой сборке любой адрес
 * открывает админку, и ссылки на сайт вели бы обратно в неё же. Вместо них —
 * вкладки админки, адресами от её корня.
 */
import { NavLink } from 'react-router-dom'

import { ADMIN_TABS } from '@/features/admin/nav'
import { useT } from '@/i18n'
import { ADMIN_HOME } from '@/lib/adminApp'
import { cn } from '@/lib/cn'
import { Button, Icon } from '@/ui'

import type { SidebarProps } from './Sidebar'

const BASE = ADMIN_HOME.replace(/\/$/, '')

export function AdminSidebar({ collapsed, onToggle, mobile = false, className }: SidebarProps) {
  const t = useT()
  return (
    <aside
      className={cn(
        'flex flex-col gap-s1 bg-surface p-s3',
        mobile
          ? 'h-full w-full overflow-y-auto pb-[max(env(safe-area-inset-bottom),var(--space-3))] pt-[max(env(safe-area-inset-top),var(--space-3))]'
          : cn(
              'sticky top-0 h-screen overflow-hidden border-r border-line transition-[width] duration-200',
              collapsed ? 'w-sidebar-collapsed items-center px-2' : 'w-sidebar',
            ),
        className,
      )}
    >
      <div className={cn('flex items-center gap-s1', collapsed && 'flex-col gap-s2')}>
        <NavLink
          to={`${BASE}/overview`}
          className={cn(
            'flex h-[calc(var(--topbar-h)-var(--space-3))] items-center rounded-sm p-s2 font-display text-lg font-bold tracking-tight text-ink-strong no-underline',
            'hover:bg-surface-2 hover:text-ink-strong hover:no-underline',
            collapsed ? 'flex-none px-2' : 'min-w-0 flex-1',
          )}
        >
          <span className="truncate">
            {collapsed ? t('admin.title').slice(0, 1) : t('admin.title')}
          </span>
        </NavLink>
        {mobile ? (
          <Button
            variant="ghost"
            size="lg"
            iconOnly
            onClick={onToggle}
            aria-label={t('shell.sidebar.close')}
            className="text-muted"
          >
            <Icon name="close" size={20} />
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            onClick={onToggle}
            aria-label={collapsed ? t('shell.sidebar.expand') : t('shell.sidebar.collapse')}
            aria-expanded={!collapsed}
            className="text-muted"
          >
            <Icon name={collapsed ? 'panelOpen' : 'panelClose'} size={18} />
          </Button>
        )}
      </div>

      <nav className="flex flex-col gap-s1" aria-label={t('admin.title')}>
        {ADMIN_TABS.map((tab) => {
          const label = t(`admin.tab.${tab.key}`)
          return (
            <NavLink
              key={tab.to}
              to={`${BASE}/${tab.to}`}
              title={collapsed ? label : undefined}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-s3 whitespace-nowrap rounded-sm px-2.5 py-2 text-sm font-medium no-underline',
                  'hover:bg-surface-2 hover:text-ink hover:no-underline',
                  isActive ? 'bg-accent-bg font-semibold text-ink-strong' : 'text-muted',
                  collapsed && 'w-11 justify-center px-0 py-2.5',
                  mobile && 'min-h-[44px] text-md',
                )
              }
            >
              <Icon name={tab.icon} size={18} />
              {!collapsed && <span className="truncate">{label}</span>}
            </NavLink>
          )
        })}
      </nav>
    </aside>
  )
}
