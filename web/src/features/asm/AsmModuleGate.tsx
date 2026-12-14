/**
 * AsmModuleGate — экран «Ассемблера» только при модуле, который служба отдаёт.
 *
 * Модуль выключается на службе (`KORITSU_ASM_ENABLED`, на бете выключен); тогда
 * его нет в `GET /api/modules`, а `/api/asm/…` отвечает 404. Обёртка лежит своим
 * файлом, а не в `routes.tsx`: файл маршрутов экспортирует список, и компонент
 * рядом с ним ломал бы горячую перезагрузку Vite.
 */
import type { ReactNode } from 'react'

import { useModules } from '@/api/hooks'
import { NotFoundPage } from '@/app/NotFoundPage'
import { SkeletonLines } from '@/ui'

/**
 * Имя латиницей не из вкуса: правило хуков в ESLint узнаёт компонент по
 * заглавной букве, а заглавную кириллицу за таковую не считает.
 *
 * Экран области — только если служба отдаёт модуль `asm` в `GET /api/modules`.
 *
 * Пока список едет — скелетон, а не экран: экран успел бы послать запросы,
 * обречённые на 404. Список не пришёл вовсе — экран всё-таки рисуется: решать
 * «модуля нет» по сбою сети значило бы прятать модуль от человека, у которого
 * он есть.
 */
export function AsmModuleGate({ children }: { children: ReactNode }) {
  const modules = useModules()
  if (modules.isPending) {
    return (
      <div className="p-6">
        <SkeletonLines count={5} />
      </div>
    )
  }
  if (modules.data && !modules.data.some((m) => m.id === 'asm')) return <NotFoundPage />
  return <>{children}</>
}
