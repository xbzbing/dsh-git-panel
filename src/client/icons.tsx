/** Minimal inline SVG icons (currentColor) — plus the one full-paint glyph,
 * PluginIcon, which carries the package icon.svg artwork instead. */
import { createElement as h, useId } from 'react'
import type { JSX } from 'react'

/** Glyph props. `className` lets a host (e.g. the sidebar guide card) apply
 * its own alignment or theme classes; dropping it would break that styling. */
export interface IconProps { readonly size?: number; readonly className?: string }
export type SyncDirection = 'ahead' | 'behind'

/** Shared glyphs: the tag outline and the star, reused by the branch-row icons. */
const TAG_PATH = 'M2 7V3h4l8 8-4 4z'
const STAR_PATH = 'M8 1.8l1.76 3.57 3.94.57-2.85 2.78.67 3.92L8 10.78l-3.52 1.85.67-3.92L2.3 5.94l3.94-.57z'

/** `hidden` marks a purely decorative glyph: its label lives on the wrapper. */
export function svg(
  path: JSX.Element | JSX.Element[],
  size = 15,
  hidden = false,
  className?: string,
  attrs?: Record<string, string | number | boolean>,
): JSX.Element {
  return h('svg', {
    width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
    ...(hidden ? { 'aria-hidden': true } : {}),
    ...(className !== undefined ? { className } : {}),
    ...attrs,
  }, path)
}

/** The two outlines of a plain file. Shared with the file tree's FileTypeIcon
 * so the tree and the file lists can never drift into drawing different
 * documents; the marker attribute stays with each caller. */
export const FILE_GLYPH_PATHS: JSX.Element[] = [
  h('path', { key: 'a', d: 'M4 2h5l3 3v9H4z' }),
  h('path', { key: 'b', d: 'M9 2v3h3' }),
]

/** The closed-folder outline, shared the same way. */
export const FOLDER_CLOSED_GLYPH_PATHS: JSX.Element[] = [
  h('path', { key: 'folder', d: 'M2 4.6h4l1.4 1.9H14v5.9H2z' }),
]

export function CommitIcon({ size, className }: IconProps): JSX.Element {
  return svg([h('circle', { key: 'c', cx: 8, cy: 8, r: 2.4 }), h('line', { key: 'l1', x1: 8, y1: 1.5, x2: 8, y2: 5.6 }), h('line', { key: 'l2', x1: 8, y1: 10.4, x2: 8, y2: 14.5 })], size, false, className)
}

export function DiffIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M4 2v8' }), h('path', { key: 'b', d: 'M2 4h4' }), h('circle', { key: 'c', cx: 4, cy: 12, r: 1.6 }), h('circle', { key: 'd', cx: 12, cy: 4, r: 1.6 }), h('path', { key: 'e', d: 'M12 6v4' }), h('path', { key: 'f', d: 'M10 12h4' })], size)
}

/** Stacked files with +/−: review navigation when the platform glyph is absent.
 * Distinct from both the branch-shaped diff glyph and composer quote arrow. */
export function ReviewFallbackIcon({ size, className }: IconProps): JSX.Element {
  return svg([
    h('path', { key: 'back', d: 'M5.5 5V2.5h7v9h-2' }),
    h('rect', { key: 'front', x: 2.5, y: 5, width: 8, height: 9, rx: 1.3 }),
    h('path', { key: 'plus', d: 'M6.5 7v3M5 8.5h3' }),
    h('path', { key: 'minus', d: 'M5 11.5h3' }),
  ], size, true, className, { 'data-files-diff': '' })
}

/** Single-side preview of the old file: a page whose left pane is filled. */
export function BeforeIcon({ size, className }: IconProps): JSX.Element {
  return svg([
    h('rect', { key: 'f', x: 2.2, y: 2.8, width: 11.6, height: 10.4, rx: 1.5 }),
    h('path', { key: 'd', d: 'M8 2.8v10.4' }),
    h('path', { key: 'b', d: 'M3.4 4.1h3.3v7.8H3.4z', fill: 'currentColor', stroke: 'none' }),
  ], size, true, className)
}

