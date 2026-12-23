/**
 * Files tab preview: the source view (virtualized, lazily highlighted, with an
 * in-panel Find) plus the image / placeholder branches, and the state union the
 * tab keeps per selected file. Split out of FilesTab so the tab itself stays a
 * tree + toolbar + pane assembly.
 */
import { createElement as h, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import type { GitKey } from './locales.js'
import type { FileEditInfo, FileLineChange, GitQueryResult } from './types.js'
import { languageForPath, useCodeHighlighter, type HighlightSpan } from '@deepseek-ai/dsh-client-ui-primitives'
import { FindBar, markContent, matchRangesRaw, useDebounced, FIND_DEBOUNCE_MS, MAX_MATCHES } from './find.js'
import { isCodeWorkspacePath } from './edit-buffer.js'
import { ZoomableImage } from './ImageZoom.js'
import type { MenuTriggerHandlers } from './menu-types.js'
import { buildTops, findWindowRange, windowRange } from './virtual-list.js'
import { useRevealRow } from './reveal-row.js'
import { useViewportTracker } from './use-viewport.js'
import { wrapCapOk } from './wrap-cap.js'
import { gutterWidth } from './diff.js'
import { fileLineChanges, indexLineChanges, type FileLineComparison } from './files-line-changes.js'
import type { FileBlameRange } from './types.js'
import type { GitPanelRemote } from './rpc.js'
import { blameAgeText, blameAgeTone, blameAt, blameShortHash, blameWindow, type BlameIndex } from './blame-model.js'
import { createBlameHover } from './blame-hover.js'
import { useFileBlame } from './use-file-blame.js'
import { BlameCard } from './files-blame-view.js'
import { BLAME_COLUMN_MAX_SHARE, blameColumnNarrow } from './blame-column.js'
import { blameEscapeAction } from './blame-escape.js'
import { KEYS_OWNER_ATTR } from './dialog-focus.js'
import { useBlameColumnWidth } from './resizable.js'
import { pointOnContent } from './text-hit.js'
import { absoluteDate } from './time.js'

// Source-view performance guards. Syntax highlighting is synchronous and DOM
// cost scales with line count, so above these limits the code preview degrades
// gracefully: no highlighting for a big file, no syntax spans on a giant line.
// Content itself is never truncated — a long line scrolls horizontally in full.
const MAX_HIGHLIGHT_BYTES = 256 * 1024
const MAX_HIGHLIGHT_LINES = 5000
/** Above this a line still renders whole, but its syntax spans are dropped:
 * thousands of styled nodes in one cell is the layout cost worth avoiding. */
const MAX_LINE_CHARS = 5000

// Row virtualization: the source view renders only the rows in (or near) the
// viewport, so a 15k-line file mounts ~a screenful of nodes instead of 30k.
// The nowrap grid keeps rows fixed-height (long lines scroll horizontally)
// so the window math is exact; ROW_HEIGHT must match the .gp-files__row line
// box. Wrap mode leaves that grid for a flow layout where rows grow.
const ROW_HEIGHT = 20
const OVERSCAN = 12

// Assumed viewport height before the first layout measurement, so the initial
// paint mounts a bounded window instead of the whole file.
const VIEWPORT_FALLBACK = 600

export type FileState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading'; readonly path: string }
  // `sha256` / `edit` come from the host only for allow-listed files while
  // editing is enabled (file-content.edit); absent = no edit feature.
  // `contentSha256` names the text a preview shows (`file-content.contentSha256`):
  // a blame answer is requested for exactly that text. Absent on older hosts.
  | { readonly kind: 'text'; readonly path: string; readonly root?: string; readonly content: string; readonly lines: number; readonly absolutePath?: string; readonly size?: number; readonly mtimeMs?: number; readonly sha256?: string; readonly contentSha256?: string; readonly edit?: FileEditInfo; readonly lineComparison?: FileLineComparison }
  | { readonly kind: 'image'; readonly path: string; readonly dataUrl: string; readonly content?: string; readonly lines?: number; readonly size?: number; readonly mtimeMs?: number; readonly contentSha256?: string; readonly lineComparison?: FileLineComparison }
  | { readonly kind: 'binary'; readonly path: string; readonly size?: number; readonly mtimeMs?: number }
  | { readonly kind: 'tooLarge'; readonly path: string; readonly size?: number; readonly mtimeMs?: number; readonly edit?: FileEditInfo }
  | { readonly kind: 'error'; readonly path: string; readonly code?: string }

/** Preview state for one `file-content` result (a read, or a save's answer). */
export function fileStateOf(path: string, fc: Extract<GitQueryResult, { kind: 'file-content' }>, attemptedHead?: string | null): FileState {
  const stat = { ...(fc.size !== undefined ? { size: fc.size } : {}), ...(fc.mtimeMs !== undefined ? { mtimeMs: fc.mtimeMs } : {}) }
  const edit = { ...(fc.sha256 !== undefined ? { sha256: fc.sha256 } : {}), ...(fc.edit !== undefined ? { edit: fc.edit } : {}) }
  if (fc.tooLarge === true) return { kind: 'tooLarge', path, ...stat, ...(fc.edit !== undefined ? { edit: fc.edit } : {}) }
  const changes = fileLineChanges(path, fc)
  const source: { readonly lineComparison?: FileLineComparison } = changes !== undefined
    ? { lineComparison: { kind: 'available', ...changes } }
    : fc.lineChangesUnavailable === true && fc.root !== undefined && fc.path === path && fc.content !== undefined
      ? { lineComparison: { kind: 'unavailable', root: fc.root, attemptedHead } }
      : {}
  if (fc.variant === 'image' && fc.dataUrl !== undefined) {
    // An SVG arrives with its markup beside the picture: one read feeds both
    // faces of the preview.
    return {
      kind: 'image', path, dataUrl: fc.dataUrl,
      ...(fc.content !== undefined ? { content: fc.content } : {}),
      ...(fc.lines !== undefined ? { lines: fc.lines } : {}),
      ...(fc.content !== undefined && fc.contentSha256 !== undefined ? { contentSha256: fc.contentSha256 } : {}),
      ...stat, ...source,
    }
  }
  if (fc.variant === 'text') {
    return {
      kind: 'text', path, content: fc.content ?? '', lines: fc.lines ?? 0, ...stat, ...edit, ...source,
      ...(fc.contentSha256 !== undefined ? { contentSha256: fc.contentSha256 } : {}),
      ...(fc.root !== undefined ? { root: fc.root } : {}),
      ...(fc.absolutePath !== undefined ? { absolutePath: fc.absolutePath } : {}),
    }
  }
  return { kind: 'binary', path, ...stat }
}

export function renderPreview(
  file: FileState, wrap: boolean, visible: boolean, t: (key: GitKey, params?: Record<string, string | number>) => string,
  menuProps?: MenuTriggerHandlers, lineChanges?: readonly FileLineChange[], blame?: BlameSourceViewProps | null,
): JSX.Element {
  switch (file.kind) {
    case 'idle': return h('div', { className: 'gp-empty' }, t('files.selectFile'))
    case 'loading': return h('div', { className: 'gp-empty' }, t('common.loading'))
    case 'error': return h('div', { className: 'gp-empty' }, file.code === 'file-not-found' ? t('files.notFound') : t('files.loadFailed'))
    case 'tooLarge': return h('div', { className: 'gp-empty' }, t('files.tooLarge'))
    case 'binary': return h('div', { className: 'gp-empty' }, t('files.binary'))
    case 'image':
      // The preview's picture is a workspace file, so it carries the file row's
      // menu (absolute path included) rather than the diff panes' image target.
      return h(ZoomableImage, { src: file.dataUrl, alt: file.path, t, viewportClass: 'gp-files__image', menuProps })
    case 'text':
      return renderSourceView({ content: file.content, path: file.path, wrap, visible, t, lineChanges }, blame ?? null, t)
  }
}

/** A single match location within the code body. */
interface Match { readonly line: number; readonly start: number; readonly end: number }
/**
 * Substring matches across the (already case-normalized) line array, capped.
 * `hays` and `needle` are both pre-normalized by the caller, so a case-
 * insensitive scan does not re-lowercase the file on every keystroke.
 */
function findMatches(hays: readonly string[], needle: string): Match[] {
  if (needle === '') return []
  const out: Match[] = []
  for (let li = 0; li < hays.length; li++) {
    for (const [start, end] of matchRangesRaw(hays[li], needle)) {
      out.push({ line: li, start, end })
      if (out.length >= MAX_MATCHES) return out
    }
  }
  return out
}

/**
 * Read-only numbered code view with lazy syntax highlighting and an in-panel
 * Find (Ctrl/Cmd+F): matches are highlighted in place preserving syntax colors,
 * with next/prev navigation, a live count, and Esc to close. The find shortcut
 * is intercepted only while this preview is actually visible (offsetParent), so
 * it never steals Ctrl+F from the rest of the app.
 *
 * This is the body behind both faces: a text file's preview, and the source face
 * of an SVG (markup that also renders as a picture), so the two behave alike.
 */
export interface CodePreviewProps {
  readonly content: string
  readonly path: string
  readonly wrap: boolean
  readonly visible: boolean
  readonly t: (key: GitKey, params?: Record<string, string | number>) => string
  readonly lineChanges?: readonly FileLineChange[] | undefined
}

/**
 * The blame surface of a source view. The rows carry the standing column, and
 * the view reports where the pointer rests, so the card outside it can be
 * placed beside it.
 * Absent for a view with no blame — a file shown from a commit, where the
 * working tree's blame would name the wrong lines.
 */
export interface BlameGutter {
  /** Show the standing column beside the line numbers. */
  readonly column: boolean
  /** Blame of the shown text; null until it arrives, or when there is none. */
  readonly index: BlameIndex | null
  /** The blame of this text is being read. */
  readonly pending: boolean
  /** The cells keep to the date: at the default width, or one dragged under
   * the full text's. Wide, a cell also shows the hash and the author. */
  readonly narrow: boolean
  /** The commit every highlighted run belongs to, and the line that picked it. */
  readonly pinned: { readonly commit: string | null; readonly line: number } | null
  /** The pointer rests on the characters of source line `line` (1-based); or
   * it is elsewhere — off the code, or on the blank part of a row (`line` is
   * null). */
  readonly onDwell: (line: number | null) => void
  /** The view scrolled: it now shows `top` px down and `left` px across. The
   * card is out of date, and the column's edge moved with the code. */
  readonly onScroll: (top: number, left: number) => void
  /** A press started inside the view: the card is out of date. */
  readonly onDismiss: () => void
  /** A blame cell was activated. */
  readonly onPick: (line: number) => void
}

export const CodePreview = memo(function CodePreview({ content, path, wrap, visible, t, lineChanges, blame }: CodePreviewProps & { readonly blame?: BlameGutter | undefined }): JSX.Element {
  const lines = useMemo(() => {
    const arr = content.split('\n')
    if (arr.length > 0 && arr[arr.length - 1] === '') arr.pop()
    return arr
  }, [content])
  // Guard 1: a large file is cheap to detect from its raw size, and Shiki
  // tokenizes the whole body synchronously — over the threshold, skip
  // highlighting entirely (undefined lang → no grammar load) and render plain
  // text so opening the file never blocks the main thread.
  const plain = content.length > MAX_HIGHLIGHT_BYTES || lines.length > MAX_HIGHLIGHT_LINES
  const lang = plain ? undefined : isCodeWorkspacePath(path) ? 'json' : languageForPath(path)
  const highlight = useCodeHighlighter(lang)
  const highlighted = useMemo(() => plain ? undefined : highlight(lines.join('\n')), [plain, highlight, lines])

  const [findPath, setFindPath] = useState<string | null>(null)
  const findOpen = findPath === path
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const { setEl: setContainerEl, viewport, elRef: containerRef } = useViewportTracker()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const activeRef = useRef<HTMLElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  // A Ctrl/Cmd+A on a virtualized file can only select the rows that are
  // mounted. The notice stays until the next press or file change; a timed
  // tip would vanish before the copy it is warning about.
  const [partialSelect, setPartialSelect] = useState(false)

  // Reset the find state when the previewed file changes.
  useEffect(() => { setFindPath(null); setQuery(''); setActiveIndex(0) }, [path])
  // A partial-selection notice belongs to the body it was raised on and to the
  // render tier that produced it: a reloaded body, or one that is fully mounted
  // again, is no longer described by it. (Find state is separate — a refresh
  // must not close a search the user is reading.)
  useEffect(() => { setPartialSelect(false) }, [path, content, wrap])

  // Debounce the scan (not the input) so typing does not re-match + re-render
  // the whole grid on every keystroke.
  const debouncedQuery = useDebounced(query, FIND_DEBOUNCE_MS)
  // Cache a lowercased copy of every line once per file; a case-insensitive
  // scan reuses it instead of re-lowercasing the body on each query change.
  const lowerLines = useMemo(() => lines.map((l) => l.toLowerCase()), [lines])
  const needle = caseSensitive ? debouncedQuery : debouncedQuery.toLowerCase()
  const hays = caseSensitive ? lines : lowerLines
  const matches = useMemo(() => findMatches(hays, needle), [hays, needle])
  // A new query or case-mode change restarts navigation at the first match.
  useEffect(() => { setActiveIndex(0) }, [needle])
  const safeActive = matches.length === 0 ? 0 : Math.min(activeIndex, matches.length - 1)

  // Per-line match ranges for rendering (only lines that actually match).
  const perLine = useMemo(() => {
    const map = new Map<number, Array<readonly [number, number]>>()
    for (const m of matches) {
      const arr = map.get(m.line) ?? []
      arr.push([m.start, m.end])
      map.set(m.line, arr)
    }
    return map
  }, [matches])

  // Intercept Ctrl/Cmd+F while this preview is on screen; open + focus find.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F'))) return
      const el = containerRef.current
      if (!visible || el === null || el.offsetParent === null) return
      e.preventDefault()
      setFindPath(path)
      requestAnimationFrame(() => inputRef.current?.select())
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [containerRef, path, visible])

  // Virtualization: mount only the rows in (or near) the viewport. Uniform row
  // height, so the window math reuses the shared prefix-sum helpers. Wrap mode
  // drops the fixed-height grid for flow layout (rows grow), so the window
  // math no longer applies and every line mounts instead — gated by wrapCapOk
  // so a huge file keeps the virtualized nowrap grid.
  const total = lines.length
  const gutter = useMemo(() => lineChanges === undefined || lineChanges.length === 0 ? null : indexLineChanges(lineChanges, total), [lineChanges, total])
  const wrapActive = wrap && wrapCapOk(content, total)
  const tops = useMemo(() => buildTops(new Array<number>(total).fill(ROW_HEIGHT)), [total])
  const effHeight = viewport.height > 0 ? viewport.height : VIEWPORT_FALLBACK
  const { first, last } = windowRange(tops, viewport.top, effHeight, OVERSCAN * ROW_HEIGHT)

  const active = matches[safeActive] ?? null
  const matchLine = active?.line
  const matchStart = active?.start
  const matchEnd = active?.end
  const revealRequest = useMemo(() => findOpen && matchLine !== undefined
    ? { row: matchLine, needle, matchStart, matchEnd }
    : null, [findOpen, matchLine, needle, matchStart, matchEnd])
  const revealLine = useRevealRow(revealRequest, visible, activeRef)
  const { first: windowFirst, last: windowLast } = wrapActive
    ? { first: 0, last: total }
    : revealLine === null
      ? { first, last }
      : findWindowRange({ first, last }, tops, revealLine, effHeight, OVERSCAN * ROW_HEIGHT)

  // A text selection must outlive scrolling. Windowed rows unmount as the code
  // view scrolls — and a touch selection auto-scrolls the box while the handles
  // are dragged — so without this the selection collapses mid-drag. Tracking the
  // selected line span and folding it into the mounted window keeps those rows
  // alive; the span only grows while the selection is being extended, so no
  // unbounded mounting beyond what the user actually selected.
  const [selectedSpan, setSelectedSpan] = useState<{ first: number; last: number } | null>(null)
  useEffect(() => {
    if (wrapActive) return undefined
    const onSelectionChange = (): void => {
      const el = containerRef.current
      const sel = typeof document.getSelection === 'function' ? document.getSelection() : null
      if (el === null || sel === null || sel.rangeCount === 0 || sel.isCollapsed) { setSelectedSpan(null); return }
      const range = sel.getRangeAt(0)
      if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) { setSelectedSpan(null); return }
      const rowOf = (node: Node): number | null => {
        const host = node instanceof Element ? node : node.parentElement
        const row = host?.closest('.gp-files__row')
        const raw = row?.getAttribute('data-line')
        return raw === null || raw === undefined ? null : Number(raw)
      }
      const a = rowOf(range.startContainer)
      const b = rowOf(range.endContainer)
      if (a === null || b === null) { setSelectedSpan(null); return }
      const next = { first: Math.min(a, b), last: Math.max(a, b) }
      setSelectedSpan((prev) => (prev !== null && prev.first === next.first && prev.last === next.last ? prev : next))
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => document.removeEventListener('selectionchange', onSelectionChange)
  }, [wrapActive, containerRef])

  const step = useCallback((delta: number) => {
    setActiveIndex((cur) => {
      if (matches.length === 0) return 0
      return (cur + delta + matches.length) % matches.length
    })
  }, [matches.length])

  const findBox = findOpen ? h(FindBar, {
    key: 'find', inputRef, query, matches: matches.length, active: safeActive, caseSensitive,
    onChange: setQuery, onToggleCase: () => setCaseSensitive((c) => !c),
    onStep: step, onClose: () => setFindPath(null), t,
  }) : null

  const header = (plain || findOpen || partialSelect) ? h('div', { key: 'hd', className: 'gp-files__header' }, [
    plain ? h('div', { key: 'note', className: 'gp-files__note' }, t('files.highlightOff')) : null,
    partialSelect ? h('div', { key: 'partial', className: 'gp-files__note', role: 'status' }, t('files.selectAllPartial')) : null,
    findBox,
  ]) : null

  // Only the [windowFirst, windowLast) rows are mounted in the virtualized
  // (nowrap) grid; a top pad + total height spacer preserve the scrollbar
  // geometry so scrolling feels native. Wrap mode is a plain flow list. While a
  // selection is live its rows stay mounted as a SECOND, separate span: folding
  // it into the viewport window would mount every row between a scrolled-away
  // selection and the current viewport (one drag could mount thousands).
  const spans: Array<readonly [number, number]> = [[windowFirst, Math.min(windowLast, total)]]
  if (selectedSpan !== null) {
    if (selectedSpan.last < windowFirst || selectedSpan.first >= windowLast) {
      spans.push([selectedSpan.first, Math.min(selectedSpan.last + 1, total)])
    } else {
      // Overlapping the viewport window: one contiguous span is cheaper.
      spans[0] = [Math.min(windowFirst, selectedSpan.first), Math.max(windowLast, Math.min(selectedSpan.last + 1, total))]
    }
  }
  const windowRows: JSX.Element[] = []
  const gapLabel = (after: number, count: number): string => after === 0
    ? t('files.lineDeletedAtStart', { count }) : t('files.lineDeletedAfter', { line: after, count })
  const gapMarker = (position: 'start' | 'end' | 'between', label: string): JSX.Element => h('span', {
    key: position, className: `gp-files__line-change gp-files__line-change--deleted gp-files__line-change--${position}`,
    role: 'img', 'aria-label': label,
  })
  const firstGap = gutter?.gaps.get(0)
  const emptyGapLabel = total === 0 && firstGap !== undefined ? gapLabel(0, firstGap) : undefined
  // The column keeps its width while the blame is read, so the code does not
  // jump when the answer arrives; with no answer to show it takes no space.
  const columnOn = blame !== undefined && blame.column && (blame.index !== null || blame.pending)
  // With the column on, each mounted row needs the run its line belongs to;
  // one lookup per span lines them up with the rows.
  const runsOf = (from: number, to: number): ReadonlyArray<FileBlameRange | undefined> | null =>
    !columnOn || blame?.index === null || blame?.index === undefined ? null : blameWindow(blame.index, from, to)
  const now = Date.now()
  for (const [from, to] of spans) {
    const runs = runsOf(from, to)
    for (let i = from; i < to; i++) {
      const line = i + 1
      const run = runs?.[i - from]
      const same = blame !== undefined && blame.pinned !== null && run !== undefined && run.commit === blame.pinned.commit
      const change = gutter?.rows.get(line)
      const deleted = gutter?.gaps.get(line)
      const changeLabel = change === undefined ? undefined : t(change === 'added' ? 'files.lineAdded' : 'files.lineModified', { line })
      const before = i === 0 && firstGap !== undefined ? gapLabel(0, firstGap) : undefined
      const after = deleted === undefined ? undefined : gapLabel(line, deleted)
      const title = [before, changeLabel, after].filter((label) => label !== undefined).join('\n') || undefined
      windowRows.push(h('div', {
        key: i, className: columnOn ? 'gp-files__row gp-files__row--blame' : 'gp-files__row',
        'data-line': i, 'data-line-change': change,
        ...(same ? { 'data-blame-same': '' } : {}),
        style: wrapActive ? undefined : { top: i * ROW_HEIGHT },
      }, [
        columnOn && blame !== undefined ? blameCell(i, run, blame, same, now, t) : null,
        h('div', { key: 'n', className: 'gp-diff-no', title }, [
          before === undefined ? null : gapMarker('start', before),
          change === undefined ? null : h('span', {
            key: 'change', className: `gp-files__line-change gp-files__line-change--${change}`,
            role: 'img', 'aria-label': changeLabel,
          }),
          line,
          after === undefined ? null : gapMarker(line === total ? 'end' : 'between', after),
        ]),
        renderCodeLine(lines[i], i, highlighted?.[i], perLine.get(i), active, activeRef),
      ]))
    }
  }

  // Ctrl/Cmd+A is scoped to the code body. It must not fall through to the
  // document: the browser would select the panel chrome as well, and in a
  // virtualized file it would still only cover the mounted rows. The range is
  // set over the grid (not the header), and the gutter is `user-select:none`,
  // so the copied text is code only.
  const selectAll = (): void => {
    const body = bodyRef.current
    const selection = typeof document.getSelection === 'function' ? document.getSelection() : null
    if (body === null || selection === null) return
    const range = document.createRange()
    range.selectNodeContents(body)
    selection.removeAllRanges()
    selection.addRange(range)
    setPartialSelect(!wrapActive)
  }
  const onPreviewKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    // `code` as well as `key`: a non-Latin layout (the panel ships a Russian
    // dictionary) reports the physical A as a different character.
  const target = e.target instanceof Element ? e.target : null
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return
    if (e.key !== 'a' && e.key !== 'A' && e.code !== 'KeyA') return
    if (target !== null && target.closest('input, textarea, select, button, [contenteditable="true"]') !== null) return
    e.preventDefault()
    selectAll()
  }
  const onPreviewMouseDown = (e: ReactMouseEvent<HTMLDivElement>): void => {
    const target = e.target instanceof Element ? e.target : null
    if (target !== null && target.closest('.gp-find, input, textarea, select, button') !== null) return
    // A press begins a selection: the card no longer describes what is read.
    blame?.onDismiss()
    // Focus without scrolling: the container is the code area itself, and
    // revealing it would jump a preview that is already in view.
    containerRef.current?.focus({ preventScroll: true })
    // A new press starts a new selection; the previous partial-selection notice
    // no longer describes it.
    if (partialSelect) setPartialSelect(false)
  }

  // Three-digit gutter by default, four once the file is that long (gutterWidth):
  // every row is its own grid, so the width has to come from the container or the
  // rows would disagree.
  return h('div', {
    className: `gp-files__code gp-diff__scroll${wrapActive ? ' gp-files__code--wrap' : ' gp-files__code--nowrap'}`,
    ref: setContainerEl,
    // The blame column's width is the frame's (`--gp-blame-w`), so that the
    // drag handle beside the code can sit at the column's edge.
    style: { '--gp-gutter-w': gutterWidth(lines.length) },
    tabIndex: 0,
    role: 'region',
    'aria-label': t('files.previewLabel', { path }),
    onKeyDown: onPreviewKeyDown,
    onMouseDown: onPreviewMouseDown,
    ...(blame === undefined ? {} : {
      // Only a mouse rests on a line. A finger or a pen reports its position
      // while dragging, which is a scroll or a selection, never a hover.
      onPointerMove: (e: ReactPointerEvent<HTMLDivElement>): void => {
        if (e.pointerType !== 'mouse') return
        const row = e.target instanceof Element ? e.target.closest('.gp-files__row') : null
        // Only where the line shows something is the pointer resting on it:
        // the row's blank parts raise no card.
        const cell = row === null ? null : row.querySelector('.gp-diff-cell')
        blame.onDwell(row === null || cell === null || !pointOnContent(cell, e.clientX, e.clientY)
          ? null
          : Number(row.getAttribute('data-line')) + 1)
      },
      onPointerLeave: (): void => blame.onDwell(null),
      onScroll: (e: { currentTarget: HTMLDivElement }): void => blame.onScroll(e.currentTarget.scrollTop, e.currentTarget.scrollLeft),
      onClick: (e: ReactMouseEvent<HTMLDivElement>): void => {
        const cell = e.target instanceof Element ? e.target.closest('[data-blame-line]') : null
        if (cell === null) return
        // The press on a cell starts no selection and so moves no focus: give
        // it to the view here, as a press anywhere else in the code would.
        containerRef.current?.focus({ preventScroll: true })
        blame.onPick(Number(cell.getAttribute('data-blame-line')))
      },
    }),
  }, [
    header,
    h('div', {
      key: 'grid',
      ref: bodyRef,
      className: `gp-files__single gp-files__single--virt${emptyGapLabel === undefined ? '' : ' gp-files__single--empty-change'}`,
      ...(wrapActive ? {} : { style: { height: total * ROW_HEIGHT } }),
      title: emptyGapLabel,
    }, emptyGapLabel === undefined ? windowRows : gapMarker('start', emptyGapLabel)),
  ])
})

