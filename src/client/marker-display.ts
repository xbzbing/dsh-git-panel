/**
 * The input marker's position and content (issue #222): `markerPosition`
 * chooses the composer toolbar or a quiet row above the composer card, and
 * `markerContent` chooses the directory + branch, only the branch, or only the
 * directory.
 *
 * Both are client presentation preferences like `placement` and `hideComposer`:
 * the host declares and validates them in its Config schema, and the client
 * reads the settings mirror so they apply before any session exists and stay
 * live when another window edits the profile. A host that predates the fields
 * simply has no value, and the defaults keep the original toolbar marker.
 *
 * The module owns two things the rest of the client must not duplicate:
 * decoding away unknown values (a hand-edited profile or a newer host) and the
 * module-level store the two slot surfaces share, so the inactive surface
 * renders nothing at all and a preference change moves the one marker instead
 * of mounting a second `GitPill`.
 *
 * The host's `readMarkerPosition` / `readMarkerContent` in `host/core.ts` are
 * the profile-side readers (they unwrap schemastery volatile refs); these
 * decode the settings mirror's resolved values, the same split `marker-style.ts`
 * has with `host/core.ts`.
 */
import { readConfigValue, watchDerivedConfig } from './settings-mirror.js'
import type { ClientCtx } from './rpc.js'
import { isMarkerContent, isMarkerPosition, type MarkerContent, type MarkerPosition } from './types.js'

/** The two client presentation preferences together. */
export interface MarkerDisplay {
  readonly position: MarkerPosition
  readonly content: MarkerContent
}

/** The original toolbar marker: repository + branch inside the composer row. */
export const DEFAULT_MARKER_DISPLAY: MarkerDisplay = { position: 'inline', content: 'full' }

/** Decode the position, falling back to the toolbar for an unknown value. */
export function readMarkerPosition(value: unknown): MarkerPosition {
  return isMarkerPosition(value) ? value : DEFAULT_MARKER_DISPLAY.position
}

/** Decode the content, falling back to repository + branch for an unknown
 * value. */
export function readMarkerContent(value: unknown): MarkerContent {
  return isMarkerContent(value) ? value : DEFAULT_MARKER_DISPLAY.content
}

/** Decode both fields from the resolved plugin config. */
export function markerDisplayFromConfig(value: Record<string, unknown> | undefined): MarkerDisplay {
  return {
    position: readMarkerPosition(value?.markerPosition),
    content: readMarkerContent(value?.markerContent),
  }
}

/** The preferences as the settings mirror currently holds them. */
export function readMarkerDisplayFromConfig(ctx: ClientCtx): MarkerDisplay {
  return markerDisplayFromConfig(readConfigValue(ctx))
}

/**
 * Follow both preferences. The caller seeds the shared store with
 * `readMarkerDisplayFromConfig` first; every later change is reported once.
 * Unknown or missing fields decode to the defaults instead of failing.
 */
export function watchMarkerDisplay(ctx: ClientCtx, onChange: (next: MarkerDisplay) => void): () => void {
  return watchDerivedConfig(ctx, markerDisplayFromConfig, sameMarkerDisplay, onChange)
}

// ── shared store ───────────────────────────────────────────────────────────
// A plain module store rather than React state because two independently
// mounted `MarkerSlot` surfaces (one per platform slot) read the same value.
// `apply` seeds it and follows the mirror; only `MarkerSlot` subscribes through
// useSyncExternalStore and passes the decoded position/content to `GitPill` as
// props. The detail-page form reads its own form snapshot from the same
// settings mirror, which stays the single source of the preference.

let currentDisplay: MarkerDisplay = DEFAULT_MARKER_DISPLAY
const displayListeners = new Set<() => void>()

/** The store's current value; a stable reference, so React sees no change
 * until the pair actually differs. */
export function getMarkerDisplay(): MarkerDisplay {
  return currentDisplay
}

/** Whether two decoded pairs are the same preference. */
export function sameMarkerDisplay(a: MarkerDisplay, b: MarkerDisplay): boolean {
  return a.position === b.position && a.content === b.content
}

/** Publish a decoded pair. Identical values notify nobody. */
export function setMarkerDisplay(next: MarkerDisplay): void {
  if (sameMarkerDisplay(currentDisplay, next)) return
  currentDisplay = next
  for (const listener of [...displayListeners]) listener()
}

/** Return the store to its defaults; the plugin calls this on teardown so a
 * later apply starts from the original toolbar marker. */
export function resetMarkerDisplay(): void {
  setMarkerDisplay(DEFAULT_MARKER_DISPLAY)
}

/** Subscribe to preference changes; returns the unsubscriber. */
export function subscribeMarkerDisplay(listener: () => void): () => void {
  displayListeners.add(listener)
  return () => { displayListeners.delete(listener) }
}
