/**
 * Drag-resizable column: a persisted pixel width plus a divider element to
 * place between two flex columns. Dragging the divider adjusts the width
 * (clamped to [min, container − reserve]); the value survives remounts via
 * localStorage. Mouse/pointer only — the divider is a thin hit area with a
 * hairline center.
 */
import { createElement as h, useCallback, useEffect, useRef, useState } from 'react'
import type { JSX, RefObject } from 'react'
import { BLAME_COLUMN_KEY, BLAME_COLUMN_MIN_PX, clampBlameColumnWidth, parseBlameColumnWidth } from './blame-column.js'

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n))

function read(key: string, fallback: number): number {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
    const n = v === null ? NaN : Number(v)
    return Number.isFinite(n) ? n : fallback
  } catch {
    return fallback
  }
}

function write(key: string, n: number): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, String(Math.round(n)))
  } catch {
    /* storage unavailable — width just won't persist */
  }
}

function readRaw(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
  } catch {
    return null
  }
}

/** A null value clears the key. */
function writeRaw(key: string, value: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    /* storage unavailable — the width just won't persist */
  }
}

interface ResizableOptions {
  /** localStorage key the width persists under. */
  readonly storageKey: string
  /** Initial width in px when nothing is stored. */
  readonly initial: number
  /** Minimum width in px. */
  readonly min: number
  /** Space (px) reserved for the sibling columns when computing the max. */
  readonly reserve: number
  /** Which edge of the resized column the divider sits on: 'end' = right edge
   * (drag right grows it), 'start' = left edge (drag right shrinks it). */
  readonly edge: 'start' | 'end'
  /** Hover hint spelling out the double-click reset. */
  readonly resetTitle?: string
}

/** Returns the current column width and the divider element to render. */
export function useResizableColumn(opts: ResizableOptions): { width: number; divider: JSX.Element } {
  const { storageKey, initial, min, reserve, edge } = opts
  const [width, setWidth] = useState<number>(() => read(storageKey, initial))
  const ref = useRef<HTMLDivElement | null>(null)
  const drag = useRef<{ x: number; w: number; max: number } | null>(null)

  const onPointerDown = useCallback((e: { clientX: number; preventDefault: () => void }) => {
    const container = ref.current?.parentElement
    const cw = container?.clientWidth ?? Number.MAX_SAFE_INTEGER
    drag.current = { x: e.clientX, w: width, max: Math.max(min, cw - reserve) }
    e.preventDefault()
    if (typeof document !== 'undefined') {
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
    }
  }, [width, min, reserve])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const move = (ev: PointerEvent): void => {
      const s = drag.current
      if (s === null) return
      const dx = ev.clientX - s.x
      setWidth(clamp(s.w + (edge === 'end' ? dx : -dx), min, s.max))
    }
    const up = (): void => {
      if (drag.current === null) return
      drag.current = null
      if (typeof document !== 'undefined') {
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
      setWidth((w) => { write(storageKey, w); return w })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [edge, min, storageKey])

  // Double-click restores the default width — the divider is a 5px hairline, so
  // the gesture has to be discoverable: the title spells it out on hover.
  const onDoubleClick = useCallback(() => {
    setWidth(initial)
    write(storageKey, initial)
  }, [initial, storageKey])

  const divider = h('div', {
    key: `rz-${storageKey}`,
    ref,
    className: 'gp-resizer',
    role: 'separator',
    'aria-orientation': 'vertical',
    title: opts.resetTitle,
    onPointerDown,
    onDoubleClick,
  })
  return { width, divider }
}

/** The stacked layout's default top-band share (% of the panel height). */
const SPLIT_INITIAL = 55
/** Stored ratio bounds: neither band may collapse below a usable pane. */
const SPLIT_MIN = 30
const SPLIT_MAX = 75
const SPLIT_KEY = 'gp.stacked.split'

// One stored ratio shared by all three stacked surfaces — dragging any of
// them moves every mounted one, which is what keeps the bands visually
// aligned (a per-tab key would let them drift apart again).
let splitPct = -1
const splitListeners = new Set<(pct: number) => void>()

function splitValue(): number {
  if (splitPct !== -1) return splitPct
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(SPLIT_KEY) : null
    const n = v === null ? NaN : Number(v)
    splitPct = Number.isFinite(n) ? clamp(n, SPLIT_MIN, SPLIT_MAX) : SPLIT_INITIAL
  } catch {
    splitPct = SPLIT_INITIAL
  }
  return splitPct
}

function setSplitValue(next: number): void {
  splitPct = clamp(next, SPLIT_MIN, SPLIT_MAX)
  for (const listener of splitListeners) listener(splitPct)
}

/**
 * The stacked mode's shared top/bottom split: the current top-band percentage
 * plus a pointer-down handler for a horizontal divider placed between the two
 * bands. Each stacked surface renders its own divider node from the same
 * props (they are plain descriptors), and a drag in one updates every mounted
 * surface through the shared store. The ratio persists across remounts.
 */
