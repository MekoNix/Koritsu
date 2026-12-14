/**
 * ImageBlock — ЗАГЛУШКА (владелец — часть C студии). Подписи по договору; при
 * слиянии заменяется настоящими компонентами.
 */
import type { JSX } from 'react'

import { assetUrl } from './assets'

export function ImageBlock(props: {
  projectId: string
  src: string
  caption?: string
  width?: number
  editable?: boolean
  onChange?: (next: { src: string; caption?: string; width?: number }) => void
  onDelete?: () => void
}): JSX.Element {
  return (
    <figure className="my-s2 text-center">
      <img
        src={assetUrl(props.projectId, props.src)}
        alt={props.caption ?? ''}
        style={{ width: `${props.width ?? 100}%` }}
        className="mx-auto"
      />
      {props.caption && <figcaption className="mt-1 text-sm">{props.caption}</figcaption>}
    </figure>
  )
}

export function InsertImageButton(props: {
  projectId: string
  onInserted: (markdown: string) => void
}): JSX.Element | null {
  void props
  return null
}
