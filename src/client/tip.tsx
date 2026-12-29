/** Immediate, press-pinned two-step confirmation feedback, never a hover tip.
 * Two tip systems coexist on purpose; the split is semantic, not a duplicated
 * implementation. Ordinary hints use PlatformTip (`platform-tip.tsx`): hover
 * and information hints rendered by `ui/tooltip.tsx`, which withdraws on
 * pointer leave and gates hover on `(any-hover: hover)` plus the pointer
 * modality read in `ui/input-modality.ts`. This file is the press path: the
 * bubble is a two-step confirmation that stays pinned after the gesture that
 * raised it — the first discard press keeps this separate feedback up
 * (including on touch) until an outside press or Escape, which a hover hint
 * that disperses on leave cannot express. The owner withdraws it
 * when the confirmation expires, a menu opens, or its page/checkout changes.
 * Compact panels center the bubble; all positions are clamped to their bounds. */
import { createElement as h, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { JSX } from 'react'
import { fitTipLeft, fitTipWidth } from './tip-fit.js'
import type { TipBounds } from './tip-fit.js'

const DEFAULT_MAX_W = 260

interface TipState { content: string; left: number; top?: number; bottom?: number; center?: boolean; maxW: number; bounds: TipBounds }

export interface PressTip {
  /** The portaled tooltip element (or null); render it once in the tree. */
  readonly tipNode: JSX.Element | null
  /** Dismiss immediately (e.g. right after a click triggers an action). */
  readonly hideTip: () => void
  /** Show `content` against `el` at once (no hover delay); the bubble is pinned
   * until `hideTip` or a press outside it. */
  readonly showTipNow: (el: HTMLElement, content: string) => void
}

export function usePressTip(opts?: { placement?: 'above' | 'below'; maxWidth?: number }): PressTip {
  const placement = opts?.placement ?? 'above'
  const maxWidth = opts?.maxWidth ?? DEFAULT_MAX_W
  const [tip, setTip] = useState<TipState | null>(null)

  const hideTip = useCallback(() => { setTip(null) }, [])

  const showTipNow = useCallback((el: HTMLElement, content: string) => {
    const r = el.getBoundingClientRect()
    // Compact (phone) panels centre the bubble on the control; the wide layout
    // keeps the left anchor it has always had.
    const center = el.closest('.gp-panel[data-layout="compact"]') !== null
    const left = center ? r.left + r.width / 2 : r.left
    // A fixed box with only `left` shrinks to the room on its right (a phone
    // row icon used to yield a 36px-wide column). Pin the width to its natural
    // size first — `.gp-tip` also carries `width:max-content` — capped to the
    // panel that owns the control, not the viewport: a sidebar is narrower than
    // the window, and a bubble wider than its pane hangs over the one beside it.
    // Compact centring is the exception: the phone panel is the viewport, and
    // the bubble is deliberately centred on its control, so it keeps the
    // viewport bound the centring contract is written against.
    const panel = el.closest('.gp-panel')
    const panelRect = center ? undefined : panel?.getBoundingClientRect()
    const bounds: TipBounds = panelRect === undefined
      ? { left: 0, right: window.innerWidth }
      : { left: panelRect.left, right: panelRect.right }
    const maxW = fitTipWidth(maxWidth, bounds)
    // Anchor below the control (near the top of the panel) or above it
    // (the left-column footer); the measured pass keeps it on screen.
    if (placement === 'below') setTip({ content, left, center, maxW, bounds, top: r.bottom + 6 })
    else setTip({ content, left, center, maxW, bounds, bottom: Math.max(8, window.innerHeight - r.top + 6) })
  }, [placement, maxWidth])

  // A bubble on a control near an edge would hang outside its panel (or the
  // viewport when it has no panel); measure it once it is in the DOM and clamp
  // both axes to absolute values. The clamp is idempotent: the second pass
  // computes the same numbers and stops, whereas an additive correction keeps
  // pushing when the bubble cannot fit at all.
  const tipRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const el = tipRef.current
    if (el === null || tip === null) return
    const margin = 8
    const viewportH = window.innerHeight
    const r = el.getBoundingClientRect()
    const left = fitTipLeft(tip.left, r.width, tip.bounds, tip.center === true)
    // For both anchors the bubble's near edge must stay margin-clear of the
    // viewport edge: `top` counts from the top, `bottom` from the bottom, and
    // the tallest box either way is viewport - 2*margin.
    const maxAnchor = Math.max(margin, viewportH - margin - r.height)
    const top = tip.top === undefined ? undefined : Math.min(Math.max(tip.top, margin), maxAnchor)
    const bottom = tip.bottom === undefined ? undefined : Math.min(Math.max(tip.bottom, margin), maxAnchor)
    if (left === tip.left && top === tip.top && bottom === tip.bottom) return
    setTip((prev) => {
      if (prev === null) return prev
      const next: TipState = { ...prev, left }
      if (top !== undefined) next.top = top
      if (bottom !== undefined) next.bottom = bottom
      return next
    })
  }, [tip])

  // The pinned bubble dismisses on a press outside it (or Escape).
  // The press that acts on the control itself is handled after this listener
  // runs, so it still reaches the control.
  useEffect(() => {
    if (tip === null) return undefined
    const onDown = (e: PointerEvent): void => {
      const target = e.target
      if (target instanceof Element && target.closest('.gp-tip') !== null) return
      hideTip()
    }
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') hideTip() }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [tip, hideTip])

  const style: Record<string, number> = { left: tip?.left ?? 0, maxWidth: tip?.maxW ?? maxWidth }
  if (tip?.top !== undefined) style.top = tip.top
  if (tip?.bottom !== undefined) style.bottom = tip.bottom
  const tipNode = tip !== null && typeof document !== 'undefined'
    ? createPortal(h('div', {
      ref: tipRef,
      className: `gp-tip gp-tip--sb${tip.center === true ? ' gp-tip--center' : ''}`,
      style,
    }, tip.content), document.body)
    : null

  return { tipNode, hideTip, showTipNow }
}
