/**
 * ReportChat — ЗАГЛУШКА (владелец — часть A студии). Подпись по договору;
 * при слиянии заменяется настоящим чатом.
 */
import type { JSX } from 'react'

export function ReportChat(props: {
  projectId: string
  runId: string
  focus?: { tagKey: string; blockId: string; text: string } | null
  onClearFocus?: () => void
  onDocumentChanged?: () => void
}): JSX.Element {
  return (
    <div className="flex h-full flex-col gap-s2 p-s3 text-sm text-muted">
      {props.focus && (
        <div className="rounded-md border border-line bg-agent-bg p-s2 text-xs text-agent">
          {props.focus.text.slice(0, 200)}
          <button type="button" className="ml-s2 underline" onClick={props.onClearFocus}>
            ×
          </button>
        </div>
      )}
    </div>
  )
}