/** Single-side preview of the new file: the same page with its right pane filled. */
export function AfterIcon({ size, className }: IconProps): JSX.Element {
  return svg([
    h('rect', { key: 'f', x: 2.2, y: 2.8, width: 11.6, height: 10.4, rx: 1.5 }),
    h('path', { key: 'd', d: 'M8 2.8v10.4' }),
    h('path', { key: 'b', d: 'M9.3 4.1h3.3v7.8H9.3z', fill: 'currentColor', stroke: 'none' }),
  ], size, true, className)
}

export function BranchIcon({ size }: IconProps): JSX.Element {
  return svg([h('circle', { key: 'a', cx: 4, cy: 3, r: 1.6 }), h('circle', { key: 'b', cx: 4, cy: 13, r: 1.6 }), h('circle', { key: 'c', cx: 12, cy: 5, r: 1.6 }), h('path', { key: 'd', d: 'M4 4.6v6.8' }), h('path', { key: 'e', d: 'M12 6.6c0 3-4 2.4-8 4' })], size)
}

/** Two branch lines converging into one — merge one ref into the current one. */
export function MergeIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('circle', { key: 'a', cx: 4, cy: 3, r: 1.6 }),
    h('circle', { key: 'b', cx: 4, cy: 13, r: 1.6 }),
    h('circle', { key: 'c', cx: 12, cy: 8, r: 1.6 }),
    h('path', { key: 'd', d: 'M4 4.6V6c0 2.2 1.8 2 4 2h2.4' }),
    h('path', { key: 'e', d: 'M4 11.4V8h6.4' }),
  ], size)
}

/** A commit dot with an arrow leaving it — take this commit's change
 * elsewhere (cherry-pick). */
export function CherryPickIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('circle', { key: 'a', cx: 4, cy: 11.5, r: 1.8 }),
    h('path', { key: 'b', d: 'M4 9.7V5a2 2 0 0 1 2-2h4.6' }),
    h('path', { key: 'c', d: 'M9.4 1.5L11.6 3L9.4 4.5' }),
  ], size)
}

/** One repository splitting into several checkouts — a linked worktree row. */
export function WorktreeIcon({ size }: IconProps): JSX.Element {
  return svg([h('circle', { key: 'a', cx: 8, cy: 2.6, r: 1.6 }), h('path', { key: 'b', d: 'M8 4.2v2.2' }), h('path', { key: 'c', d: 'M8 6.4L4.4 9.2' }), h('path', { key: 'd', d: 'M8 6.4l3.6 2.8' }), h('circle', { key: 'e', cx: 3.4, cy: 11.8, r: 1.6 }), h('circle', { key: 'f', cx: 12.6, cy: 11.8, r: 1.6 })], size)
}

function tagGlyph(size: number | undefined, hidden = false): JSX.Element {
  return svg([h('path', { key: 'a', d: TAG_PATH }), h('circle', { key: 'b', cx: 4.5, cy: 5.5, r: 0.8, fill: 'currentColor' })], size, hidden)
}

/** Crosshair on a point: take this thing to where it can be found — the
 * commit in the Git overview. Decorative: the button that carries it owns
 * the label. */
export function LocateIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('circle', { key: 'ring', cx: 8, cy: 8, r: 4.2 }),
    h('circle', { key: 'dot', cx: 8, cy: 8, r: 1.1, fill: 'currentColor', stroke: 'none' }),
    h('path', { key: 'n', d: 'M8 1.2v2.2' }),
    h('path', { key: 's', d: 'M8 12.6v2.2' }),
    h('path', { key: 'w', d: 'M1.2 8h2.2' }),
    h('path', { key: 'e', d: 'M12.6 8h2.2' }),
  ], size, true)
}

export function TagIcon({ size }: IconProps): JSX.Element {
  return tagGlyph(size)
}

export function ChevronIcon({ size, open }: IconProps & { open?: boolean }): JSX.Element {
  return svg([h('path', { key: 'a', d: open ? 'M3 6l5 5 5-5' : 'M6 3l5 5-5 5' })], size)
}

export function ChevronDownIcon({ size, className }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M3 6l5 5 5-5' })], size, true, className, { 'data-chevron': '' })
}

export function CompareSplitIcon({ size, className }: IconProps): JSX.Element {
  return svg([
    h('rect', { key: 'frame', x: 2, y: 2.5, width: 12, height: 11, rx: 1.6 }),
    h('path', { key: 'split', d: 'M8 2.5v11' }),
  ], size, true, className, { 'data-compare-split': '' })
}

