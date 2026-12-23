/** Side-by-side diff renderer with lazy syntax highlighting, on-demand gap
 * expansion, and word-level intra-line emphasis. Rows are windowed: only the
 * viewport (plus overscan) is mounted, so an "expand all" on a large file does
 * not tokenize and lay out the whole file at once. */
import { createElement as h, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import {
  buildSideBySide, flattenToUnified, isBinaryDiff, retargetTrailingGap,
  isImagePath, isSvgPath, summarize, gutterWidth, GAP_STEP, type GapInfo, type SideRow,
} from './diff.js'
import { languageForPath, useCodeHighlighter, type CodeHighlighter, type HighlightSpan } from '@deepseek-ai/dsh-client-ui-primitives'
import { splitHighlightSpans } from './code-spans.js'
import { memoizeHighlighter } from './highlight-cache.js'
import { useRevealRow } from './reveal-row.js'
import { isCodeWorkspacePath } from './edit-buffer.js'
import { buildTops, findWindowRange, lowerBound, windowRange } from './virtual-list.js'
import { useViewportTracker } from './use-viewport.js'
import { FindBar, markContent, matchRangesRaw, useDebounced, FIND_DEBOUNCE_MS, MAX_MATCHES } from './find.js'
import { ImageCompare } from './ImageCompare.js'
import type { GitPanelRemote } from './rpc.js'
import { DIFF_EXPAND_CONTEXT } from './types.js'
import { useGapExpander, type GapExpander } from './gap-expander.js'
import { useImageDiff } from './image-diff-hook.js'
import { imageSideLabel } from './menu-paths.js'
import { NoticeBar, useDismissedNotices } from './notice.js'
import type { GitKey } from './locales.js'
import type { DiffBase, DiffMode } from './views/diff/diff-types.js'
import { ReviewBar, useDiffReview, type DiffReview, type ReviewPicking } from './DiffReviewBar.js'
import { reviewRangeHas, type ReviewSide } from './review-quote.js'

/** unified = single inline column; split = side-by-side; before/after show one
 * side's full content. */
export type { DiffMode, DiffBase } from './views/diff/diff-types.js'

// --- row virtualization ---
// Code rows are exactly one line box tall; hunk and gap bands carry their own
// padding. Wrapping is the only thing that makes a code row taller, and every
// mounted row reports its real height back (see the measurement effect), so the
// estimates below only have to be close for the rows that were never on screen.
const EST_CODE_H = 20
const EST_HUNK_H = 27
const EST_GAP_H = 29
/** Rows kept mounted beyond the viewport on each side. */
const OVERSCAN_ROWS = 12
/** Viewport height assumed before the scroller reports its own, so the first
 * paint is already windowed rather than full. */
const VIEWPORT_FALLBACK = 600

/** Bound the match set so a pathological query (e.g. a single space) on a large
 * diff cannot build an unbounded array or paint tens of thousands of marks.
 * (MAX_MATCHES is shared from ./find.) */

/** Search state threaded into the code cells while Find is active. */
interface FindCtx {
  readonly perCell: ReadonlyMap<string, ReadonlyArray<readonly [number, number]>>
  readonly activeKey: string | null
  readonly activeRange: readonly [number, number] | null
  readonly activeRef: { current: HTMLElement | null }
}

interface DiffViewProps {
  readonly visible?: boolean
  readonly text: string
  readonly mode: DiffMode
  /** File path, used to pick a syntax-highlighting grammar. */
  readonly path?: string
  /** Present with base → a binary image fetches old/new panes instead;
   * also the source for on-demand gap (hidden-context) expansion. */
  readonly remote?: GitPanelRemote
  readonly sessionId?: string
  /** Diff base and, for `commit` the commit or for `rev` the revision to
   * compare against. Kept as plain values (never an object built during render)
   * so the memoized component is not invalidated on every parent render. */
  readonly base?: DiffBase
  readonly commit?: string
  /** The revision a `base: 'rev'` comparison reads its old side from. */
  readonly rev?: string
  /** True when `text` was read with "expand all" context. Only then can hidden
   * context be a surprise, so only then does the capped notice render. Callers
   * pass the expansion of the text on screen, not the toolbar's pending one:
   * a context switch keeps the old text until the new one arrives. */
  readonly expanded?: boolean
  /** The host flagged the diff text as truncated (the runner dropped the head
   * of its output at the cap): surviving hunks stay readable, but the header and
   * opening hunks are missing and the +/- counts under-report. */
  readonly truncated?: boolean
  /** New-side total line count from the diff query — the only fact that can
   * tell whether hidden context follows the last hunk (git caps trailing
   * context at -U, so the text alone is ambiguous at the file end). Required:
   * a caller that omits it would silently lose the trailing expand control. */
  readonly newLines: number
  /** Line comments into the composer (ADR-0039). Absent: the gutters stay
   * plain numbers. Must be a stable object — this component is memoized. */
  readonly review?: DiffReview
  readonly t: (key: GitKey, params?: Record<string, string | number>) => string
}

export const DiffView = memo(function DiffView({ visible = true, text, mode, path, remote, sessionId, base, commit, rev, expanded, truncated, newLines, review, t }: DiffViewProps): JSX.Element {
  const dismissedNotices = useDismissedNotices()
  const baseRows = useMemo(() => buildSideBySide(text, newLines), [text, newLines])
  const binary = isBinaryDiff(text)

  const hl = useCodeHighlighter(path === undefined ? undefined : isCodeWorkspacePath(path) ? 'json' : languageForPath(path))
  // Rows re-render as the window moves and whenever an ancestor re-renders;
  // tokenizing the same line twice is the most expensive thing this view does.
  const hlCached = useMemo(() => memoizeHighlighter(hl), [hl])

  // Rows are stateful so revealed gap context can be spliced in. Reseed only
  // when the diff text itself changes: a newer line count for the same text (a
  // poll re-pull after the file grew below the last hunk) re-derives just the
  // trailing gap, so an expanded region is not silently collapsed under the
  // reader. Retargeting is impossible without the parser's counters — then the
  // rows are reseeded, which is the old behaviour.
  const [rows, setRows] = useState<readonly SideRow[]>(baseRows)
  const seededText = useRef(text)
  useEffect(() => {
    if (seededText.current !== text) {
      seededText.current = text
      setRows(baseRows)
      return
    }
    setRows((prev) => retargetTrailingGap(prev, newLines) ?? baseRows)
  }, [text, newLines, baseRows])
  const expand = useGapExpander(setRows, remote, sessionId, path, base, commit, text, newLines)
  const reviewState = useDiffReview(review, text, rows, path)
  const picking = reviewState.picking
  const reviewAnchor = reviewState.draft?.range ?? null
  const clearReview = reviewState.clear
  // The gutter that last had focus: the roving Tab stop follows the reader.
  const [stopKey, setStopKey] = useState<string | null>(null)
  useEffect(() => { setStopKey(null) }, [path, review])
  // Closing the form from inside it (Cancel, Escape) hands the keyboard back to
  // the gutter it was opened from, so the reader keeps their place instead of
  // dropping to <body>; a gutter only mounted above the viewport (the overscan
  // band) is scrolled in rather than left focused out of sight. An added
  // comment leaves focus alone: the composer has already taken it.
  const closeReview = useCallback((): void => {
    const wrap = containerRef.current
    const inForm = wrap?.querySelector('.gp-review')?.contains(document.activeElement) === true
    clearReview()
    if (!inForm || wrap === null) return
    const target = (reviewAnchor === null ? null : wrap.querySelector<HTMLElement>(gutterSelector(reviewAnchor.side, reviewAnchor.anchor)))
      ?? wrap.querySelector<HTMLElement>('.gp-diff-no--pick[tabindex="0"]')
      ?? wrap.querySelector<HTMLElement>('.gp-diff-no--pick')
    target?.focus()
  }, [clearReview, reviewAnchor])

  // An SVG is both an image (rendered old/new comparison) and text (a source
  // diff). It gets a render/source toggle, defaulting to the rendered view;
  // raster binaries only ever have the rendered comparison.
  const svg = path !== undefined && isSvgPath(path)
  const [svgView, setSvgView] = useState<SvgView>('render')
  useEffect(() => { setSvgView('render') }, [path])

  const imageable = (binary || svg) && path !== undefined && isImagePath(path)
    && remote !== undefined && sessionId !== undefined && base !== undefined
  // An SVG showing its source diff doesn't need the image fetch.
  const wantImage = imageable && (!svg || svgView === 'render')
  const image = useImageDiff(
    wantImage ? remote : undefined, wantImage ? sessionId : undefined, wantImage ? path : undefined,
    wantImage ? base : undefined, wantImage ? commit : undefined, wantImage ? rev : undefined, visible,
  )

  // In-diff Find (Ctrl/Cmd+F): matches are computed over every row of the
  // active mode — not just the mounted window — so the count and next/prev walk
  // stay complete while only visible matches render marks.
  const findSource = useMemo(() => ({ text, path }), [text, path])
  const [findFor, setFindFor] = useState<typeof findSource | null>(null)
  const findOpen = findFor === findSource
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const activeRef = useRef<HTMLElement | null>(null)
  useEffect(() => { setFindFor(null); setQuery(''); setActiveIndex(0) }, [findSource])

  // The two per-mode render lists: `unified`/`split` walk SideRows, `before`/
  // `after` walk the one-sided line projection. Both are indexed by the same
  // key scheme the code cells use, so a Find match's key names its row.
  const unified = useMemo(() => (mode === 'unified' ? flattenToUnified(rows) : null), [mode, rows])
  const numbered = useMemo(
    () => (mode === 'before' ? beforeLines(rows) : mode === 'after' ? afterLines(rows) : null),
    [mode, rows],
  )
  const cells = useMemo(() => collectCells(rows, unified, numbered), [rows, unified, numbered])
  // Gutter width: the highest line number any of these rows can print, plus the
  // host's new-side count when it is trustworthy — a hunk at line 1200 needs four
  // digits even before the rows above it are expanded.
  const gutterW = useMemo(() => {
    let max = newLines > 0 ? newLines : 0
    for (const row of rows) {
      if (row.leftNo !== null && row.leftNo > max) max = row.leftNo
      if (row.rightNo !== null && row.rightNo > max) max = row.rightNo
    }
    return gutterWidth(max)
  }, [rows, newLines])
  // Cache a lowercased copy of every visible cell once per (mode, rows); a
  // case-insensitive scan reuses it instead of re-lowercasing on each query.
  const lowerCells = useMemo(() => cells.map((c) => ({ key: c.key, text: c.text.toLowerCase() })), [cells])
  const debouncedQuery = useDebounced(query, FIND_DEBOUNCE_MS)
  const needle = caseSensitive ? debouncedQuery : debouncedQuery.toLowerCase()
  const scanCells = caseSensitive ? cells : lowerCells
  const matches = useMemo(() => findMatches(scanCells, needle), [scanCells, needle])
  useEffect(() => { setActiveIndex(0) }, [needle])
  const safeActive = matches.length === 0 ? 0 : Math.min(activeIndex, matches.length - 1)
  const active = matches.length > 0 ? matches[safeActive]! : null
  const activeKey = active?.cellKey ?? null

  const perCell = useMemo(() => {
    const map = new Map<string, Array<readonly [number, number]>>()
    for (const m of matches) {
      const arr = map.get(m.cellKey) ?? []
      arr.push([m.start, m.end])
      map.set(m.cellKey, arr)
    }
    return map
  }, [matches])

  const findVisible = visible && !wantImage && (!binary || svg)
  // Use the exact cell and range, not the object returned by a rescan: opening
  // a gap elsewhere must not pull the reader back to an unchanged match.
  const matchStart = active?.start
  const matchEnd = active?.end
  const revealRequest = useMemo(() => findOpen && activeKey !== null
    ? { row: cellRow(activeKey), mode, needle, matchStart, matchEnd }
    : null, [findOpen, activeKey, mode, needle, matchStart, matchEnd])
  const revealRow = useRevealRow(revealRequest, findVisible, activeRef)

  const step = useCallback((delta: number) => {
    setActiveIndex((cur) => matches.length === 0 ? 0 : (cur + delta + matches.length) % matches.length)
  }, [matches.length])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F'))) return
      const el = containerRef.current
      if (!findVisible || el === null || el.offsetParent === null) return
      e.preventDefault()
      setFindFor(findSource)
      requestAnimationFrame(() => inputRef.current?.select())
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [findSource, findVisible])

  // --- windowing ---
  // DiffView owns the scroller: the window math needs the viewport height on
  // the very first paint, which a caller-owned container could not provide.
  const { setEl: setViewportEl, viewport, elRef: scrollerRef } = useViewportTracker()
  const bodyRef = useRef<HTMLDivElement | null>(null)
  /** Body offset inside the scroller's content box (0 unless the scroller is
   * given a header); subtracted from scrollTop to get the visible row range. */
  const [bodyOffset, setBodyOffset] = useState(0)
  const [measureTick, setMeasureTick] = useState(0)

  // Measured row heights, dropped when the row list or the layout changes shape
  // (a gap splice, a new diff, another mode) — derived during render so the
  // first render after the change never mixes in stale heights.
  const heightState = useRef<{ mode: DiffMode; rows: readonly SideRow[]; heights: number[] }>({ mode, rows, heights: [] })
  if (heightState.current.mode !== mode || heightState.current.rows !== rows) {
    heightState.current = { mode, rows, heights: [] }
  }
  const heights = heightState.current.heights

  const count = unified !== null ? unified.length : numbered !== null ? numbered.length : rows.length
  const estimateAt = useCallback((i: number): number => {
    const row: SideRow | null = unified !== null ? unified[i] ?? null : numbered === null ? rows[i] ?? null : null
    if (row === null) return EST_CODE_H
    return row.kind === 'hunk' ? EST_HUNK_H : row.kind === 'gap' ? EST_GAP_H : EST_CODE_H
  }, [unified, numbered, rows])
  // `heights` is mutated in place by the measurement effect below; measureTick
  // is the signal that it changed.
  const allHeights = useMemo(() => {
    const out = new Array<number>(count)
    for (let i = 0; i < count; i++) {
      const measured = heights[i]
      out[i] = measured !== undefined && measured > 0 ? measured : estimateAt(i)
    }
    return out
  // `heights` stays a dep because a mode/rows change replaces the array;
  // `measureTick` adds the in-place measurement updates on top.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count, heights, estimateAt, measureTick])
  const tops = useMemo(() => buildTops(allHeights), [allHeights])

  const effHeight = viewport.height > 0 ? viewport.height : VIEWPORT_FALLBACK
  const { first, last } = windowRange(tops, Math.max(0, viewport.top - bodyOffset), effHeight, OVERSCAN_ROWS * EST_CODE_H)
  // A reveal mounts the match for `scrollIntoView`. findWindowRange snaps onto a
  // match lying outside the window instead of spanning the gap to it: a span
  // mounts every row between the viewport and the match in one commit — the
  // freeze this view exists to remove. Only a pending reveal may snap; the
  // window otherwise follows the viewport so scrolling never lands on a spacer.
  const { first: windowFirst, last: windowLast } = revealRow === null
    ? { first, last }
    : findWindowRange({ first, last }, tops, revealRow, effHeight, OVERSCAN_ROWS * EST_CODE_H)

  // Rows report their real height after every commit: wrapping makes a code row
  // taller than its estimate, and the prefix sums have to follow so the
  // scrollbar and the window stay honest. Corrections are applied only when
  // they differ by more than a sub-pixel, so this settles after one pass.
  // Deliberately dependency-free: this re-measures the DOM after *every*
  // commit. Scoping it to [scrollerRef, bodyOffset, heights] would skip the
  // commits where the layout reflows but those identities stay put — a width
  // or font change re-wraps rows without touching heights — and scroll
  // commits after a resize (viewport isn't in that list either), leaving
  // stale heights in the window math.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const body = bodyRef.current
    const scroller = scrollerRef.current
    if (body === null || scroller === null) return
    const bodyTop = body.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
    if (Math.abs(bodyTop - bodyOffset) > 0.5) setBodyOffset(bodyTop)
    const seen = new Map<number, number>()
    for (const node of body.querySelectorAll<HTMLElement>('[data-r]')) {
      const i = Number(node.dataset.r)
      const height = node.getBoundingClientRect().height
      if (!Number.isFinite(height) || height <= 0) continue
      const prev = seen.get(i)
      if (prev === undefined || height > prev) seen.set(i, height)
    }
    let changed = false
    for (const [i, height] of seen) {
      const current = heights[i]
      if (current === undefined || Math.abs(current - height) > 0.5) {
        heights[i] = height
        changed = true
      }
    }
    if (changed) setMeasureTick((n) => n + 1)
  })

  // Rendered comparison (raster binary always; SVG in 'render' mode).
  if (wantImage) {
    const rendered = ((): JSX.Element => {
      if (image.kind === 'idle' || image.kind === 'loading') return h('div', { className: 'gp-empty' }, t('common.loading'))
      if (image.kind === 'ready') {
        const res = image.res
        if (res.tooLarge === true) return h('div', { className: 'gp-empty' }, t('diff.tooLarge'))
        if (res.mime !== null && (res.old !== undefined || res.new !== undefined)) {
          // The old side's download name names the revision it was read from.
          const oldLabel = imageSideLabel(base, commit, rev)
          return h(ImageCompare, {
            oldUrl: res.old, newUrl: res.new, mode, t,
            ...(path === undefined ? {} : { path }),
            ...(oldLabel === undefined ? {} : { oldLabel }),
          })
        }
      }
      // failed / unsupported / no sides.
      return h('div', { className: 'gp-empty' }, t('diff.binary'))
    })()
    // An SVG keeps its render/source toggle above the rendered panes; a raster
    // binary has no source view, so it renders bare.
    return svg ? svgFrame(svgView, setSvgView, rendered, t) : rendered
  }

  // Raster binary with no usable rendered comparison.
  if (binary && !svg) return h('div', { className: 'gp-empty' }, t('diff.binary'))

  const find: FindCtx | null = findOpen && needle !== '' ? {
    perCell, activeKey, activeRange: active !== null ? [active.start, active.end] : null, activeRef,
  } : null

  /** A band reserving the height of the rows outside the mounted window; it
   * spans every grid column so it occupies a row of its own. */
  const spacer = (key: string, height: number): JSX.Element | null =>
    height > 0.5
      ? h('div', { key, className: 'gp-diff__spacer', style: { gridColumn: '1 / -1', height: `${height}px` } })
      : null
  const leadPad = spacer('lead', tops[windowFirst]!)
  const tailPad = spacer('tail', tops[count]! - tops[windowLast]!)

  // One gutter takes Tab (a roving tab stop), so a keyboard reader enters the
  // numbers once instead of tabbing through every line. The stop follows the
  // last gutter focused; before anything is focused it is the picked range's
  // anchor, and failing that the first numbered line of the *viewport* — the
  // window reaches above it (overscan), and seeding there would scroll the diff
  // backwards on the first Tab.
  const gutters: GutterPicking | null = ((): GutterPicking | null => {
    if (picking === null) return null
    const anchor = picking.range === null ? null : gutterKey(picking.range.side, picking.range.anchor)
    // The mounted window starts an overscan band above the viewport; the row the
    // reader actually sees first is the one at the scroll offset.
    const viewportTopRow = lowerBound(tops, Math.max(0, viewport.top - bodyOffset))
    const mounted = new Set<string>()
    let viewportFirstKey: string | null = null
    const visit = (index: number, side: ReviewSide, no: number | null): void => {
      if (no === null) return
      const key = gutterKey(side, no)
      mounted.add(key)
      if (viewportFirstKey === null && index >= viewportTopRow) viewportFirstKey = key
    }
    for (let i = windowFirst; i < windowLast; i++) {
      if (numbered !== null) { visit(i, mode === 'before' ? 'L' : 'R', numbered[i]!.no); continue }
      const row = (unified ?? rows)[i]!
      if (row.kind === 'hunk' || row.kind === 'gap') continue
      visit(i, 'L', row.leftNo)
      visit(i, 'R', row.rightNo)
    }
    const stop = [stopKey, anchor, viewportFirstKey].find((key) => key !== null && mounted.has(key)) ?? null
    return { ...picking, stop, onFocus: setStopKey }
  })()

  // Text diff (regular files, and an SVG in 'source' mode). Each mode renders
  // only [windowFirst, windowLast) of its own row list.
  const body = ((): JSX.Element => {
    if (text.trim() === '') return h('div', { className: 'gp-empty' }, t('diff.empty'))
    if (numbered !== null) {
      const lines: Array<JSX.Element | null> = [leadPad]
      for (let i = windowFirst; i < windowLast; i++) {
        const line = numbered[i]!
        const side: ReviewSide = mode === 'before' ? 'L' : 'R'
        const sel = reviewRangeHas(picking?.range ?? null, side, line.no)
        lines.push(gutterCell(`n${i}`, line.no, side, gutters, sel))
        lines.push(codeCell(`gp-diff-cell${sel ? ' gp-diff-cell--sel' : ''}`, `c${i}`, line.text, hlCached, find, i))
      }
      lines.push(tailPad)
      return h('div', { className: 'gp-diff__single', ref: bodyRef }, lines)
    }
    if (unified !== null) {
      const out: Array<JSX.Element | null> = [leadPad]
      for (let i = windowFirst; i < windowLast; i++) {
        out.push(...renderUnifiedRow(unified[i]!, i, hlCached, expand, find, t, gutters))
      }
      out.push(tailPad)
      return h('div', { className: 'gp-diff__unified', ref: bodyRef }, out)
    }
    const out: Array<JSX.Element | null> = [leadPad]
    for (let i = windowFirst; i < windowLast; i++) {
      out.push(...renderRow(rows[i]!, i, hlCached, expand, find, t, gutters))
    }
    out.push(tailPad)
    return h('div', { className: 'gp-diff__side', ref: bodyRef }, out)
  })()

  const findBox = findOpen ? h(FindBar, {
    key: 'find', inputRef, query, matches: matches.length, active: safeActive, caseSensitive,
    onChange: setQuery, onToggleCase: () => setCaseSensitive((c) => !c),
    onStep: step, onClose: () => setFindFor(null), t,
  }) : null
  // The text on screen was read with a full expansion but hidden context
  // remains → say so, and drop the notice the moment the last gap is consumed.
  // Reading the parsed rows rather than the requested context size is what
  // makes it exact: git can cover a whole file at 2000 lines of context when
  // nearby edits merge their hunks, and can leave a gap short of 4000 lines
  // when a hunk hugs one file edge.
  const capped = expanded === true && rows.some((r) => r.kind === 'gap')
  const truncatedText = t('diff.truncated')
  const cappedText = t('diff.expandCapped', { n: DIFF_EXPAND_CONTEXT })
  // A failed reveal states its host reason when it has one (a file over the
  // read cap names itself); the localized line is the anchor either way.
  const failedText = expand.failed === null ? null
    : expand.failed === '' ? t('diff.expandFailed')
      : `${t('diff.expandFailed')}: ${expand.failed}`
  // Dismissal is scoped to the file: this instance survives file switches (the
  // changes pane keys it 'diff'), so a text-only key would suppress the banner
  // for every later truncated file.
  const noticeKey = (text: string): string => `${path ?? ''}\u0000${text}`
  const wrapped = h('div', { className: 'gp-diff__wrap', ref: containerRef }, [
    findBox,
    truncated === true && !dismissedNotices.isDismissed(noticeKey(truncatedText))
      ? h(NoticeBar, { key: 'truncated', text: truncatedText, closeLabel: t('common.close'), onClose: () => dismissedNotices.dismiss(noticeKey(truncatedText)) })
      : null,
    capped && !dismissedNotices.isDismissed(noticeKey(cappedText))
      ? h(NoticeBar, { key: 'capped', text: cappedText, closeLabel: t('common.close'), onClose: () => dismissedNotices.dismiss(noticeKey(cappedText)) })
      : null,
    failedText !== null && !dismissedNotices.isDismissed(noticeKey(failedText))
      ? h(NoticeBar, { key: 'expand-failed', text: failedText, closeLabel: t('common.close'), onClose: () => dismissedNotices.dismiss(noticeKey(failedText)) })
      : null,
    h('div', { key: 'scroll', className: 'gp-diff__scroll', ref: setViewportEl, style: { '--gp-gutter-w': gutterW } }, body),
    review !== undefined && path !== undefined && reviewState.draft !== null
      ? h(ReviewBar, { key: 'review', review, path, draft: reviewState.draft, stale: reviewState.stale, onDone: closeReview, t })
      : null,
  ])
  return svg ? svgFrame(svgView, setSvgView, wrapped, t) : wrapped
})