/**
 * The standing column's cell of one row. Every row of a run draws its share of
 * the run's age bar; the run's own first row also carries its text and is
 * the control that pins the run. Where that row is outside the mounted window
 * (or in another span of it), the rows shown are middle rows and open nothing.
 * The cells of the other rows are not
 * controls: a file holds hundreds of runs, and that many tab stops would
 * bury everything after the code.
 */
function blameCell(line: number, run: FileBlameRange | undefined, blame: BlameGutter, same: boolean, now: number, t: CodePreviewProps['t']): JSX.Element {
  // A run's first row, by its own line number: a window's first row is
  // usually not a run's first row.
  const opens = run === undefined || run.start === line + 1
  const className = 'gp-files__blame'
    + (opens ? ' gp-files__blame--open' : '')
    + (run !== undefined && run.commit === null ? ' gp-files__blame--uncommitted' : '')
    + (same ? ' gp-files__blame--pinned' : '')
    + (blame.narrow ? '' : ' gp-files__blame--full')
  const age = run === undefined || run.commit === null ? 0 : blame.index?.ages.get(run.commit) ?? 0
  const style = run === undefined || run.commit === null
    ? undefined
    : { '--gp-blame-age': `color-mix(in srgb, var(--dsw-alias-state-business-primary) ${blameAgeTone(age)}%, transparent)` }
  if (run === undefined) return h('div', { key: 'b', className, style, 'aria-hidden': 'true' })
  const commit = run.commit === null ? undefined : blame.index?.commits.get(run.commit)
  const label = commit === undefined
    ? t('files.blameUncommitted')
    : t('files.blameCellLabel', { author: commit.author, age: blameAgeText(commit.time * 1000, now, t), subject: commit.subject })
  if (!opens) return h('div', { key: 'b', className, style, 'aria-hidden': 'true', title: label })
  // The date is what a cell says at any width; the hash and the author join
  // it only while the column is wide enough for them.
  const date = commit === undefined ? null : h('span', { key: 'd', className: 'gp-files__blame-date' }, absoluteDate(commit.time * 1000))
  const text = commit === undefined
    ? blame.narrow ? '' : t('files.blameUncommittedCell')
    : blame.narrow ? date : [
        h('span', { key: 'h', className: 'gp-files__blame-hash' }, blameShortHash(run.commit as string)),
        h('span', { key: 'a', className: 'gp-files__blame-author' }, commit.author),
        date,
      ]
  return h('button', {
    key: 'b', type: 'button', tabIndex: -1, className, style, 'data-blame-line': line + 1,
    'aria-label': label, title: label,
    // A click is a pick, never the start of a text selection.
    onMouseDown: (e: ReactMouseEvent<HTMLButtonElement>): void => e.preventDefault(),
  }, text)
}

