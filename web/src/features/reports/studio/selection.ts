/** Выделение блоков студии: общие мелочи вида PDF и документа блоками. */

/** Модификаторы щелчка по блоку: Shift — диапазон, Ctrl/⌘ — добавить или убрать. */
export type SelectMods = { range: boolean; toggle: boolean }

export function selectMods(e: {
  shiftKey: boolean
  ctrlKey: boolean
  metaKey: boolean
}): SelectMods {
  return { range: e.shiftKey, toggle: e.ctrlKey || e.metaKey }
}

/** Щелчок по блоку выделяет его, если он не по кнопке, полю или ссылке. */
export function isPlainClick(target: EventTarget | null): boolean {
  return !(target instanceof Element && target.closest('button,a,input,textarea,[role="toolbar"]'))
}