export function FolderClosedIcon({ size, className }: IconProps): JSX.Element {
  return svg(FOLDER_CLOSED_GLYPH_PATHS, size, true, className, { 'data-folder': 'closed' })
}

export function FolderOpenIcon({ size, className }: IconProps): JSX.Element {
  return svg([h('path', { key: 'folder', d: 'M2 4.6h4l1.4 1.9H14l-1.1 5.9H2z' })], size, true, className, { 'data-folder': 'open' })
}

export function CloseIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M4 4l8 8M12 4l-8 8' })], size)
}

/** Success mark for the copy confirmation — decorative: the wrapper button
 * carries the label. */
export function CheckIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M3 8.4l3.3 3.3L13 4.8' })], size, true)
}

/** Copy glyph: a sheet behind another, on the same 16px stroke grid as the rest.
 * Decorative — the button that carries it owns the label and the live text. */
export function CopyIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('rect', { key: 'a', x: 5.5, y: 2, width: 8, height: 9, rx: 1.6 }),
    h('path', { key: 'b', d: 'M10.5 13v.6A1.4 1.4 0 0 1 9.1 15H3.9A1.4 1.4 0 0 1 2.5 13.6V6.9A1.4 1.4 0 0 1 3.9 5.5h1.6' }),
  ], size, true)
}

/** Expand-to-fullscreen glyph: four corner brackets. */
export function FullscreenIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('path', { key: 'a', d: 'M2 6V2h4' }),
    h('path', { key: 'b', d: 'M10 2h4v4' }),
    h('path', { key: 'c', d: 'M14 10v4h-4' }),
    h('path', { key: 'd', d: 'M6 14H2v-4' }),
  ], size)
}

/** Leave-fullscreen glyph: the same brackets turned inward. */
export function ExitFullscreenIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('path', { key: 'a', d: 'M6 2v4H2' }),
    h('path', { key: 'b', d: 'M14 6h-4V2' }),
    h('path', { key: 'c', d: 'M10 14v-4h4' }),
    h('path', { key: 'd', d: 'M2 10h4v4' }),
  ], size)
}

/** Whole-screen glyph: a display on its stand — the reader card's
 * browser-fullscreen toggle. The corner brackets belong to the opener. */
export function ScreenIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('rect', { key: 'a', x: 1.5, y: 2.5, width: 13, height: 9, rx: 1.6 }),
    h('path', { key: 'b', d: 'M8 11.5v3' }),
    h('path', { key: 'c', d: 'M5.5 14.5h5' }),
  ], size)
}

/** Unfold-all glyph: chevrons opening up and down — expand the diff context. */
export function ExpandAllIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('path', { key: 'u', d: 'M4.5 6.5L8 3l3.5 3.5' }),
    h('path', { key: 'd', d: 'M4.5 9.5L8 13l3.5-3.5' }),
  ], size)
}

/** Soft-return arrow: three text lines wrapping onto a fourth. */
export function WrapIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('path', { key: 'a', d: 'M2 3.5h12' }),
    h('path', { key: 'b', d: 'M2 7.5h12' }),
    h('path', { key: 'c', d: 'M2 11.5h7' }),
    h('path', { key: 'd', d: 'M2 11.5c0 2 1.5 3 3.5 3H10' }),
  ], size)
}

/** Line history: a chain of commits beside the lines of a file. */
export function BlameIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('circle', { key: 'a', cx: 3.5, cy: 3.5, r: 1.5 }),
    h('circle', { key: 'b', cx: 3.5, cy: 12.5, r: 1.5 }),
    h('path', { key: 'c', d: 'M3.5 5v6' }),
    h('path', { key: 'd', d: 'M8 3.5h5.5M8 8h5.5M8 12.5h5.5' }),
  ], size)
}

/** Left-pointing arrow for the compact drill-in back button. */
export function ArrowLeftIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M10 3L5 8l5 5' }), h('path', { key: 'b', d: 'M5 8h8' })], size)
}

/** Funnel glyph for the compact branch/ref filter trigger. */
/** Magnifier: the filter box of the comparison pickers. */
export function SearchIcon({ size }: IconProps): JSX.Element {
  return svg([h('circle', { key: 'a', cx: 7, cy: 7, r: 4.3 }), h('path', { key: 'b', d: 'M10.3 10.3 13.8 13.8' })], size, true)
}

export function FilterIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M2 3h12l-4.5 5.5V13L6.5 11V8.5z' })], size)
}

