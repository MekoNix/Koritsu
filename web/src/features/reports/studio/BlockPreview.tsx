/**
 * BlockPreview — текст отчёта документом из блоков, с правкой по блоку.
 *
 * Показ строится элементами React из разбора `markdown.ts`, а не HTML-строкой:
 * текст отчёта пишет человек и модель, и разметкой в страницу он не попадает.
 *
 * Над блоком при наведении — панель: «Переписать с агентом» (блок уходит
 * фокусом в чат слева), «Править» (поле Markdown на месте блока), «Удалить» и
 * «Вставить ниже» (текст или картинка). Каждая правка — новая версия всего
 * значения тега (`blocks.ts`), поэтому любую можно вернуть историей тега.
 *
 * Панель (`BlockActions`) и поля правки (`Editor`, `InsertBelow`) те же и у
 * блоков поверх PDF (`PdfStudioView`). Щелчок по блоку выделяет его
 * (`selection.ts`); выделение общее с видом PDF.
 */
import { Fragment, useState, type ReactNode } from 'react'

import { useT } from '@/i18n'
import { cn } from '@/lib/cn'
import { Button, Icon, Textarea } from '@/ui'

import { ImageBlock, InsertImageButton } from './ImageBlock'
import { imageMarkdown, type Block, type BlockOp, type BlockTag } from './blocks'
import { blockKey } from './pdfMatch'
import { isPlainClick, selectMods, type SelectMods } from './selection'
import {
  parseCode,
  parseFormula,
  parseHeading,
  parseInline,
  parseList,
  parseTable,
  safeHref,
  stripQuote,
  type Inline,
  type ListItem,
} from './markdown'

// ── показ ───────────────────────────────────────────────────────────────────

function InlineView({ nodes }: { nodes: Inline[] }): ReactNode {
  return nodes.map((n, i) => {
    switch (n.t) {
      case 'text':
        return <Fragment key={i}>{n.text}</Fragment>
      case 'code':
        return (
          <code key={i} className="rounded-sm bg-surface-2 px-1 font-mono text-[0.9em]">
            {n.text}
          </code>
        )
      case 'math':
        return (
          <span key={i} className="font-mono text-[0.9em] italic">
            {n.text}
          </span>
        )
      case 'b':
        return (
          <strong key={i}>
            <InlineView nodes={n.children} />
          </strong>
        )
      case 'i':
        return (
          <em key={i}>
            <InlineView nodes={n.children} />
          </em>
        )
      case 's':
        return (
          <s key={i}>
            <InlineView nodes={n.children} />
          </s>
        )
      case 'link': {
        const href = safeHref(n.href)
        const inner = <InlineView nodes={n.children} />
        return href ? (
          <a
            key={i}
            href={href}
            target="_blank"
            rel="noreferrer noopener"
            className="text-accent underline"
          >
            {inner}
          </a>
        ) : (
          <span key={i} className="underline">
            {inner}
          </span>
        )
      }
    }
  })
}

export function Text({ text }: { text: string }) {
  return <InlineView nodes={parseInline(text)} />
}

const HEADING_CLASS: Record<number, string> = {
  1: 'text-2xl font-bold',
  2: 'text-xl font-bold',
  3: 'text-lg font-semibold',
}

/** Список: пункты с глубиной → вложенные `ul`/`ol`. */
export function ListView({ items }: { items: ListItem[] }) {
  const render = (from: number, depth: number): [ReactNode, number] => {
    const out: ReactNode[] = []
    let i = from
    const ordered = items[from]?.ordered ?? false
    const start = items[from]?.n || 1
    while (i < items.length) {
      const item = items[i] as ListItem
      if (item.depth < depth) break
      if (item.depth > depth) {
        const [nested, next] = render(i, item.depth)
        out.push(
          <li key={`n${i}`} className="list-none">
            {nested}
          </li>,
        )
        i = next
        continue
      }
      out.push(
        <li key={i}>
          <Text text={item.text} />
        </li>,
      )
      i += 1
    }
    const Tag = ordered ? 'ol' : 'ul'
    return [
      <Tag
        key={`l${from}`}
        start={ordered ? start : undefined}
        className={cn('my-1 pl-s5', ordered ? 'list-decimal' : 'list-disc')}
      >
        {out}
      </Tag>,
      i,
    ]
  }
  if (items.length === 0) return null
  return <>{render(0, items[0]?.depth ?? 0)[0]}</>
}