/** A single match location within the diff, addressed by visible cell key. */
interface DiffMatch { readonly cellKey: string; readonly start: number; readonly end: number }

/** Row index encoded in a cell key (`c12`, `l3`, `r3`), or -1 when unparseable. */
function cellRow(key: string): number {
  const n = Number(key.slice(1))
  return Number.isFinite(n) ? n : -1
}

/** Ordered visible code cells for the active mode, keyed as their render fns. */
function collectCells(
  rows: readonly SideRow[],
  unified: readonly SideRow[] | null,
  numbered: readonly NumberedLine[] | null,
): Array<{ key: string; text: string }> {
  const cells: Array<{ key: string; text: string }> = []
  if (numbered !== null) { numbered.forEach((l, i) => cells.push({ key: `c${i}`, text: l.text })); return cells }
  if (unified !== null) {
    unified.forEach((row, i) => {
      if (row.kind === 'hunk' || row.kind === 'gap') return
      const content = row.rightText ?? row.leftText ?? ''
      if (content !== '') cells.push({ key: `c${i}`, text: content })
    })
    return cells
  }
  rows.forEach((row, i) => {
    if (row.kind === 'hunk' || row.kind === 'gap') return
    if (row.leftText !== null && row.leftText !== '') cells.push({ key: `l${i}`, text: row.leftText })
    if (row.rightText !== null && row.rightText !== '') cells.push({ key: `r${i}`, text: row.rightText })
  })
  return cells
}