/** Three level rows: the flat changes list (one row per file). */
export function ListIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11' })], size)
}

/** Indented rows: the tree view (rows nested under their directories). */
export function TreeIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M2.5 4.5h11M5.5 8h8M8.5 11.5h5' })], size)
}

/** A stack of changes with a plus/minus for staging or unstaging all files. */
export function StageAllIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'stack', d: 'M2 3h8M2 6h6M2 9h4' }), h('path', { key: 'plus', d: 'M11 8v6M8 11h6' })], size, true)
}

/** A ticked row plus a plus sign: stage only the picked rows. */
export function StagePickedIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('path', { key: 'check', d: 'M2 4.2l1.4 1.4L6.2 2.8' }),
    h('path', { key: 'row', d: 'M8.5 4.2H14' }),
    h('path', { key: 'plus', d: 'M8 10.6v4M6 12.6h4' }),
  ], size, true)
}

export function UnstageAllIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'stack', d: 'M2 3h8M2 6h6M2 9h4' }), h('path', { key: 'minus', d: 'M8 11h6' })], size, true)
}

/** A pencil: enter edit mode in the file browser. */
export function EditIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M10.6 2.6l2.8 2.8-7.6 7.6-3.4.6.6-3.4z' }), h('path', { key: 'b', d: 'M9.2 4l2.8 2.8' })], size)
}

/** A clock with a counter-clockwise arrow: the file-history entry. */
export function HistoryIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('path', { key: 'a', d: 'M2.4 8a5.6 5.6 0 1 0 1.7-4' }),
    h('path', { key: 'b', d: 'M2.4 2.2v3.2h3.2' }),
    h('path', { key: 'c', d: 'M8 5.2V8l2.2 1.6' }),
  ], size)
}

/** An arrow entering a box: put a reference into the session's composer. */
export function QuoteIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('path', { key: 'box', d: 'M9 2.6H3.6A1.6 1.6 0 0 0 2 4.2v8.2a1.6 1.6 0 0 0 1.6 1.6h8.2a1.6 1.6 0 0 0 1.6-1.6V7.4' }),
    h('path', { key: 'arrow', d: 'M7.2 8.8L13.6 2.4M9.8 2.4h3.8v3.8' }),
  ], size)
}

export function RefreshIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M13 8a5 5 0 1 1-1.5-3.5' }), h('path', { key: 'b', d: 'M13 2v3h-3' })], size)
}

/** Four-point sparkle (the AI-suggest action). */
export function SparkleIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('path', { key: 'a', d: 'M8 2.6l1.4 4 4 1.4-4 1.4-1.4 4-1.4-4-4-1.4 4-1.4z' }),
    h('path', { key: 'b', d: 'M13 11.6v2.8M11.6 13h2.8' }),
  ], size)
}

/** Three horizontal sliders — the general-settings mark. */
export function SlidersIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('line', { key: 'l1a', x1: 2, y1: 4.5, x2: 3.4, y2: 4.5 }),
    h('circle', { key: 'k1', cx: 6, cy: 4.5, r: 1.7 }),
    h('line', { key: 'l1b', x1: 8.6, y1: 4.5, x2: 14, y2: 4.5 }),
    h('line', { key: 'l2a', x1: 2, y1: 8, x2: 7.4, y2: 8 }),
    h('circle', { key: 'k2', cx: 10, cy: 8, r: 1.7 }),
    h('line', { key: 'l2b', x1: 12.6, y1: 8, x2: 14, y2: 8 }),
    h('line', { key: 'l3a', x1: 2, y1: 11.5, x2: 4.4, y2: 11.5 }),
    h('circle', { key: 'k3', cx: 7, cy: 11.5, r: 1.7 }),
    h('line', { key: 'l3b', x1: 9.6, y1: 11.5, x2: 14, y2: 11.5 }),
  ], size)
}

export function FileIcon({ size }: IconProps): JSX.Element {
  return svg(FILE_GLYPH_PATHS, size)
}

/** Folder glyph marking a ref directory row (a group of refs, not a file). */
export function FolderIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M2 12.5V3.5h4l1.5 2H14v7z' })], size)
}

/** Archive box glyph for the stash action. */
export function StashIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M2 5.5h12V13H2z' }), h('path', { key: 'b', d: 'M1.5 3h13v2.5h-13z' }), h('path', { key: 'c', d: 'M6.5 8.5h3' })], size)
}

