/**
 * One of the two homes for the input marker: the composer toolbar
 * (`conversation.input.left`) or the quiet row above the composer card
 * (`conversation.input.dock`). The platform mounts both registrations; this
 * gate subscribes to the shared preference store and renders `GitPill` on only
 * the active surface, so switching positions never mounts a second snapshot or
 * follow subscription (and never duplicates the pill's menu or tab-dot owner).
 */
import { createElement as h, useSyncExternalStore } from 'react'
import type { JSX } from 'react'
import { GitPill } from './GitPill.js'
import { getMarkerDisplay, subscribeMarkerDisplay } from './marker-display.js'
import type { ClientCtx } from './rpc.js'
import type { GitKey } from './locales.js'
import type { UseContextMenu } from './menu-types.js'
import type { UseProjection } from './follow-checkout.js'
import type { MarkerPosition } from './types.js'

/** Which slot registration this instance belongs to. */
export type MarkerSurface = MarkerPosition

interface MarkerSlotProps {
  readonly surface: MarkerSurface
  readonly ctx: ClientCtx
  readonly t: (key: GitKey, params?: Record<string, string | number>) => string
  readonly sessionId?: string
  readonly useContextMenu?: UseContextMenu
  readonly useProjection?: UseProjection
}

export function MarkerSlot({ surface, ctx, t, sessionId, useContextMenu, useProjection }: MarkerSlotProps): JSX.Element | null {
  const display = useSyncExternalStore(subscribeMarkerDisplay, getMarkerDisplay, getMarkerDisplay)
  if (display.position !== surface) return null
  return h(GitPill, {
    ctx, sessionId, t, useContextMenu, useProjection,
    position: surface,
    content: display.content,
  })
}