/** Substring matches across the (already case-normalized) cells, capped. Both
 * `cells[].text` and `needle` are pre-normalized by the caller. */
function findMatches(cells: ReadonlyArray<{ key: string; text: string }>, needle: string): DiffMatch[] {
  if (needle === '') return []
  const out: DiffMatch[] = []
  for (const cell of cells) {
    for (const [start, end] of matchRangesRaw(cell.text, needle)) {
      out.push({ cellKey: cell.key, start, end })
      if (out.length >= MAX_MATCHES) return out
    }
  }
  return out
}

type SvgView = 'render' | 'source'

/** Wrap SVG diff content with a render/source toggle bar above it. */
function svgFrame(
  view: SvgView, onView: (v: SvgView) => void, body: JSX.Element,
  t: (key: GitKey, params?: Record<string, string | number>) => string,
): JSX.Element {
  const btn = (v: SvgView, label: string): JSX.Element =>
    h('button', {
      key: v, type: 'button',
      className: `gp-seg__btn${view === v ? ' gp-seg__btn--active' : ''}`,
      'aria-pressed': view === v,
      onClick: () => onView(v),
    }, label)
  return h('div', { className: 'gp-svgdiff' }, [
    h('div', { key: 'bar', className: 'gp-svgdiff__bar' },
      h('div', { className: 'gp-seg' }, [btn('render', t('diff.svgRender')), btn('source', t('diff.svgSource'))])),
    h('div', { key: 'body', className: 'gp-svgdiff__body' }, body),
  ])
}

