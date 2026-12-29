import { cloneElement, Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, version } from 'react'
import { createElement as h } from 'react'
import type { FocusEventHandler, JSX, MouseEventHandler, MutableRefObject, PointerEventHandler, ReactElement, Ref } from 'react'
import { createPortal } from 'react-dom'
import { placeTooltip, type TooltipSide } from './tooltip-placement.js'
import { pointerModality } from './input-modality.js'

export type { TooltipSide }

interface AnchorProps {
  'data-tip'?: string | undefined
  'data-tip-portal'?: string | undefined
  ref?: Ref<HTMLElement> | undefined
  onPointerEnter?: PointerEventHandler | undefined
  onPointerLeave?: PointerEventHandler | undefined
  onClick?: MouseEventHandler | undefined
  onFocus?: FocusEventHandler | undefined
  onBlur?: FocusEventHandler | undefined
}

const REF_IN_PROPS = Number.parseInt(version, 10) >= 19

function anchorRef(anchor: ReactElement<AnchorProps>): Ref<HTMLElement> | undefined {
  if (!REF_IN_PROPS) return (anchor as ReactElement<AnchorProps> & { ref?: Ref<HTMLElement> }).ref
  return anchor.props.ref
}

export function Tooltip({
  label, side = 'bottom', delayMs = 0, focusDelayMs = 0,
  disabled = false, portal = false, maxWidth, children,
}: {
  label: string | (() => string)
  side?: TooltipSide
  delayMs?: number
  focusDelayMs?: number
  disabled?: boolean
  portal?: boolean
  maxWidth?: number
  children: ReactElement<AnchorProps>
}): JSX.Element {
  const [pos, setPos] = useState<DOMRect | null>(null)
  const [resolvedLabel, setResolvedLabel] = useState<string | null>(null)
  const anchor = useRef<HTMLElement | null>(null)
  const bubble = useRef<HTMLSpanElement>(null)
  const childRef = anchorRef(children)
  const mergedRef = useCallback((el: HTMLElement | null) => {
    anchor.current = el
    if (typeof childRef === 'function') childRef(el)
    else if (childRef != null) (childRef as MutableRefObject<HTMLElement | null>).current = el
  }, [childRef])
  const showTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const triggers = useRef({ hover: false, focus: false })
  const visible = pos !== null && !disabled
  const resolved = typeof label === 'string' ? label : visible ? label() : resolvedLabel

  const cancelShow = useCallback(() => {
    if (showTimer.current === null) return
    clearTimeout(showTimer.current)
    showTimer.current = null
  }, [])

  useEffect(() => {
    if (!disabled) return
    cancelShow()
    triggers.current = { hover: false, focus: false }
    setPos(null)
  }, [disabled, cancelShow])
  useEffect(() => cancelShow, [cancelShow])

  const show = (): void => {
    if (disabled) return
    const el = anchor.current
    if (el === null) return
    setResolvedLabel(typeof label === 'function' ? label() : label)
    setPos(el.getBoundingClientRect())
  }
  const showAfterDelay = (delay: number): void => {
    cancelShow()
    if (delay <= 0) {
      show()
      return
    }
    showTimer.current = setTimeout(() => {
      showTimer.current = null
      show()
    }, delay)
  }
  const withdraw = useCallback((): void => { setPos(null) }, [])
  const hide = (): void => {
    cancelShow()
    if (!triggers.current.hover && !triggers.current.focus) withdraw()
  }

  useLayoutEffect(() => {
    if (!visible) return undefined
    const el = bubble.current
    if (el === null) return undefined
    let frame = 0
    const fit = (): void => {
      const anchorRect = anchor.current?.getBoundingClientRect() ?? pos
      const rect = el.getBoundingClientRect()
      const placement = placeTooltip({
        anchor: anchorRect,
        width: rect.width,
        height: rect.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        side,
      })
      const offsetX = placement.width / 2
      const offsetY = placement.side === 'top' ? placement.height : 0
      el.style.left = `${placement.left + offsetX}px`
      el.style.top = `${placement.top + offsetY}px`
      el.dataset.side = placement.side
      el.style.visibility = 'visible'
    }
    // The anchor's own scroll container can move under a visible bubble, which
    // leaves it hanging off the old coordinates. Re-read the rect on the capture
    // phase (so nested scrollers count) and coalesce a scroll burst to one
    // measurement per frame instead of forcing a layout per event.
    const schedule = (): void => {
      if (frame !== 0) return
      frame = requestAnimationFrame(() => {
        frame = 0
        fit()
      })
    }
    fit()
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    return () => {
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      if (frame !== 0) {
        cancelAnimationFrame(frame)
        frame = 0
      }
    }
  }, [pos, resolved, side, visible])

  const content = visible && !disabled ? h('span', {
    ref: bubble,
    className: 'gp-tooltip',
    'data-side': side,
    'data-portal': portal ? 'true' : undefined,
    style: {
      left: pos.left,
      top: pos.top,
      visibility: 'hidden',
      ...(maxWidth === undefined ? {} : { maxWidth: `min(${maxWidth}px, calc(100vw - 24px))` }),
    },
    role: 'tooltip',
  }, resolved === null || resolved === '' ? null : h('span', { className: 'gp-tooltip__label' }, resolved)) : null

  const anchorNode = cloneElement(children, {
    ref: mergedRef,
    'data-tip': resolved ?? undefined,
    'data-tip-portal': portal ? 'true' : 'false',
    onPointerEnter: (event) => {
      children.props.onPointerEnter?.(event)
      if (event.pointerType === 'touch') return
      if (event.pointerType === 'mouse' && !window.matchMedia('(any-hover: hover)').matches) return
      triggers.current.hover = true
      showAfterDelay(delayMs)
    },
    onPointerLeave: (event) => {
      children.props.onPointerLeave?.(event)
      triggers.current.hover = false
      cancelShow()
      withdraw()
    },
    onClick: (event) => {
      children.props.onClick?.(event)
      triggers.current.focus = false
      cancelShow()
      withdraw()
    },
    onFocus: (event) => {
      children.props.onFocus?.(event)
      if (pointerModality()) return
      triggers.current.focus = true
      showAfterDelay(focusDelayMs)
    },
    onBlur: (event) => {
      children.props.onBlur?.(event)
      triggers.current.focus = false
      hide()
    },
  })

  return h(Fragment, null, anchorNode, portal && content !== null ? createPortal(content, document.body) : content)
}