/**
 * What the source view needs from the file browser to show blame for one
 * file. `enabled` is false for a file there is no blame to get (an untracked
 * file, one past the line limit): nothing is then requested or drawn.
 */
export interface BlameSourceViewProps {
  readonly remote: GitPanelRemote
  readonly sessionId: string
  /** `file-content.contentSha256` of the text on screen; undefined until the
   * host has named the text (an older host never does). */
  readonly contentSha256: string | undefined
  /** The browse root the browser resolved, handed back to the host as
   * `expectedRoot`. */
  readonly root: string | null
  /** The checkout state an answer holds for (root and HEAD); undefined when
  * the browser cannot tell, which keeps answers from being reused later. */
  readonly scope: string | undefined
  readonly enabled: boolean
  readonly column: boolean
  readonly onColumnChange: (on: boolean) => void
  /** The host found the file changed since it was read: read it again. */
  readonly onStale: () => void
  readonly onOpenDiff: (commit: string, path: string) => void
  readonly onLocate: (commit: string) => void
}

/**
 * The source view of the file browser: the code preview, and around it the
 * blame surface — the standing column inside the code with its drag handle,
 * and the card floating over the code. The card is a child of this frame
 * rather than of the scrolling code, so it stays by its line without
 * scrolling away, and it is not portaled: inside the full-screen reader it
 * must remain in the element the browser put on top.
 */