/** Syntax runs are React text nodes, not untrusted HTML. */
function syntaxRuns(spans: readonly HighlightSpan[], prefix = ''): JSX.Element[] {
  return spans.map((span, i) => h('span', { key: `${prefix}${i}`, style: span.style }, span.text))
}

/** Wrap Find matches in the given cell's content with <mark>, keeping syntax. */
function withFindMarks(
  content: string, cellKey: string, find: FindCtx | null, spans: readonly HighlightSpan[] | undefined,
): Array<JSX.Element | string> | null {
  if (find === null) return null
  const ranges = find.perCell.get(cellKey)
  if (ranges === undefined || ranges.length === 0) return null
  const activeRange = find.activeKey === cellKey ? find.activeRange : null
  return markContent(content, ranges, spans, cellKey, activeRange, find.activeRef)
}

/** A highlighted code cell, or plain text until its grammar loads. Find
 * matches (when active) are marked in place, preserving syntax colors.
 * `row` marks the element for the row-height measurement. */
function codeCell(
  className: string, key: string, content: string, hl: CodeHighlighter,
  find: FindCtx | null = null, row = -1,
): JSX.Element {
  const attrs = { key, className, 'data-r': row >= 0 ? row : undefined }
  // An empty line is a <br>: it holds the line box and serializes as an empty
  // line in a selection; a text placeholder would be copied as U+00A0.
  if (content === '') return h('div', attrs, h('br'))
  const spans = hl(content)?.[0]
  const marked = withFindMarks(content, key, find, spans)
  if (marked !== null) return h('div', attrs, marked)
  return h('div', attrs, spans === undefined ? content : syntaxRuns(spans))
}

