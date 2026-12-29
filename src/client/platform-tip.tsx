/**
 * Hover hint for one control, rendered by the plugin's own Tooltip. The aria
 * label stays the accessible name; this only adds the visual hint. The wrapper
 * keeps the owner-level suppression, input-modality guard and portal target.
 */
import { createElement as h, useContext, useEffect, useState } from 'react'
import type { JSX } from 'react'
import { Tooltip } from './ui/tooltip.js'
import { TipPortalContext, TipSuppressedContext } from './tip-context.js'
import { useTooltipInputAllowed } from './tip-input.js'

interface PlatformTipProps {
  readonly label: string | (() => string)
  readonly side?: 'top' | 'bottom'
  readonly maxWidth?: number
  readonly delayMs?: number
  /** A transient owner state (such as a pinned confirmation) owns the hint. */
  readonly disabled?: boolean
  /** Withdraw a hint when a reused action starts describing another view. */
  readonly resetKey?: string | number
  readonly children: JSX.Element
}

/** Text-only hint; the local Tooltip owns positioning, styling and input modality. */
export function PlatformTip({ label, side = 'bottom', maxWidth, delayMs = 0, disabled = false, resetKey, children }: PlatformTipProps): JSX.Element {
  const ownerSuppressed = useContext(TipSuppressedContext)
  const portal = useContext(TipPortalContext)
  const inputAllowed = useTooltipInputAllowed()
  const [settled, setSettled] = useState(() => ({ key: resetKey, portal }))
  // One disabled commit clears the pending/visible hint; only then re-enable it.
  // The action DOM never remounts, so switching a view cannot cut keyboard focus
  // or transitions.
  useEffect(() => {
    setSettled((previous) => Object.is(previous.key, resetKey) && previous.portal === portal ? previous : { key: resetKey, portal })
  }, [resetKey, portal])
  const suppressed = disabled || ownerSuppressed || !inputAllowed || !Object.is(settled.key, resetKey) || settled.portal !== portal
  return h(Tooltip, { label, side, maxWidth: maxWidth ?? 260, delayMs, disabled: suppressed, portal, children })
}

/** A non-disabled anchor keeps an unavailable action's explanation hoverable.
 * The wrapper, not the button, remains the same flex item in either host. */
export function ShortTip({ className, children, ...props }: PlatformTipProps & { readonly className?: string }): JSX.Element {
  return h(PlatformTip, { ...props, maxWidth: props.maxWidth ?? 260,
    children: h('span', { className: className === undefined ? 'gp-tip-wrap' : `gp-tip-wrap ${className}`, 'data-gp-tip-kind': 'short' }, children) })
}