export function BlameSourceView({ code, blame, t }: { readonly code: CodePreviewProps; readonly blame: BlameSourceViewProps | null; readonly t: CodePreviewProps['t'] }): JSX.Element {
  const on = blame !== null && blame.enabled
  const frameRef = useRef<HTMLDivElement | null>(null)
  const [hoverLine, setHoverLine] = useState<number | null>(null)
  const [pinned, setPinned] = useState<{ readonly commit: string | null; readonly line: number } | null>(null)
  const [hover] = useState(() => createBlameHover((line: number): void => setHoverLine(line), (): void => setHoverLine(null)))
  const column = useBlameColumnWidth(frameRef, t('files.blameResize'))
  const file = useFileBlame({
    remote: blame?.remote, sessionId: blame?.sessionId ?? '', path: code.path, contentSha256: blame?.contentSha256,
    root: blame?.root ?? null,
    scope: blame?.scope, enabled: on, wanted: on && (hoverLine !== null || pinned !== null || blame?.column === true),
    onStale: blame?.onStale,
  })
  // Another text on screen, the view hidden, or the feature turned off:
  // what the card described is gone, or the pointer is no longer on it.
  useEffect(() => { hover.dismiss(); setPinned(null) }, [code.path, code.content, code.visible, on, hover])
  useEffect(() => () => hover.dismiss(), [hover])

  const dismiss = useCallback((): void => { hover.dismiss(); setPinned(null) }, [hover])
  const cardLine = pinned?.line ?? hoverLine
  const index = file.state.kind === 'ready' ? file.state.index : null
  const run = cardLine === null ? undefined : blameAt(index, cardLine)
  const shown = on && cardLine !== null && (file.state.kind !== 'ready' || run !== undefined)
  const columnShown = on && blame?.column === true && (index !== null || file.state.kind === 'loading')

  // A press outside the card, the column and its drag handle lets a pinned
  // card go; a resized view moves the row the card was placed by.
  useEffect(() => {
    if (!shown) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (pinned !== null && !(target instanceof Element && target.closest('.gp-blame-card, [data-blame-line], .gp-files__blame-resize') !== null)) setPinned(null)
    }
    const onResize = (): void => dismiss()
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('resize', onResize)
    }
  }, [shown, pinned, dismiss])

  // A stale answer gets the time it takes to read the file again before it is
  // stated: most often the next answer arrives and there is nothing to say.
  const stale = file.state.kind === 'stale'
  const [staleStated, setStaleStated] = useState(false)
  useEffect(() => {
    if (!stale) { setStaleStated(false); return }
    const timer = setTimeout(() => setStaleStated(true), BLAME_STALE_QUIET_MS)
    return () => clearTimeout(timer)
  }, [stale, cardLine])

  // The card sits at the head of its row — where the line's text begins, a
  // code cell's padding clear of the columns in front of it, so that it does
  // not stand flush against the line numbers — and above the row, so that the
  // line being read stays visible. A row too close to the top of the view gets
  // the card below. The card keeps clear of the columns in front of the code
  // while they leave it room; in a frame too narrow for that it takes the
  // frame's width instead.
  const [spot, setSpot] = useState<{ readonly top: number; readonly bottom: number; readonly left: number; readonly width: number; readonly above: number } | null>(null)
  useLayoutEffect(() => {
    const frame = frameRef.current
    const row = (cardLine === null ? null : frame?.querySelector<HTMLElement>(`.gp-files__row[data-line="${cardLine - 1}"]`)) ?? null
    const cell = row?.querySelector<HTMLElement>('.gp-diff-cell') ?? null
    if (frame === null || row === null || cell === null) { setSpot(null); return }
    const box = frame.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    const head = Math.max(0, cell.getBoundingClientRect().left - box.left + (parseFloat(getComputedStyle(cell).paddingLeft) || 0))
    // Room to the right of the columns in front of the code; less than a
    // usable card, and the card spans the frame instead.
    const room = box.width - head - BLAME_CARD_EDGE
    const beside = room >= BLAME_CARD_MIN_WIDTH
    setSpot({
      top: rect.top - box.top,
      bottom: rect.bottom - box.top,
      left: beside ? head : BLAME_CARD_EDGE,
      width: Math.min(BLAME_CARD_WIDTH, room >= BLAME_CARD_MIN_WIDTH ? room : box.width - 2 * BLAME_CARD_EDGE),
      above: rect.top - box.top,
    })
  }, [cardLine, file.state.kind, code.wrap, blame?.column, column.width])
  const upward = spot !== null && spot.above >= BLAME_CARD_ROOM

  // Escape is read at the document rather than at the code view: the card is
  // raised by the pointer, and the focus may be anywhere — on the toolbar
  // button that switched the column on, or on nothing. It answers only for a
  // key typed in this view's panel while the view is on screen, and only when
  // no handler nearer the key took it. An overlay above (a dialog, the
  // full-screen reader) stops the key before it comes this far — unless a
  // card is up: the frame then carries the key-owner mark, the card takes
  // this Escape, and the reader closes on the next one.
  const escape = useRef({ pinned, shown, visible: code.visible })
  escape.current = { pinned, shown, visible: code.visible }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const frame = frameRef.current
      if (frame === null) return
      const element = event.target instanceof Element ? event.target : null
      const panel = frame.closest('.gp-panel') ?? frame
      const action = blameEscapeAction({
        key: event.key, composing: event.isComposing, defaultPrevented: event.defaultPrevented,
        inField: element !== null && element.closest('input, textarea, select, [contenteditable="true"], .gp-find') !== null,
        inScope: escape.current.visible && (event.target === document.body || (element !== null && panel.contains(element))),
        pinned: escape.current.pinned !== null, card: escape.current.shown,
      })
      if (action === null) return
      event.preventDefault()
      event.stopPropagation()
      dismiss()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [dismiss])

  // The code view is memoized: opening and closing the card re-renders this
  // frame only. That holds only while the handlers below keep one identity,
  // so they read what they need through a ref instead of closing over state.
  const latest = useRef({ index, pinned })
  latest.current = { index, pinned }
  const onDwell = useCallback((line: number | null): void => {
    if (latest.current.pinned === null) hover.move(line)
  }, [hover])
  // A scroll event says the card is out of date only once the view has really
  // moved: one that leaves the offsets as they were (a scrollIntoView that had
  // nothing to do) would close the card under a pointer that has not moved —
  // and nothing would raise it again.
  const scrollAt = useRef<{ readonly top: number; readonly left: number } | null>(null)
  const onScroll = useCallback((top: number, left: number): void => {
    frameRef.current?.style.setProperty('--gp-blame-scroll', `${left}px`)
    const before = scrollAt.current
    scrollAt.current = { top, left }
    if (before !== null && before.top === top && before.left === left) return
    dismiss()
  }, [dismiss])
  const onPick = useCallback((line: number): void => {
    const picked = blameAt(latest.current.index, line)
    if (picked === undefined) return
    hover.dismiss()
    // Picking the pinned run again lets it go; any other run takes its place.
    setPinned((current) => current !== null && current.line >= picked.start && current.line < picked.start + picked.count
      ? null
      : { commit: picked.commit, line })
  }, [hover])
  // A cell keeps to the date while the column is narrower than its full text:
  // at the default, or anywhere the column was dragged below that.
  const narrow = blameColumnNarrow(column.width)
  const gutter = useMemo<BlameGutter | undefined>(() => on && blame !== null ? {
    column: blame.column, index, narrow, pinned, pending: file.state.kind === 'loading',
    onDwell, onScroll, onDismiss: dismiss, onPick,
  } : undefined, [on, blame, index, narrow, pinned, file.state.kind, onDwell, onScroll, dismiss, onPick])

  const card = shown
    ? h('div', {
      key: 'card', className: 'gp-blame-card', 'data-blame-card': '',
      style: spot === null ? undefined : {
        top: (upward ? spot.top - BLAME_CARD_GAP : spot.bottom + BLAME_CARD_GAP),
        left: `${Math.round(spot.left)}px`,
        width: `${Math.round(spot.width)}px`,
        transform: upward ? 'translateY(-100%)' : undefined,
      },
      onPointerEnter: hover.enterCard, onPointerLeave: hover.leaveCard,
      // The card floats over the code: a press inside it is not the code's,
      // and must not dismiss it.
      onPointerDown: (e: ReactPointerEvent<HTMLDivElement>): void => e.stopPropagation(),
    }, h(BlameCard, {
      state: file.state, run, index, now: Date.now(), staleQuiet: !staleStated,
      onOpenDiff: (commit, path): void => { dismiss(); blame?.onOpenDiff(commit, path) },
      onLocate: (commit): void => { dismiss(); blame?.onLocate(commit) },
      onRetry: file.retry, onClose: dismiss, t,
    }))
    : null

  return h('div', {
    key: 'frame', ref: frameRef,
    className: 'gp-files__codewrap',
    // The column's width once it has been dragged; until then the default —
    // the date's width — comes from the style sheet, which also keeps the
    // column from getting narrower than that. The share keeps the code its
    // room however narrow the frame has become since.
    style: column.width === null ? undefined : { '--gp-blame-w': `min(${column.width}px, ${BLAME_COLUMN_MAX_SHARE * 100}%)` },
    ...(shown ? { [KEYS_OWNER_ATTR]: '' } : {}),
  }, [
    h(CodePreview, {
      content: code.content, path: code.path, wrap: code.wrap, visible: code.visible, t, lineChanges: code.lineChanges,
      ...(gutter === undefined ? {} : { blame: gutter }),
    }),
    // The column's edge, wherever the code has been scrolled to.
    columnShown ? h('div', {
      key: 'resize', className: 'gp-files__blame-resize', role: 'separator', 'aria-orientation': 'vertical',
      'aria-label': t('files.blameResize'), ...column.handleProps,
      // A drag moves the text under a pinned card, so the card no longer
      // describes the line it was placed by: it goes as the drag begins.
      onPointerDown: (e: { clientX: number; preventDefault: () => void }): void => {
        dismiss()
        column.handleProps.onPointerDown(e)
      },
    }) : null,
    card,
  ])
}

