/**
 * Which Git sample the panel's right-click menus may act on.
 *
 * A stale sample is deliberately kept: after the transport to the host breaks,
 * the controller republishes the last good read flagged `stale` and the panes
 * keep rendering it (controller.ts), so the rows on screen still name the same
 * checkout. Dropping the sample here would take every action of the change
 * family — diff, stage, discard — away from rows that never depended on
 * freshness. Entries that act on a file of a *newer* list (the review tab) read
 * `fresh` separately.
 */
import type { GitView } from './controller.js'
import type { GitSnapshot } from './types.js'

/** One aligned sample plus whether it is the current read. */
export interface MenuSample {
  readonly snapshot: GitSnapshot
  /** False while the controller keeps its last good sample after a break. */
  readonly fresh: boolean
}

/**
 * The sample a menu may resolve against, or null while the panel is not
 * showing a read of the repository it has selected.
 * @param view - the session controller's published view.
 * @param sampledRepo - checkout tag the published view was read from.
 * @param selectedRepo - checkout tag the panel currently shows.
 */
export function menuSampleOf(view: GitView, sampledRepo: string | null, selectedRepo: string): MenuSample | null {
  if (view.state !== 'ready' || sampledRepo !== selectedRepo) return null
  return { snapshot: view.snapshot, fresh: view.stale !== true }
}
