/**
 * ChatModelPicker — выбор модели общего ключа в поле ввода чата студии.
 *
 * Данные и правила — в `modelsApi`; здесь только память выбора (по человеку,
 * в `localStorage`) и вид. На своём ключе выбора нет: подпись с моделью ключа.
 * Старая служба (`404`) или одна модель — выбора тоже нет, и чат шлёт реплики
 * без поля `model`, как раньше.
 */
import type { JSX } from 'react'

import { useT } from '@/i18n'
import { cn } from '@/lib/cn'
import { Icon } from '@/ui'

import { modelLabel, type ChatModelChoice, type ChatModelItem } from './modelsApi'

export function ChatModelPicker({
  choice,
  disabled,
  className,
}: {
  choice: ChatModelChoice
  disabled?: boolean
  className?: string
}): JSX.Element | null {
  const t = useT()
  const { mode, model, choose } = choice
  if (mode.kind === 'hidden') return null

  if (mode.kind !== 'pick') {
    const имя = mode.model ?? ''
    if (!имя) return null
    return (
      <span
        className={cn('inline-flex min-w-0 items-center gap-1 text-xs text-muted', className)}
        title={mode.kind === 'own' ? t('studioChat.model.own') : t('studioChat.model.shared')}
      >
        <Icon name={mode.kind === 'own' ? 'key' : 'agent'} size={12} className="shrink-0" />
        <span className="truncate font-mono">{choice.labelOf(имя)}</span>
      </span>
    )
  }

  return (
    <label className={cn('relative inline-flex min-w-0 items-center', className)}>
      <span className="sr-only">{t('studioChat.model.label')}</span>
      <Icon name="agent" size={12} className="pointer-events-none absolute left-2 text-agent" />
      <select
        value={model ?? ''}
        disabled={disabled}
        title={t('studioChat.model.hint')}
        onChange={(e) => choose(e.target.value)}
        className={cn(
          'h-8 min-w-0 max-w-[16rem] appearance-none truncate rounded-btn border border-line-strong bg-surface py-1 pl-6 pr-6 text-xs text-ink',
          'bg-[linear-gradient(45deg,transparent_50%,var(--muted)_50%),linear-gradient(135deg,var(--muted)_50%,transparent_50%)]',
          'bg-[length:4px_4px,4px_4px] bg-[position:calc(100%-12px)_50%,calc(100%-8px)_50%] bg-no-repeat',
          'hover:border-agent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
          'disabled:cursor-not-allowed disabled:opacity-45',
        )}
      >
        {mode.items.map((i: ChatModelItem) => (
          <option key={i.model} value={i.model}>
            {modelLabel(i, i.model)}
            {i.is_default ? ` · ${t('studioChat.model.default')}` : ''}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Тихая отметка модели на ответе агента. */
export function ModelBadge({ model, label }: { model: string; label?: string }): JSX.Element {
  const t = useT()
  return (
    <span
      className="inline-flex max-w-[14rem] items-center gap-1 truncate rounded-full border border-line bg-surface px-1.5 py-px font-mono text-[10.5px] leading-4 text-muted"
      title={t('studioChat.model.answered', { model })}
    >
      <span className="sr-only">{t('studioChat.model.answeredSr')}</span>
      <span className="truncate">{label || model}</span>
    </span>
  )
}
