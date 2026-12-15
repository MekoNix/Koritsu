/**
 * ChatMarkdown — ответ агента в чате студии, показанный Markdown.
 *
 * Тот же разбор, что у текста отчёта (`markdown.ts`), и те же элементы показа
 * (`BlockPreview`: строчная разметка, списки, таблицы, код, формулы), только
 * плотнее: реплика в узкой колонке, а не страница документа. HTML-строки нет
 * нигде — ответ пишет модель, и разметкой в страницу он не попадает.
 */
import { cn } from '@/lib/cn'

import { BlockView, ListView, Text } from './BlockPreview'
import { parseHeading, parseList, splitMarkdown, stripQuote } from './markdown'

const HEADING: Record<number, string> = {
  1: 'text-md font-bold',
  2: 'text-md font-semibold',
}

export function ChatMarkdown({ text, className }: { text: string; className?: string }) {
  const blocks = splitMarkdown(text)
  return (
    <div
      className={cn('flex min-w-0 flex-col gap-s2 break-words text-sm leading-relaxed', className)}
    >
      {blocks.map((b, i) => {
        switch (b.kind) {
          case 'heading': {
            const h = parseHeading(b.text)
            return (
              <div
                key={i}
                role="heading"
                aria-level={Math.min(6, h.level + 2)}
                className={cn('text-ink-strong', HEADING[h.level] ?? 'text-sm font-semibold')}
              >
                <Text text={h.text} />
              </div>
            )
          }
          case 'list':
            return (
              <div key={i} className="[&_ol]:my-0 [&_ul]:my-0">
                <ListView items={parseList(b.text)} />
              </div>
            )
          case 'quote':
            return (
              <blockquote
                key={i}
                className="whitespace-pre-line border-l-2 border-line-strong pl-s2 text-muted"
              >
                <Text text={stripQuote(b.text)} />
              </blockquote>
            )
          case 'paragraph':
            return (
              <p key={i} className="whitespace-pre-line">
                <Text text={b.text} />
              </p>
            )
          default:
            // Таблица, код, формула — те же элементы, что в документе.
            return (
              <div key={i} className="min-w-0 [&_pre]:my-0">
                <BlockView block={{ id: String(i), kind: b.kind, text: b.text }} projectId="" />
              </div>
            )
        }
      })}
    </div>
  )
}