export function BlockView({
  block,
  projectId,
  canEdit,
  onImageChange,
  onImageDelete,
}: {
  block: Block
  projectId: string
  canEdit?: boolean
  onImageChange?: (markdown: string) => void
  onImageDelete?: () => void
}) {
  switch (block.kind) {
    case 'heading': {
      const h = parseHeading(block.text)
      return (
        <div
          role="heading"
          aria-level={h.level}
          className={cn(
            'mt-s3 font-display text-ink-strong',
            HEADING_CLASS[h.level] ?? 'text-md font-semibold',
          )}
        >
          <Text text={h.text} />
        </div>
      )
    }
    case 'list':
      return <ListView items={parseList(block.text)} />
    case 'table': {
      const tb = parseTable(block.text)
      return (
        <div className="my-1 overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                {tb.header.map((c, i) => (
                  <th
                    key={i}
                    className="border border-line-strong px-2 py-1 font-semibold"
                    style={{ textAlign: tb.align[i] ?? 'left' }}
                  >
                    <Text text={c} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tb.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((c, i) => (
                    <td
                      key={i}
                      className="border border-line-strong px-2 py-1"
                      style={{ textAlign: tb.align[i] ?? 'left' }}
                    >
                      <Text text={c} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
    case 'code': {
      const c = parseCode(block.text)
      return (
        <pre className="my-1 overflow-x-auto rounded-md bg-surface-2 p-s2 font-mono text-xs leading-relaxed">
          <code>{c.body}</code>
        </pre>
      )
    }
    case 'formula':
      return (
        <div className="my-1 overflow-x-auto text-center font-mono text-sm italic">
          {parseFormula(block.text)}
        </div>
      )
    case 'image':
      return block.image ? (
        <ImageBlock
          projectId={projectId}
          src={block.image.src}
          caption={block.image.caption}
          width={block.image.width}
          editable={canEdit}
          onChange={(next) => onImageChange?.(imageMarkdown(next))}
          onDelete={onImageDelete}
        />
      ) : null
    case 'other':
      return block.text.trimStart().startsWith('>') ? (
        <blockquote className="border-l-2 border-line-strong pl-s3 text-muted">
          <Text text={stripQuote(block.text)} />
        </blockquote>
      ) : (
        <pre className="whitespace-pre-wrap font-mono text-xs text-muted">{block.text}</pre>
      )
    default:
      return (
        <p className="my-1 whitespace-pre-line text-justify">
          <Text text={block.text} />
        </p>
      )
  }
}

// ── правка ──────────────────────────────────────────────────────────────────

export function Editor({
  initial,
  busy,
  onSave,
  onCancel,
  placeholder,
}: {
  initial: string
  busy: boolean
  onSave: (text: string) => void
  onCancel: () => void
  placeholder?: string
}) {
  const t = useT()
  const [text, setText] = useState(initial)
  const rows = Math.min(20, Math.max(3, text.split('\n').length + 1))
  return (
    <div className="flex flex-col gap-s2 rounded-md border border-accent bg-surface p-s2">
      <Textarea
        aria-label={t('studio.block.markdown')}
        value={text}
        rows={rows}
        autoFocus
        placeholder={placeholder}
        className="font-mono text-sm"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel()
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim()) onSave(text)
        }}
      />
      <div className="flex items-center gap-s2">
        <Button
          size="sm"
          variant="primary"
          loading={busy}
          disabled={!text.trim()}
          onClick={() => onSave(text)}
        >
          {t('studio.block.save')}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t('common.action.cancel')}
        </Button>
        <span className="ml-auto text-xs text-muted">{t('studio.block.markdownHint')}</span>
      </div>
    </div>
  )
}

type Mode = { kind: 'view' } | { kind: 'edit' } | { kind: 'insert' }

/**
 * Панель действий над блоком: та же у документа блоками и у блока поверх PDF.
 * Без подтверждения удаления: удаление — новая версия тега, и прежняя
 * возвращается историей тега на экране отчёта.
 */
export function BlockActions({
  busy,
  className,
  onRewrite,
  onEdit,
  onInsert,
  onDelete,
}: {
  busy: boolean
  className?: string
  onRewrite: () => void
  onEdit: () => void
  onInsert: () => void
  onDelete: () => void
}) {
  const t = useT()
  return (
    <div
      role="toolbar"
      aria-label={t('studio.block.toolbar')}
      className={cn(
        'flex gap-0.5 rounded-md border border-line bg-surface p-0.5 shadow-sm',
        className,
      )}
    >
      <Button size="sm" variant="ghost" onClick={onRewrite} title={t('studio.block.rewrite')}>
        <Icon name="agent" size={14} />
        <span className="hidden xl:inline">{t('studio.block.rewrite')}</span>
      </Button>
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        aria-label={t('studio.block.edit')}
        title={t('studio.block.edit')}
        onClick={onEdit}
      >
        <Icon name="edit" size={14} />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        aria-label={t('studio.block.insert')}
        title={t('studio.block.insert')}
        onClick={onInsert}
      >
        <Icon name="plus" size={14} />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        aria-label={t('studio.block.delete')}
        title={t('studio.block.delete')}
        disabled={busy}
        onClick={onDelete}
      >
        <Icon name="trash" size={14} />
      </Button>
    </div>
  )
}