/** Highlight the whole line once, then split runs at the word-diff boundaries.
 * When Find is active on this cell, match marks take precedence over the
 * word-diff emphasis (both are just spans; the search overlay wins visually). */
function wordCell(
  className: string, key: string, content: string, range: readonly [number, number],
  wordCls: string, hl: CodeHighlighter, find: FindCtx | null = null, row = -1,
): JSX.Element {
  const attrs = { key, className, 'data-r': row >= 0 ? row : undefined }
  const spans = hl(content)?.[0] ?? [{ text: content, style: {} }]
  const marked = withFindMarks(content, key, find, spans)
  if (marked !== null) return h('div', attrs, marked)
  const [pre, changed, post] = splitHighlightSpans(spans, range)
  // A pure insertion leaves one side with an empty changed run. The span still
  // marks the insertion point, but its NBSP is visual only and must stay out
  // of a copied selection.
  return h('div', attrs, [
    ...syntaxRuns(pre, 'p'),
    h('span', { key: 'w', className: changed.length === 0 ? `${wordCls} gp-diff-word--empty` : wordCls }, changed.length === 0 ? '\u00a0' : syntaxRuns(changed)),
    ...syntaxRuns(post, 's'),
  ])
}

/** One numbered code line for the single-column before/after views. */
interface NumberedLine {
  readonly no: number | null
  readonly text: string
}

