/**
 * Rules of the standing blame column's width. The style sheet gives the
 * default: as wide as the date a cell shows, which is also the least the
 * column can be, whatever is dragged or stored below it. A dragged width
 * replaces the default and persists. What a cell says follows the width on
 * screen: dragged narrow, a cell keeps to the date; dragged wide, it gains
 * the hash and the author.
 */
/** localStorage key of the dragged width, in whole pixels. */
export const BLAME_COLUMN_KEY = 'gp.files.blameWidth'
/** From this width up a cell shows the hash, the author and the date. */
export const BLAME_COLUMN_FULL_PX = 180
/**
 * The least width a drag or a stored value is kept at. It is a guard only:
 * on screen the column never goes below its default, the date's width.
 */
export const BLAME_COLUMN_MIN_PX = 56
/** The largest share of the code area the column may take; the code keeps the rest. */
export const BLAME_COLUMN_MAX_SHARE = 0.6

/** The widest the column may be in a frame `frameWidth` px across. */
export function blameColumnMax(frameWidth: number): number {
  return Math.max(BLAME_COLUMN_MIN_PX, Math.round(frameWidth * BLAME_COLUMN_MAX_SHARE))
}

/** A dragged width brought inside what a frame `frameWidth` px across allows. */
export function clampBlameColumnWidth(width: number, frameWidth: number): number {
  if (!Number.isFinite(width)) return BLAME_COLUMN_MIN_PX
  return Math.max(BLAME_COLUMN_MIN_PX, Math.min(blameColumnMax(frameWidth), Math.round(width)))
}

/** Whether the column's cells keep to the date. `width` is the dragged width, or null for the default. */
export function blameColumnNarrow(width: number | null): boolean {
  return width === null || width < BLAME_COLUMN_FULL_PX
}

/** The width stored under `BLAME_COLUMN_KEY`, or null when nothing usable is stored. */
export function parseBlameColumnWidth(raw: string | null): number | null {
  const n = raw === null ? NaN : Number(raw)
  return Number.isFinite(n) && n >= BLAME_COLUMN_MIN_PX ? Math.round(n) : null
}
