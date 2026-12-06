/**
 * Hover hint for one control, in the shell's own tooltip language: the platform
 * `Tooltip` bubble (dark pill, no built-in delay, portalled out of a clipped
 * surface) when this dsh release exports it, otherwise the control's native
 * `title`. The `aria-label` stays the accessible name either way; this only
 * changes the visual hint.
 *
 * Two invisible constraints keep the fallback reachable:
 * - The client bundle is CJS and reads the primitive through the host module
 *   table at render time, so a shell without the export leaves the property
 *   `undefined` instead of failing to import. A namespace import is the ESM
 *   equivalent, needed if the client half ever stops being CJS.
 * - `memo` / `forwardRef` components are objects, not functions, so presence is
 *   the test — a `typeof` check would silently drop those shells to the slow
 *   native tooltip.
 */
import { cloneElement, createElement as h, useContext, useEffect, useState } from 'react'
import type { JSX } from 'react'
import { Tooltip as PlatformTooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { TipPortalContext, TipSuppressedContext } from './tip-context.js'
import { useTooltipInputAllowed } from './tip-input.js'

interface PlatformTipProps {
  readonly label: string | (() => string)
  readonly side?: 'top' | 'bottom' | 'left' | 'right'
  readonly maxWidth?: number
  readonly delayMs?: number
  /** A transient owner state (such as a pinned confirmation) owns the hint. */
  readonly disabled?: boolean
  /** Withdraw a hint when a reused action starts describing another view. */
  readonly resetKey?: string | number
  readonly children: JSX.Element
}

/** Text-only hint; the platform owns positioning, styling and input modality. */
export function PlatformTip({ label, side = 'bottom', maxWidth, delayMs = 0, disabled = false, resetKey, children }: PlatformTipProps): JSX.Element {
  const ownerSuppressed = useContext(TipSuppressedContext)
  const portal = useContext(TipPortalContext)
  const inputAllowed = useTooltipInputAllowed()
  const [settled, setSettled] = useState(() => ({ key: resetKey, portal }))
  // One disabled commit clears the public primitive's pending/visible hint;
  // only then re-enable it. The primitive and action DOM never remount, so
  // switching a file or preview mode cannot cut keyboard focus or transitions.
  useEffect(() => {
    setSettled((previous) => Object.is(previous.key, resetKey) && previous.portal === portal ? previous : { key: resetKey, portal })
  }, [resetKey, portal])
  const suppressed = disabled || ownerSuppressed || !inputAllowed || !Object.is(settled.key, resetKey) || settled.portal !== portal
  if (PlatformTooltip !== undefined) {
    return h(PlatformTooltip, { label, side, maxWidth, delayMs, disabled: suppressed, portal, children })
  }
  return cloneElement(children, { title: suppressed ? undefined : typeof label === 'function' ? label() : label })
}

/** A non-disabled anchor keeps an unavailable action's explanation hoverable.
 * The wrapper, not the button, remains the same flex item in either host. */
export function ShortTip({ className, children, ...props }: PlatformTipProps & { readonly className?: string }): JSX.Element {
  return h(PlatformTip, { ...props, maxWidth: props.maxWidth ?? 260,
    children: h('span', { className: className === undefined ? 'gp-tip-wrap' : `gp-tip-wrap ${className}`, 'data-gp-tip-kind': 'short' }, children) })
}
