/**
 * pdfDoc — PDF отчёта через pdf.js: раскладка текста и картинок и рисование
 * страниц в `<canvas>`.
 *
 * Модуль грузится только лениво (`import('./pdfDoc')` в `PdfStudioView`):
 * pdf.js — это мегабайт кода, и нужен он одной студии. В боевой сборке его
 * кусок не обфусцируется (`vite.config.ts`), а рабочий поток pdf.js уезжает
 * отдельным файлом как есть.
 *
 * Текстовый слой pdf.js не строится вовсе: студии нужны только координаты
 * строк, а сами строки в страницу не попадают — ни разметкой, ни текстом.
 */
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

import type { PageRect, PdfLayout, PdfTextItem } from './pdfMatch'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

export type PdfHandle = {
  layout: PdfLayout
  /** Нарисовать страницу (с 0) в холст шириной `cssWidth` CSS-пикселей. */
  render: (
    page: number,
    canvas: HTMLCanvasElement,
    cssWidth: number,
  ) => { promise: Promise<void>; cancel: () => void }
  destroy: () => void
}

type Matrix = [number, number, number, number, number, number]

const ЕДИНИЧНАЯ: Matrix = [1, 0, 0, 1, 0, 0]

function mul(m1: Matrix, m2: Matrix): Matrix {
  return pdfjs.Util.transform(m1, m2) as Matrix
}

function asMatrix(v: unknown): Matrix | null {
  if (!v || typeof (v as ArrayLike<number>).length !== 'number') return null
  const a = Array.from(v as ArrayLike<number>)
  return a.length >= 6 && a.slice(0, 6).every((x) => typeof x === 'number')
    ? (a.slice(0, 6) as Matrix)
    : null
}

/**
 * Прямоугольники картинок страницы: идём по операциям рисования и следим за
 * матрицей. Картинка — единичный квадрат под текущей матрицей. Колонтитулы
 * (верхние и нижние 7% страницы) и мелочь отброшены: логотип бланка на каждой
 * странице сбил бы порядок картинок отчёта.
 */
async function pageImages(
  page: pdfjs.PDFPageProxy,
  vp: pdfjs.PageViewport,
  index: number,
): Promise<PageRect[]> {
  const OPS = pdfjs.OPS
  const list = await page.getOperatorList()
  const out: PageRect[] = []
  const stack: Matrix[] = []
  let ctm: Matrix = ЕДИНИЧНАЯ
  const paint = new Set<number>([
    OPS.paintImageXObject,
    OPS.paintInlineImageXObject,
    OPS.paintImageMaskXObject,
  ])
  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i]
    const args = list.argsArray[i] as unknown[] | null
    if (fn === OPS.save) stack.push(ctm)
    else if (fn === OPS.restore) ctm = stack.pop() ?? ЕДИНИЧНАЯ
    else if (fn === OPS.transform) {
      const m = asMatrix(args) ?? asMatrix(args?.[0])
      if (m) ctm = mul(ctm, m)
    } else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm)
      const m = asMatrix(args?.[0])
      if (m) ctm = mul(ctm, m)
    } else if (fn === OPS.paintFormXObjectEnd) {
      ctm = stack.pop() ?? ЕДИНИЧНАЯ
    } else if (fn !== undefined && paint.has(fn)) {
      const m = mul(vp.transform as Matrix, ctm)
      const xs: number[] = []
      const ys: number[] = []
      for (const [px, py] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ] as const) {
        xs.push(m[0] * px + m[2] * py + m[4])
        ys.push(m[1] * px + m[3] * py + m[5])
      }
      const x = Math.min(...xs) / vp.width
      const y = Math.min(...ys) / vp.height
      const w = (Math.max(...xs) - Math.min(...xs)) / vp.width
      const h = (Math.max(...ys) - Math.min(...ys)) / vp.height
      if (w * h < 0.004 || y + h < 0.07 || y > 0.93) continue
      out.push({ page: index, x, y, w, h })
    }
  }
  return out
}

export async function openPdf(url: string): Promise<PdfHandle> {
  const task = pdfjs.getDocument({
    url,
    withCredentials: true,
    // Артефакт отдаётся целиком; кусками его просить незачем.
    disableRange: true,
    disableStream: true,
    enableXfa: false,
  })
  const doc = await task.promise
  try {
    const layout: PdfLayout = { pages: [], items: [], images: [] }
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p)
      const vp = page.getViewport({ scale: 1 })
      layout.pages.push({ width: vp.width, height: vp.height })
      const content = await page.getTextContent()
      for (const raw of content.items) {
        if (!('str' in raw) || !raw.str.trim()) continue
        const m = pdfjs.Util.transform(vp.transform, raw.transform) as Matrix
        const fh = Math.hypot(m[2], m[3]) || raw.height
        const item: PdfTextItem = {
          str: raw.str,
          page: p - 1,
          x: m[4] / vp.width,
          y: (m[5] - fh) / vp.height,
          w: (raw.width * vp.scale) / vp.width,
          h: (fh * 1.25) / vp.height,
        }
        layout.items.push(item)
      }
      try {
        layout.images.push(...(await pageImages(page, vp, p - 1)))
      } catch {
        // Картинки — приятное дополнение: не разобрались операции — без них.
      }
    }
    return {
      layout,
      render: (index, canvas, cssWidth) => {
        let cancelled = false
        let job: pdfjs.RenderTask | null = null
        const promise = (async () => {
          const page = await doc.getPage(index + 1)
          if (cancelled) return
          const base = page.getViewport({ scale: 1 })
          const ratio = Math.min(window.devicePixelRatio || 1, 2)
          const vp = page.getViewport({ scale: (cssWidth / base.width) * ratio })
          // Рисуем в запасной холст и переносим целиком: страница не мигает
          // белым, пока перерисовывается под новую ширину.
          const off = document.createElement('canvas')
          off.width = Math.floor(vp.width)
          off.height = Math.floor(vp.height)
          job = page.render({ canvas: off, viewport: vp })
          await job.promise
          if (cancelled) return
          canvas.width = off.width
          canvas.height = off.height
          canvas.getContext('2d')?.drawImage(off, 0, 0)
        })()
        return {
          promise: promise.catch((e: unknown) => {
            if (!cancelled) throw e
          }),
          cancel: () => {
            cancelled = true
            job?.cancel()
          },
        }
      },
      destroy: () => void task.destroy(),
    }
  } catch (e) {
    void task.destroy()
    throw e
  }
}