/** Before view: every row that had a left (old) side, in order. */
function beforeLines(rows: readonly SideRow[]): NumberedLine[] {
  return rows.filter((r) => r.leftText !== null).map((r) => ({ no: r.leftNo, text: r.leftText as string }))
}
/** After view: every row that had a right (new) side, in order. */
function afterLines(rows: readonly SideRow[]): NumberedLine[] {
  return rows.filter((r) => r.rightText !== null).map((r) => ({ no: r.rightNo, text: r.rightText as string }))
}

/** The picking state plus the one gutter that takes Tab ({@link gutterKey}). */
interface GutterPicking extends ReviewPicking {
  readonly stop: string | null
  /** The stop follows the gutter that last had focus. */
  readonly onFocus: (key: string) => void
}

/** A gutter's identity within one diff: its side and line. */
function gutterKey(side: ReviewSide, line: number): string {
  return `${side}${line}`
}

function gutterSelector(side: ReviewSide, line: number): string {
  return `.gp-diff-no--pick[data-side="${side}"][data-line="${line}"]`
}

/** Move focus to the next (or previous) picking gutter of the same side, in
 * document order; the browser scrolls it into view, and the window follows. */
function stepGutter(from: HTMLElement, side: ReviewSide, delta: 1 | -1): void {
  const scroll = from.closest('.gp-diff__scroll')
  if (scroll === null) return
  const all = [...scroll.querySelectorAll<HTMLElement>(`.gp-diff-no--pick[data-side="${side}"]`)]
  all[all.indexOf(from) + delta]?.focus()
}