/** Trash glyph for destructive delete (tag / stash drop). */
export function TrashIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M3 4.5h10' }), h('path', { key: 'b', d: 'M5.5 4.5V3h5v1.5' }), h('path', { key: 'c', d: 'M4.5 4.5l.7 9h5.6l.7-9' })], size)
}

/** Trash glyph with motion lines: "discard every change" (toolbar bulk entry). */
export function TrashAllIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('path', { key: 'a', d: 'M3 4.5h10' }),
    h('path', { key: 'b', d: 'M5.5 4.5V3h5v1.5' }),
    h('path', { key: 'c', d: 'M4.5 4.5l.7 9h5.6l.7-9' }),
    h('path', { key: 'd', d: 'M1.5 6.5h1.2' }),
    h('path', { key: 'e', d: 'M13.3 6.5h1.2' }),
  ], size)
}

/** Curved undo arrow for revert (append a reverse commit). */
export function RevertIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M3 7a5 5 0 1 1 1.3 3.4' }), h('path', { key: 'b', d: 'M3 3.5V7h3.5' })], size)
}

/** Rewind-to-marker glyph for reset (move HEAD back to a commit). */
export function ResetIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M13 3v10' }), h('path', { key: 'b', d: 'M10.5 8L3 3.5v9z', fill: 'currentColor' })], size)
}

export function FilesIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M5 2.5h4l2.5 2.5v7.5h-6.5z' }), h('path', { key: 'b', d: 'M9 2.5V5h2.5' }), h('path', { key: 'c', d: 'M11 12.5v1.5h-6.5V6' })], size)
}

/** Source-control repository: a crate outline, the repository list's mark. */
export function RepoIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M3 3h10v10.5H3z' }), h('path', { key: 'b', d: 'M3 6.2h10' }), h('path', { key: 'c', d: 'M6.2 6.2v7.3M9.8 6.2v7.3' })], size)
}

/** GitHub mark (filled, currentColor). */
export function GitHubIcon({ size = 15 }: IconProps): JSX.Element {
  return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'currentColor' },
    h('path', {
      fillRule: 'evenodd',
      d: 'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z',
    }),
  )
}

/** Download / pull glyph (fetch remote commits down into the branch). */
export function DownloadIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M8 2.5v7' }), h('path', { key: 'b', d: 'M4.5 7L8 10.5 11.5 7' }), h('path', { key: 'c', d: 'M3 13h10' })], size)
}

/** Upward arrow over a baseline — the push/publish (upload) action. */
export function UploadIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M8 10.5v-7' }), h('path', { key: 'b', d: 'M4.5 6L8 2.5 11.5 6' }), h('path', { key: 'c', d: 'M3 13h10' })], size)
}

/** Chain link — attach the branch to an existing remote branch (set upstream). */
export function LinkIcon({ size }: IconProps): JSX.Element {
  return svg([
    h('path', { key: 'a', d: 'M6.2 9.8l3.6-3.6' }),
    h('path', { key: 'b', d: 'M5.4 8.2L4 9.6a2.3 2.3 0 0 0 3.3 3.3l1.4-1.4' }),
    h('path', { key: 'c', d: 'M10.6 7.8L12 6.4a2.3 2.3 0 0 0-3.3-3.3L7.3 4.5' }),
  ], size)
}

/** Two-arrow sync glyph for the status-check action. */
export function SyncIcon({ size }: IconProps): JSX.Element {
  return svg([h('path', { key: 'a', d: 'M12.5 7a4.5 4.5 0 0 0-8-2.3' }), h('path', { key: 'b', d: 'M3.5 9a4.5 4.5 0 0 0 8 2.3' }), h('path', { key: 'c', d: 'M4.3 2.2v2.5h2.5' }), h('path', { key: 'd', d: 'M11.7 13.8v-2.5H9.2' })], size)
}

/** Circled "i" — the file-properties entry in the preview toolbar. */
export function InfoIcon({ size }: IconProps): JSX.Element {
  return svg([h('circle', { key: 'a', cx: 8, cy: 8, r: 6 }), h('path', { key: 'b', d: 'M8 7.2v3.6' }), h('circle', { key: 'c', cx: 8, cy: 5.2, r: 0.5, fill: 'currentColor', stroke: 'none' })], size)
}

