/**
 * nav — вкладки админки. Одним списком на две раскладки: полоса вкладок
 * (`AdminPage`) в основной сборке и сайдбар отдельной сборки админки.
 */
import type { IconName } from '@/ui'

export type AdminTab = { to: string; key: string; icon: IconName }

export const ADMIN_TABS: readonly AdminTab[] = [
  { to: 'overview', key: 'overview', icon: 'chart' },
  { to: 'users', key: 'users', icon: 'users' },
  { to: 'plans', key: 'plans', icon: 'wallet' },
  { to: 'shared-keys', key: 'sharedKeys', icon: 'key' },
  { to: 'models', key: 'models', icon: 'agent' },
  { to: 'queue', key: 'queue', icon: 'queue' },
  { to: 'security', key: 'security', icon: 'shield' },
]