/**
 * Join the non-empty parts of a class list. A neutral row carries no change
 * class, and an unconditional space would leave it with a trailing one — a
 * second spelling of the same element for anything comparing the attribute.
 */
function classes(...parts: readonly string[]): string {
  return parts.filter((part) => part !== '').join(' ')
}

/**
 * A line-number cell. With comments on, a numbered cell picks its line (Shift
 * grows the range) by click, Enter or Space, and ArrowUp / ArrowDown walk the
 * same side; the cell stays a plain grid cell so the row geometry and its
 * measurement are the same with comments on or off.
 */
function gutterCell(key: string, no: number | null, side: ReviewSide, picking: GutterPicking | null, selected: boolean, changeClass = ''): JSX.Element {
  const className = classes('gp-diff-no', changeClass)
  if (picking === null || no === null) return h('div', { key, className }, no ?? '')
  return h('div', {
    key, className: classes(className, 'gp-diff-no--pick', selected ? 'gp-diff-no--sel' : ''),
    'data-side': side, 'data-line': no,
    role: 'button', tabIndex: picking.stop === gutterKey(side, no) ? 0 : -1,
    'aria-label': gutterKey(side, no), 'aria-current': selected ? 'true' : undefined,
    onFocus: () => picking.onFocus(gutterKey(side, no)),
    onClick: (e: { shiftKey: boolean; preventDefault: () => void }) => {
      // Shift+click would otherwise extend the page's text selection too.
      if (e.shiftKey) e.preventDefault()
      picking.pick(side, no, e.shiftKey)
    },
    onKeyDown: (e: { key: string; shiftKey: boolean; currentTarget: HTMLElement; preventDefault: () => void }) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); picking.pick(side, no, e.shiftKey) }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); stepGutter(e.currentTarget, side, e.key === 'ArrowDown' ? 1 : -1) }
    },
  }, no)
}

function renderRow(
  row: SideRow, i: number, hl: CodeHighlighter,
  expand: GapExpander, find: FindCtx | null, t: (key: GitKey, params?: Record<string, string | number>) => string,
  picking: GutterPicking | null = null,
): JSX.Element[] {
  if (row.kind === 'hunk') {
    return [h('div', { key: `h${i}`, className: 'gp-diff-row--hunk gp-diff-cell', style: { gridColumn: '1 / -1' }, 'data-r': i }, row.text ?? '')]
  }
  if (row.kind === 'gap') {
    return [renderGap(row.gap!, i, expand, t)]
  }
  const leftSel = reviewRangeHas(picking?.range ?? null, 'L', row.leftNo)
  const rightSel = reviewRangeHas(picking?.range ?? null, 'R', row.rightNo)
  const leftChange = row.kind === 'del' || row.kind === 'mod' ? 'gp-diff-row--del' : ''
  const rightChange = row.kind === 'add' || row.kind === 'mod' ? 'gp-diff-row--add' : ''
  const leftCls = classes('gp-diff-cell', leftChange, leftSel ? 'gp-diff-cell--sel' : '')
  const rightCls = classes('gp-diff-cell', rightChange, rightSel ? 'gp-diff-cell--sel' : '')
  const leftCell = row.leftText === null
    ? h('div', { key: `l${i}`, className: leftCls })
    : row.kind === 'mod' && row.leftWord !== undefined
      ? wordCell(leftCls, `l${i}`, row.leftText, row.leftWord, 'gp-diff-word gp-diff-word--del', hl, find, i)
      : codeCell(leftCls, `l${i}`, row.leftText, hl, find, i)
  const rightCell = row.rightText === null
    ? h('div', { key: `r${i}`, className: rightCls })
    : row.kind === 'mod' && row.rightWord !== undefined
      ? wordCell(rightCls, `r${i}`, row.rightText, row.rightWord, 'gp-diff-word gp-diff-word--add', hl, find, i)
      : codeCell(rightCls, `r${i}`, row.rightText, hl, find, i)
  return [
    gutterCell(`ln${i}`, row.leftNo, 'L', picking, leftSel, leftChange),
    leftCell,
    gutterCell(`rn${i}`, row.rightNo, 'R', picking, rightSel, rightChange),
    rightCell,
  ]
}