/** Five-point star glyph. `filled` paints it solid (the "starred" state). */
export function StarIcon({ size = 15, filled }: IconProps & { filled?: boolean }): JSX.Element {
  return h('svg', {
    width: size, height: size, viewBox: '0 0 16 16',
    fill: filled ? 'currentColor' : 'none', stroke: 'currentColor',
    strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
  }, h('path', { d: STAR_PATH }))
}

/** Tag outline for the checked-out branch row (the tag glyph, named for the row). */
export function BranchCurrentIcon({ size }: IconProps): JSX.Element {
  return tagGlyph(size, true)
}

/** Filled star for the repository's primary branch row. */
export function BranchPrimaryIcon({ size = 15 }: IconProps): JSX.Element {
  return h('svg', {
    width: size, height: size, viewBox: '0 0 16 16',
    fill: 'currentColor', stroke: 'currentColor',
    strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
    'aria-hidden': true,
  }, h('path', { d: STAR_PATH }))
}

/**
 * Diagonal sync arrow: `ahead` points up-right, `behind` down-left. The row's
 * wrapper carries the label and the track colour, so the glyph itself only
 * exposes the direction (for styling and tests).
 */
export function BranchSyncIcon({ size, direction }: IconProps & { readonly direction: SyncDirection }): JSX.Element {
  const s = size ?? 15
  const shaft = direction === 'ahead' ? 'M4.5 11.5L11.5 4.5' : 'M11.5 4.5L4.5 11.5'
  const head = direction === 'ahead' ? 'M6.5 4.5h5v5' : 'M9.5 11.5h-5v-5'
  return h('svg', {
    className: 'gp-branch-row__sync-icon', 'data-direction': direction,
    width: s, height: s, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
    'aria-hidden': true,
  }, [h('path', { key: 'a', d: shaft }), h('path', { key: 'b', d: head })])
}

/** The plugin's app icon as a glyph: the same artwork as the package
 * `icon.svg` (package.json `icon`), drawn inline because the sidebar guide
 * entry takes a component rather than a file. It paints itself (a teal→blue
 * branch, no background tile — the host supplies its own surface) instead of
 * following currentColor, and stays decorative — the capsule beside it carries
 * the label. The gradient id is per instance (`useId`): `url(#…)` resolves
 * against the whole document, so every copy sharing one id resolves to the
 * first copy's `<defs>` — when that copy unmounts, the visible copies lose
 * their paint. The stroke's trailing colour is the paint fallback, so the
 * glyph degrades to solid blue rather than disappearing if the paint server
 * ever fails to resolve. */
export function PluginIcon({ size = 16, className }: IconProps): JSX.Element {
  const gradientId = useId()
  const paint = `url("#${gradientId}") #4F7BFF`
  return h('svg', {
    width: size, height: size, viewBox: '0 0 128 128', fill: 'none',
    'aria-hidden': true,
    ...(className !== undefined ? { className } : {}),
  }, [
    h('defs', { key: 'd' }, h('linearGradient', {
      id: gradientId, x1: 38, y1: 30, x2: 92, y2: 102, gradientUnits: 'userSpaceOnUse',
    }, [h('stop', { key: 'a', offset: 0, stopColor: '#36C9B4' }), h('stop', { key: 'b', offset: 1, stopColor: '#4F7BFF' })])),
    h('g', { key: 'lines', fill: 'none', stroke: paint, strokeWidth: 8, strokeLinecap: 'butt' }, [
      // Butt ends reach into each ring's stroke band (r 7, stroke 8 → band
      // 3..11) and stop short of the hole (radius 3). The line's edges at
      // |dx| = 4 meet the ring's outer edge directly, so the joint runs
      // straight; a round cap would leave an inward notch there. The branch
      // turns on radius-11 arcs (inner edge radius 7), so the stroke keeps its
      // full width through each bend.
      h('path', { key: 'a', d: 'M44 40V88' }),
      h('path', { key: 'b', d: 'M84 52V56a11 11 0 0 1-11 11H55a11 11 0 0 0-11 11' }),
    ]),
    h('g', { key: 'nodes', fill: 'none', stroke: paint, strokeWidth: 8 }, [
      h('circle', { key: 'a', cx: 44, cy: 34, r: 7 }),
      h('circle', { key: 'b', cx: 84, cy: 46, r: 7 }),
      h('circle', { key: 'c', cx: 44, cy: 94, r: 7 }),
    ]),
  ])
}