function BlockRow({
  block,
  tagKey,
  projectId,
  canEdit,
  busy,
  focused,
  selected,
  onSelect,
  onRewrite,
  onOp,
}: {
  block: Block
  tagKey: string
  projectId: string
  canEdit: boolean
  busy: boolean
  focused: boolean
  selected: boolean
  onSelect?: (key: string, mods: SelectMods) => void
  onRewrite: (block: Block) => void
  onOp: (tagKey: string, op: BlockOp) => Promise<unknown>
}) {
  const [mode, setMode] = useState<Mode>({ kind: 'view' })
  const run = (op: BlockOp) =>
    onOp(tagKey, op)
      .then(() => setMode({ kind: 'view' }))
      .catch(() => undefined)

  return (
    <div data-block-id={block.id} data-select-key={blockKey(tagKey, block.id)}>
      {mode.kind === 'edit' ? (
        <Editor
          initial={block.text}
          busy={busy}
          onCancel={() => setMode({ kind: 'view' })}
          onSave={(text) => void run({ op: 'replace', block_id: block.id, text })}
        />
      ) : (
        <div
          className={cn(
            'group relative -mx-s2 rounded-md px-s2 py-0.5 transition-colors',
            canEdit && 'hover:bg-surface-2',
            selected && 'bg-accent-bg ring-1 ring-accent',
            focused && 'bg-agent-bg ring-1 ring-agent',
          )}
          onClick={(e) => {
            if (onSelect && isPlainClick(e.target) && !window.getSelection()?.toString()) {
              onSelect(blockKey(tagKey, block.id), selectMods(e))
            }
          }}
        >
          <BlockView
            block={block}
            projectId={projectId}
            canEdit={canEdit}
            onImageChange={(text) => void run({ op: 'replace', block_id: block.id, text })}
            onImageDelete={() => void run({ op: 'delete', block_id: block.id })}
          />
          {canEdit && (
            <BlockActions
              busy={busy}
              className="absolute -top-3 right-1 z-10 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100"
              onRewrite={() => onRewrite(block)}
              onEdit={() => setMode({ kind: 'edit' })}
              onInsert={() => setMode({ kind: 'insert' })}
              onDelete={() => void run({ op: 'delete', block_id: block.id })}
            />
          )}
        </div>
      )}
      {mode.kind === 'insert' && (
        <InsertBelow
          projectId={projectId}
          busy={busy}
          onCancel={() => setMode({ kind: 'view' })}
          onInsert={(text) => void run({ op: 'insert_after', block_id: block.id, text })}
        />
      )}
    </div>
  )
}

export function InsertBelow({
  projectId,
  busy,
  onInsert,
  onCancel,
}: {
  projectId: string
  busy: boolean
  onInsert: (text: string) => void
  onCancel: () => void
}) {
  const t = useT()
  return (
    <div className="my-s2 flex flex-col gap-s2">
      <Editor
        initial=""
        busy={busy}
        placeholder={t('studio.block.insertPlaceholder')}
        onCancel={onCancel}
        onSave={onInsert}
      />
      <div className="flex items-center gap-s2 text-xs text-muted">
        <span>{t('studio.block.orPicture')}</span>
        <InsertImageButton projectId={projectId} onInserted={onInsert} />
      </div>
    </div>
  )
}

/** Один тег Markdown отчёта документом из блоков. */
export function BlockPreview({
  projectId,
  tag,
  canEdit,
  busy,
  focusId,
  showLabel,
  selected,
  onSelect,
  onRewrite,
  onOp,
}: {
  projectId: string
  tag: BlockTag
  canEdit: boolean
  busy: boolean
  focusId?: string | null
  showLabel?: boolean
  /** Выделенные блоки отчёта (`blockKey`); выделение общее с видом PDF. */
  selected?: ReadonlySet<string>
  onSelect?: (key: string, mods: SelectMods) => void
  onRewrite: (tagKey: string, block: Block) => void
  onOp: (tagKey: string, op: BlockOp) => Promise<unknown>
}) {
  const t = useT()
  const [adding, setAdding] = useState(false)

  return (
    <section aria-label={tag.label || tag.key} className="flex flex-col gap-s1">
      {showLabel && (
        <p className="border-b border-dashed border-line pb-1 font-mono text-xs text-muted">
          {`{{${tag.key}}}`} {tag.label && tag.label !== tag.key ? `· ${tag.label}` : ''}
        </p>
      )}
      {tag.blocks.length === 0 && !adding && (
        <p className="py-s3 text-center text-sm text-muted">{t('studio.empty')}</p>
      )}
      {tag.blocks.map((b) => (
        <BlockRow
          key={b.id}
          block={b}
          tagKey={tag.key}
          projectId={projectId}
          canEdit={canEdit}
          busy={busy}
          focused={focusId === b.id}
          selected={selected?.has(blockKey(tag.key, b.id)) ?? false}
          onSelect={onSelect}
          onRewrite={(block) => onRewrite(tag.key, block)}
          onOp={onOp}
        />
      ))}
      {canEdit &&
        (adding ? (
          <InsertBelow
            projectId={projectId}
            busy={busy}
            onCancel={() => setAdding(false)}
            onInsert={(text) => {
              const last = tag.blocks[tag.blocks.length - 1]
              void onOp(tag.key, { op: 'insert_after', block_id: last?.id ?? null, text })
                .then(() => setAdding(false))
                .catch(() => undefined)
            }}
          />
        ) : (
          <div className="flex justify-center pt-s2">
            <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
              <Icon name="plus" size={14} />
              {t('studio.block.addEnd')}
            </Button>
          </div>
        ))}
    </section>
  )
}