/**
 * One unified (inline) row: a full-width line-number gutter (old|new) + one
 * code column tinted by add/del. Gap/hunk rows reuse the split renderers so
 * on-demand expansion works identically in both layouts.
 */
function renderUnifiedRow(
  row: SideRow, i: number, hl: CodeHighlighter,
  expand: GapExpander, find: FindCtx | null, t: (key: GitKey, params?: Record<string, string | number>) => string,
  picking: GutterPicking | null = null,
): JSX.Element[] {
  if (row.kind === 'hunk') {
    return [h('div', { key: `h${i}`, className: 'gp-diff-row--hunk gp-diff-cell', style: { gridColumn: '1 / -1' }, 'data-r': i }, row.text ?? '')]
  }
  if (row.kind === 'gap') {
    return [renderGap(row.gap!, i, expand, t)]
  }
  const isDel = row.kind === 'del'
  const isAdd = row.kind === 'add'
  const oldSel = reviewRangeHas(picking?.range ?? null, 'L', row.leftNo)
  const newSel = reviewRangeHas(picking?.range ?? null, 'R', row.rightNo)
  const changeClass = isAdd ? 'gp-diff-row--add' : isDel ? 'gp-diff-row--del' : ''
  const rowCls = classes(changeClass, oldSel || newSel ? 'gp-diff-cell--sel' : '')
  const sign = isAdd ? '+' : isDel ? '\u2212' : '\u00a0'
  const content = row.rightText ?? row.leftText ?? ''
  const wordRange = isAdd ? row.rightWord : isDel ? row.leftWord : undefined
  const wordCls = isAdd ? 'gp-diff-word gp-diff-word--add' : 'gp-diff-word gp-diff-word--del'
  const codeCls = classes('gp-diff-cell', 'gp-diff-uni__code', rowCls)
  const code = wordRange !== undefined
    ? wordCell(codeCls, `c${i}`, content, wordRange, wordCls, hl, find, i)
    : codeCell(codeCls, `c${i}`, content, hl, find, i)
  return [
    gutterCell(`ol${i}`, row.leftNo, 'L', picking, oldSel, changeClass),
    gutterCell(`nl${i}`, row.rightNo, 'R', picking, newSel, changeClass),
    h('div', { key: `sg${i}`, className: classes('gp-diff-uni__sign', rowCls) }, sign),
    code,
  ]
}

/** A collapsed-context band spanning both sides, with expand controls. */
function renderGap(
  gap: GapInfo, i: number, expand: GapExpander,
  t: (key: GitKey, params?: Record<string, string | number>) => string,
): JSX.Element {
  const busyAll = expand.busy === `${gap.rightStart}:all`
  const busyUp = expand.busy === `${gap.rightStart}:up`
  const busyDown = expand.busy === `${gap.rightStart}:down`
  const btn = (dir: 'all' | 'up' | 'down', label: string, busyThis: boolean): JSX.Element =>
    h('button', {
      key: dir, type: 'button', className: 'gp-gap__btn', disabled: expand.busy !== null,
      onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation(); expand.run(gap, dir) },
    }, busyThis ? t('common.loading') : label)

  const controls: JSX.Element[] = []
  // Counts are always exact, so a gap control can never be a dead button: it
  // is only rendered when there is something to reveal, and a small region is
  // offered whole in one click. A leading gap has no "block above" to expand
  // toward, so it offers no "up".
  const total = gap.count
  if (total <= GAP_STEP) {
    controls.push(btn('all', t('diff.expandGap', { n: total }), busyAll))
  } else {
    if (!gap.atStart) controls.push(btn('up', t('diff.expandUp', { n: GAP_STEP }), busyUp))
    controls.push(btn('all', t('diff.expandGap', { n: total }), busyAll))
    controls.push(btn('down', t('diff.expandDown', { n: GAP_STEP }), busyDown))
  }
  return h('div', { key: `g${i}`, className: 'gp-diff-row--gap', style: { gridColumn: '1 / -1' }, 'data-r': i }, controls)
}

/** Diff +/- summary from unified text (exported for the toolbar). */
export function diffSummary(text: string): { add: number; del: number } {
  return summarize(text)
}