export function renderSourceView(code: CodePreviewProps, blame: BlameSourceViewProps | null, t: CodePreviewProps['t']): JSX.Element {
  return blame === null ? h(CodePreview, code) : h(BlameSourceView, { code, blame, t })
}

/** How long a stale answer stays quiet while the file is read again. */
const BLAME_STALE_QUIET_MS = 400
/** Room a card needs above its row; with less, it goes below. */
const BLAME_CARD_ROOM = 104
/** Space between a row and the card beside it. */
const BLAME_CARD_GAP = 4
/** The card's width, and what it needs to keep clear of the columns in front of the code. */
const BLAME_CARD_WIDTH = 420
const BLAME_CARD_MIN_WIDTH = 180
/** Space the card keeps from the frame's edges. */
const BLAME_CARD_EDGE = 6

/**
 * One code cell. A giant line (e.g. minified/inlined content) renders in full
 * — the panel never truncates what the user came to read — but its syntax
 * spans are dropped above MAX_LINE_CHARS: thousands of styled nodes in one
 * cell is the layout cost worth avoiding. Find matches stay marked (their
 * count is capped by the finder), so a hit on a long line keeps its context.
 */
function renderCodeLine(
  line: string,
  i: number,
  spans: readonly HighlightSpan[] | undefined,
  ranges: ReadonlyArray<readonly [number, number]> | undefined,
  active: Match | null,
  activeRef: { current: HTMLElement | null },
): JSX.Element {
  // An empty line is a <br>, not a text placeholder: it keeps the row's line
  // box and serializes as a line break, so a copied blank line stays blank. A
  // non-selectable NBSP spacer holds the height but leaves the line no text to
  // copy; a selectable one would leak U+00A0 into the copied text.
  if (line === '') return h('div', { key: `c${i}`, className: 'gp-diff-cell' }, h('br'))
  const cellSpans = line.length > MAX_LINE_CHARS ? undefined : spans
  if (ranges === undefined || ranges.length === 0) {
    return h('div', { key: `c${i}`, className: 'gp-diff-cell' }, cellSpans !== undefined
      ? cellSpans.map((span: HighlightSpan, j: number) => h('span', { key: j, style: span.style }, span.text))
      : line)
  }
  const activeRange = active !== null && active.line === i ? [active.start, active.end] as const : null
  return h('div', { key: `c${i}`, className: 'gp-diff-cell' }, markContent(line, ranges, cellSpans, `c${i}`, activeRange, activeRef))
}
