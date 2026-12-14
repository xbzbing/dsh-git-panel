/**
 * Files tab preview: the source view (virtualized, lazily highlighted, with an
 * in-panel Find) plus the image / placeholder branches, and the state union the
 * tab keeps per selected file. Split out of FilesTab so the tab itself stays a
 * tree + toolbar + pane assembly.
 */
import { createElement as h, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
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
  | { readonly kind: 'text'; readonly path: string; readonly root?: string; readonly content: string; readonly lines: number; readonly absolutePath?: string; readonly size?: number; readonly mtimeMs?: number; readonly sha256?: string; readonly edit?: FileEditInfo; readonly lineComparison?: FileLineComparison }
  | { readonly kind: 'image'; readonly path: string; readonly dataUrl: string; readonly content?: string; readonly lines?: number; readonly size?: number; readonly mtimeMs?: number; readonly lineComparison?: FileLineComparison }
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
      ...stat, ...source,
    }
  }
  if (fc.variant === 'text') {
    return {
      kind: 'text', path, content: fc.content ?? '', lines: fc.lines ?? 0, ...stat, ...edit, ...source,
      ...(fc.root !== undefined ? { root: fc.root } : {}),
      ...(fc.absolutePath !== undefined ? { absolutePath: fc.absolutePath } : {}),
    }
  }
  return { kind: 'binary', path, ...stat }
}

export function renderPreview(
  file: FileState, wrap: boolean, t: (key: GitKey, params?: Record<string, string | number>) => string,
  menuProps?: MenuTriggerHandlers, lineChanges?: readonly FileLineChange[],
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
      return h(CodePreview, { content: file.content, path: file.path, wrap, t, lineChanges })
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
export function CodePreview({ content, path, wrap, t, lineChanges }: { content: string; path: string; wrap: boolean; t: (key: GitKey, params?: Record<string, string | number>) => string; lineChanges?: readonly FileLineChange[] | undefined }): JSX.Element {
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

  const [findOpen, setFindOpen] = useState(false)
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
  useEffect(() => { setFindOpen(false); setQuery(''); setActiveIndex(0) }, [path])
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
      if (el === null || el.offsetParent === null) return
      e.preventDefault()
      setFindOpen(true)
      requestAnimationFrame(() => inputRef.current?.select())
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [containerRef])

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

  // A reveal is a one-shot request: only Find navigation may snap the window
  // onto the active match (the snap mounts it so scrollIntoView has a node to
  // hit), and it clears right after. A permanent snap would drag the window
  // back to a match the reader scrolled away from, leaving the viewport on the
  // spacer band — a blank pane (issue #201).
  const activeLine = matches.length > 0 ? matches[safeActive].line : -1
  const revealLine = useRevealRow(findOpen && needle !== '', activeLine, needle, () => {
    activeRef.current?.scrollIntoView({ block: 'center', inline: 'nearest' })
  })
  const { first: windowFirst, last: windowLast } = wrapActive
    ? { first: 0, last: total }
    : revealLine === null
      ? { first, last }
      : findWindowRange({ first, last }, revealLine, total, OVERSCAN)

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

  const active = matches.length > 0 ? matches[safeActive] : null
  const findBox = findOpen ? h(FindBar, {
    inputRef, query, matches: matches.length, active: safeActive, caseSensitive,
    onChange: setQuery, onToggleCase: () => setCaseSensitive((c) => !c),
    onStep: step, onClose: () => setFindOpen(false), t,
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
  for (const [from, to] of spans) {
    for (let i = from; i < to; i++) {
      const line = i + 1
      const change = gutter?.rows.get(line)
      const deleted = gutter?.gaps.get(line)
      const changeLabel = change === undefined ? undefined : t(change === 'added' ? 'files.lineAdded' : 'files.lineModified', { line })
      const before = i === 0 && firstGap !== undefined ? gapLabel(0, firstGap) : undefined
      const after = deleted === undefined ? undefined : gapLabel(line, deleted)
      const title = [before, changeLabel, after].filter((label) => label !== undefined).join('\n') || undefined
      windowRows.push(h('div', {
        key: i, className: 'gp-files__row', 'data-line': i, 'data-line-change': change,
        style: wrapActive ? undefined : { top: i * ROW_HEIGHT },
      }, [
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
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return
    if (e.key !== 'a' && e.key !== 'A' && e.code !== 'KeyA') return
    const target = e.target instanceof Element ? e.target : null
    if (target !== null && target.closest('input, textarea, select, button, [contenteditable="true"]') !== null) return
    e.preventDefault()
    selectAll()
  }
  const onPreviewMouseDown = (e: ReactMouseEvent<HTMLDivElement>): void => {
    const target = e.target instanceof Element ? e.target : null
    if (target !== null && target.closest('.gp-find, input, textarea, select, button') !== null) return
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
    style: { '--gp-gutter-w': gutterWidth(lines.length) },
    tabIndex: 0,
    role: 'region',
    'aria-label': t('files.previewLabel', { path }),
    onKeyDown: onPreviewKeyDown,
    onMouseDown: onPreviewMouseDown,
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
}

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
  // The NBSP keeps an empty line's row height; excluding it from selection keeps
  // Ctrl/⌘+A (and a manual drag) faithful — a copied blank line stays blank
  // instead of becoming U+00A0.
  if (line === '') return h('div', { key: `c${i}`, className: 'gp-diff-cell' }, h('span', { className: 'gp-files__blank' }, '\u00a0'))
  const cellSpans = line.length > MAX_LINE_CHARS ? undefined : spans
  if (ranges === undefined || ranges.length === 0) {
    return h('div', { key: `c${i}`, className: 'gp-diff-cell' }, cellSpans !== undefined
      ? cellSpans.map((span: HighlightSpan, j: number) => h('span', { key: j, style: span.style }, span.text))
      : line)
  }
  const activeRange = active !== null && active.line === i ? [active.start, active.end] as const : null
  return h('div', { key: `c${i}`, className: 'gp-diff-cell' }, markContent(line, ranges, cellSpans, `c${i}`, activeRange, activeRef))
}
