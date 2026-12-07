/**
 * Placement and text budget for the read-only commit preview.
 *
 * The card is portalled to `document.body` and anchored to a history row. Its
 * own height is not known before it renders, so the placement is computed after
 * a measurement instead of by CSS: the card opens on the side of the row that
 * has room for it, its height is capped by that room, and it never covers the
 * row it describes. Pure math only — the card reads the rectangles.
 */

/** Gap kept between the card and its row. */
export const PREVIEW_GAP = 8
/** Gap kept between the card and the panel/viewport edge. */
export const PREVIEW_MARGIN = 8
/** Side inset that makes the card narrower than the row it belongs to. */
export const PREVIEW_INSET = 24
/** Narrowest usable card; a narrower row still gets a readable width. */
export const PREVIEW_MIN_WIDTH = 240
/** Share of the viewport height one card may occupy. */
export const PREVIEW_CAP_RATIO = 0.6
/** Shortest card worth showing; below this a panel shows no preview at all. */
export const PREVIEW_MIN_HEIGHT = 96
/** Lines of commit body shown before the card says where the rest is. */
export const PREVIEW_MAX_LINES = 16
/** Characters of commit body measured, so a huge message cannot cost layout. */
export const PREVIEW_MAX_CHARS = 2000
/** Per-row dwell before the card opens (a scan across rows opens nothing). */
export const PREVIEW_DWELL_MS = 260

export interface PreviewRect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly width: number
}

export interface PreviewViewport {
  readonly width: number
  readonly height: number
}

/** Vertical band the card must stay inside (the panel, clamped to the viewport). */
export interface PreviewBand {
  readonly top: number
  readonly bottom: number
}

export interface PreviewPlacement {
  /** Card top in viewport coordinates. */
  readonly top: number
  readonly left: number
  readonly width: number
  /** Hard height cap for this placement (the card clips, it never scrolls). */
  readonly maxHeight: number
  readonly side: 'above' | 'below'
}

const round = (value: number): number => Math.round(value)

/**
 * Place a card of `height` beside `anchor` without covering it.
 *
 * The side that fits the measured card wins; otherwise the roomier side wins and
 * the height is capped by that side's room, so the card grows toward the panel
 * edge, never over the row. A card that would have to be clipped below
 * `PREVIEW_MIN_HEIGHT` is not drawn at all: a stub that covers the row or paints
 * outside the panel is worse than no preview.
 */
export function fitPreview(anchor: PreviewRect, height: number, viewport: PreviewViewport, band: PreviewBand): PreviewPlacement | null {
  const topEdge = Math.max(band.top, 0) + PREVIEW_MARGIN
  const bottomEdge = Math.min(band.bottom, viewport.height) - PREVIEW_MARGIN
  const belowRoom = Math.max(0, bottomEdge - (anchor.bottom + PREVIEW_GAP))
  const aboveRoom = Math.max(0, anchor.top - PREVIEW_GAP - topEdge)
  const fitsBelow = height <= belowRoom
  const fitsAbove = height <= aboveRoom
  const side: 'above' | 'below' = fitsBelow || (!fitsAbove && belowRoom >= aboveRoom) ? 'below' : 'above'
  const room = side === 'below' ? belowRoom : aboveRoom
  const maxHeight = Math.min(round(viewport.height * PREVIEW_CAP_RATIO), room)
  // A card that fits is shown even in a small room; one that would have to be
  // clipped below the readable minimum is not drawn at all.
  if (height > maxHeight && maxHeight < PREVIEW_MIN_HEIGHT) return null
  const top = side === 'below'
    ? anchor.bottom + PREVIEW_GAP
    : Math.max(topEdge, anchor.top - PREVIEW_GAP - Math.min(height, maxHeight))
  const widest = Math.max(0, viewport.width - PREVIEW_MARGIN * 2)
  const width = Math.min(Math.max(PREVIEW_MIN_WIDTH, anchor.width - PREVIEW_INSET * 2), widest)
  const left = Math.min(Math.max(anchor.left + PREVIEW_INSET, PREVIEW_MARGIN), Math.max(PREVIEW_MARGIN, viewport.width - PREVIEW_MARGIN - width))
  return { top: round(top), left: round(left), width: round(width), maxHeight: round(maxHeight), side }
}

export interface PreviewBody {
  readonly text: string
  /** The card shows a prefix: the message continues past the preview. */
  readonly clipped: boolean
}

/** Cut a commit body to the card's text budget without splitting a surrogate pair. */
function cutText(input: string, limit: number): { text: string; cut: boolean } {
  if (input.length <= limit) return { text: input, cut: false }
  const last = input.charCodeAt(limit - 1)
  const end = last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit
  return { text: input.slice(0, end), cut: true }
}

/**
 * Body text as the card shows it: at most `PREVIEW_MAX_CHARS` characters and
 * `PREVIEW_MAX_LINES` lines. The detail pane owns the complete message; the
 * card says so through `clipped` instead of pretending to show all of it.
 */
export function clipPreviewBody(body: string): PreviewBody {
  if (body === '') return { text: '', clipped: false }
  const chars = cutText(body, PREVIEW_MAX_CHARS)
  const lines = chars.text.split('\n')
  if (lines.length <= PREVIEW_MAX_LINES) return { text: chars.text, clipped: chars.cut }
  return { text: lines.slice(0, PREVIEW_MAX_LINES).join('\n'), clipped: true }
}
