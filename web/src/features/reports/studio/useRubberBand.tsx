/**
 * useRubberBand — выделение блоков рамкой: протянуть мышью по документу.
 *
 * Работает по разметке, а не по данным: блоком считается всякий элемент с
 * `data-select-key` внутри области, и в выделение попадает тот, чей
 * прямоугольник на экране задевает рамка. Поэтому один и тот же приём годится
 * и для прямоугольников поверх PDF, и для списка блоков, и для документа
 * блоками.
 *
 * Рамка начинается не с нажатия, а после сдвига на несколько пикселей: простой
 * щелчок остаётся щелчком. С кнопок (кроме строк списка блоков), полей, ссылок и панели действий рамка не
 * начинается вовсе. Ctrl/⌘/Shift — добавить к уже выделенному.
 */
import {
  useCallback,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'

const ПОРОГ = 6

type Band = { x0: number; y0: number; x1: number; y1: number }

export function useRubberBand(onSelect: (keys: string[], additive: boolean) => void): {
  onPointerDown: (e: PointerEvent<HTMLElement>) => void
  /** Глушит щелчок, которым кончилась рамка, — иначе он снял бы выделение. */
  onClickCapture: (e: MouseEvent) => void
  band: ReactNode
} {
  const [band, setBand] = useState<Band | null>(null)
  const swallow = useRef(false)

  const onPointerDown = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0 || e.pointerType === 'touch') return
      const target = e.target as Element
      if (
        target.closest(
          'button:not([data-select-key]),a,input,textarea,select,[role="toolbar"],[data-no-band]',
        )
      )
        return
      const root = e.currentTarget
      const x0 = e.clientX
      const y0 = e.clientY
      let active = false
      const move = (ev: globalThis.PointerEvent) => {
        if (!active && Math.hypot(ev.clientX - x0, ev.clientY - y0) < ПОРОГ) return
        if (!active) {
          active = true
          window.getSelection()?.removeAllRanges()
        }
        ev.preventDefault()
        setBand({ x0, y0, x1: ev.clientX, y1: ev.clientY })
      }
      const up = (ev: globalThis.PointerEvent) => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        window.removeEventListener('pointercancel', up)
        setBand(null)
        if (!active) return
        swallow.current = true
        setTimeout(() => (swallow.current = false), 0)
        const left = Math.min(x0, ev.clientX)
        const right = Math.max(x0, ev.clientX)
        const top = Math.min(y0, ev.clientY)
        const bottom = Math.max(y0, ev.clientY)
        const keys: string[] = []
        root.querySelectorAll<HTMLElement>('[data-select-key]').forEach((el) => {
          const r = el.getBoundingClientRect()
          if (r.width === 0 && r.height === 0) return
          if (r.left < right && r.right > left && r.top < bottom && r.bottom > top) {
            const key = el.dataset.selectKey
            if (key && !keys.includes(key)) keys.push(key)
          }
        })
        onSelect(keys, ev.ctrlKey || ev.metaKey || ev.shiftKey)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
      window.addEventListener('pointercancel', up)
    },
    [onSelect],
  )

  const onClickCapture = useCallback((e: MouseEvent) => {
    if (swallow.current) {
      swallow.current = false
      e.stopPropagation()
      e.preventDefault()
    }
  }, [])

  return {
    onPointerDown,
    onClickCapture,
    band: band ? (
      <div
        aria-hidden
        className="pointer-events-none fixed z-50 rounded-sm border border-accent bg-accent-bg opacity-70"
        style={{
          left: Math.min(band.x0, band.x1),
          top: Math.min(band.y0, band.y1),
          width: Math.abs(band.x1 - band.x0),
          height: Math.abs(band.y1 - band.y0),
        }}
      />
    ) : null,
  }
}