export function useStackedSplit(splitResetTitle?: string): {
  pct: number
  dividerProps: {
    onPointerDown: (e: { clientY: number; preventDefault: () => void; currentTarget: EventTarget | null }) => void
    onDoubleClick: () => void
    title?: string
  }
} {
  const [pct, setPct] = useState<number>(() => splitValue())
  useEffect(() => {
    const listener = (next: number): void => setPct(next)
    splitListeners.add(listener)
    return () => { splitListeners.delete(listener) }
  }, [])

  const onPointerDown = useCallback((e: { clientY: number; preventDefault: () => void; currentTarget: EventTarget | null }) => {
    const container = (e.currentTarget as HTMLElement | null)?.parentElement
    const ch = container?.clientHeight ?? 0
    if (ch <= 0) return
    const startY = e.clientY
    const startPct = splitValue()
    e.preventDefault()
    if (typeof document !== 'undefined') {
      document.body.style.cursor = 'row-resize'
      document.body.style.userSelect = 'none'
    }
    const move = (ev: PointerEvent): void => {
      setSplitValue(startPct + ((ev.clientY - startY) / ch) * 100)
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      if (typeof document !== 'undefined') {
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(SPLIT_KEY, String(Math.round(splitValue())))
      } catch {
        /* storage unavailable — the ratio just won't persist */
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }, [])

  // Double-click restores the default band split, the same gesture (and the
  // same wording, supplied by the caller) as the column dividers.
  const onDoubleClick = useCallback(() => {
    setSplitValue(SPLIT_INITIAL)
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(SPLIT_KEY, String(SPLIT_INITIAL))
    } catch {
      /* storage unavailable — the ratio just won't persist */
    }
  }, [])

  return { pct, dividerProps: { onPointerDown, onDoubleClick, ...(splitResetTitle === undefined ? {} : { title: splitResetTitle }) } }
}

/**
 * Drag handle for the file browser's standing blame column. The column is a
 * grid column of every row, so its width travels as one custom property on
 * the frame around the code, and the handle sits where that property puts
 * the column's edge.
 *
 * While dragging, the property is written straight to the element: the code
 * view is memoized and may hold thousands of rows. The stored width is set
 * once, at release, and is what the frame renders from then on; null means
 * the column's own default — the date's width, which the style sheet gives.
 * A width dragged or stored below it shows as that default too. Double-click
 * restores the default.
 */
export function useBlameColumnWidth(frameRef: RefObject<HTMLElement | null>, resetTitle?: string): {
  /** The dragged width in px; null while the layout's default is in use. */
  width: number | null
  handleProps: {
    onPointerDown: (e: { clientX: number; preventDefault: () => void }) => void
    onDoubleClick: () => void
    title?: string
  }
} {
  const [width, setWidth] = useState<number | null>(() => parseBlameColumnWidth(readRaw(BLAME_COLUMN_KEY)))
  const [resets, setResets] = useState(0)
  const stop = useRef<(() => void) | null>(null)

  // Back to the default. A drag that was cut off may have left a width on the
  // element that no render has written since, so the property is removed here
  // rather than left to the next render.
  useEffect(() => {
    if (width === null) frameRef.current?.style.removeProperty('--gp-blame-w')
  }, [width, resets, frameRef])
  // The view went away under a drag in progress: nothing is left to resize.
  useEffect(() => () => { stop.current?.() }, [])

  const onPointerDown = useCallback((e: { clientX: number; preventDefault: () => void }) => {
    const frame = frameRef.current
    if (frame === null || stop.current !== null) return
    // Start from the column as it is on screen, default or dragged alike.
    const cell = frame.querySelector<HTMLElement>('.gp-files__row--blame .gp-files__blame')
    const start = cell === null ? BLAME_COLUMN_MIN_PX : Math.round(cell.getBoundingClientRect().width)
    const frameWidth = frame.getBoundingClientRect().width
    const x = e.clientX
    let next = start
    e.preventDefault()
    if (typeof document !== 'undefined') {
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
    }
    const move = (ev: PointerEvent): void => {
      next = clampBlameColumnWidth(start + ev.clientX - x, frameWidth)
      frame.style.setProperty('--gp-blame-w', `${next}px`)
    }
    const detach = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      if (typeof document !== 'undefined') {
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
      stop.current = null
    }
    // A cancelled drag keeps the width it reached: that is what is on screen.
    const finish = (): void => {
      detach()
      writeRaw(BLAME_COLUMN_KEY, String(next))
      setWidth(next)
    }
    stop.current = detach
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }, [frameRef])

  const onDoubleClick = useCallback(() => {
    setWidth(null)
    setResets((n) => n + 1)
    writeRaw(BLAME_COLUMN_KEY, null)
  }, [])

  return { width, handleProps: { onPointerDown, onDoubleClick, ...(resetTitle === undefined ? {} : { title: resetTitle }) } }
}
