/**
 * tableStyles — вид таблиц админки одной строкой на всех.
 *
 * Раньше каждая вкладка держала свои `TH`/`TD`, и они разъехались: где-то
 * шапка переносилась, где-то нет, отступы ячеек были разные. Классы — в `.ts`,
 * а не в `parts.tsx`: файл компонентов, экспортирующий ещё и строки, ломает
 * горячую перезагрузку (`react-refresh/only-export-components`).
 */

/** Рамка вокруг таблицы: прокрутка вбок на узком экране, а не сжатые столбцы. */
export const FRAME = 'overflow-x-auto rounded-md border border-line bg-surface'

/** Сама таблица. Последняя строка без нижней черты — её даёт рамка. */
export const TABLE =
  'w-full border-separate border-spacing-0 text-sm [&_tbody_tr:last-child>td]:border-b-0'

/** Ячейка шапки. */
export const TH =
  'whitespace-nowrap border-b border-line bg-surface px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted'

/** Ячейка тела. */
export const TD = 'border-b border-line px-3 py-2 align-top'

/** Ячейка с числом или деньгами: вправо, моноширинно, цифры одной ширины. */
export const NUM = 'whitespace-nowrap text-right font-mono tabular-nums'

/** Строка, которая открывает что-то по щелчку. */
export const ROW_LINK = 'cursor-pointer hover:bg-surface-2 focus-visible:bg-surface-2'

/** Ячейка плотной таблицы: карточка человека, где таблиц несколько подряд. */
export const TD_COMPACT = 'border-b border-line px-3 py-1.5 align-top'
