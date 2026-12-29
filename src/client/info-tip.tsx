/**
 * Information hint: the plugin's shared text bubble (`Tooltip`), so the hint
 * never intercepts the pointer — information is read-only, and the control it
 * explains (a path, a repository row) stays clickable while the hint is up.
 *
 * The content is plain text; multi-line details are separate strings joined by
 * `\n` (the bubble's `.gp-tooltip` rule in `css/controls.ts` renders
 * `white-space: pre-line`). The owner-level suppression (open menu, hidden
 * page, checkout switch) and the touch guard come from `PlatformTip`.
 */
import { createElement as h } from 'react'
import type { JSX } from 'react'
import { PlatformTip } from './platform-tip.js'

interface InfoTipProps {
  /** Plain text, one line per fact; a resolver is read when the bubble shows. */
  readonly content: string | (() => string)
  readonly children: JSX.Element
  /** Per-anchor suppression (e.g. the root menu owns the row). */
  readonly disabled?: boolean
  /** Layout of our own anchor shell, never the bubble it opens. */
  readonly className?: string
}

/** Preserve the existing control's click, focus and context-menu semantics. */
export function InfoTip({ content, children, disabled = false, className }: InfoTipProps): JSX.Element {
  const anchor = h('span', {
    className: `gp-info-tip-anchor${className === undefined ? '' : ` ${className}`}`,
  }, children)
  return h(PlatformTip, { label: content, disabled, children: anchor })
}
