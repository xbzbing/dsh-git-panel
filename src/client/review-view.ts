/**
 * The platform's local-changes review tab, as this plugin reaches it.
 *
 * The optional "Change requests & worktrees" bundle
 * (`@deepseek-ai/dsh-experimental-forge-bundle`, dsh 0.2.3+) draws a "Local
 * changes" tab in the right sidebar where a reader comments on diff lines and
 * adds each comment to the composer. Its client half provides a `forgeChanges`
 * face; this module declares the one method it calls structurally (the package
 * is optional, so nothing is imported from it) and probes for it at use time,
 * the way `quote.ts` treats the composer.
 *
 * Local reads target the checkout of the session's live workingDirectory.
 * Only an exact root match proves that this panel addresses that checkout;
 * a containing directory can hide a nested repository or a new worktree.
 * The official tab keeps its own scope/head, which open() cannot override.
 *
 * The seam is the platform's own projection face:
 * `sessions.binding(id)` (the service the session controller provides) returns
 * a binding only for a retained generation, and its
 * `session.projections.faceOf(key)` is the identity-stable observable that
 * `useProjection` binds. `useProjection` is a React hook handed to slot
 * components, so it cannot be called from the context-menu service's resolve /
 * run callbacks, where this plugin builds and executes its entries; the face
 * gives those paths the same subscribe / getSnapshot pair (and is what the menu
 * lists in `observe`). dsh 0.2.3-alpha.3 ships exactly this chain in its client
 * half (`sessions/service.ts` provides the service, `sessions/session.ts` holds
 * `projections`, `sessions/projection-store.ts` owns `faceOf`); the unit and
 * e2e stubs pin the same shape.
 */
import type { ClientCtx } from './rpc.js'
import type { MenuSnapshot } from './menu-types.js'
import { atCheckoutRoot } from './follow-checkout.js'

/** Service key the forge client half provides. */
const SERVICE = 'forgeChanges'

/** What the local-changes tab shows: the session checkout's changes. */
interface ForgeChangesTarget {
  readonly sessionId: string
  readonly source: { readonly kind: 'local' }
}

/** The face this plugin calls: open (or reveal) the tab, scrolled to a file. */
interface ForgeChangesFace {
  open(target: ForgeChangesTarget, params?: { readonly path?: string }): void
}

/** The panel's aligned Git sample, as the review entries see it. */
export interface ReviewSample {
  /** Root of the Git snapshot the panel shows. */
  readonly root: string
  /**
   * False while the controller keeps its last good read after a transport
   * break: the root still names the same checkout, but the row list may
   * already be behind what the platform tab would read for itself.
   */
  readonly fresh: boolean
}

function faceOf(ctx: ClientCtx): ForgeChangesFace | undefined {
  let value: unknown
  try {
    value = ctx.get(SERVICE)
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  return typeof (value as { open?: unknown }).open === 'function' ? value as ForgeChangesFace : undefined
}

/** Borrow only a retained session's live projection; never fall back to header.cwd. */
export function workingDirectorySource(ctx: ClientCtx, sessionId: string | undefined): MenuSnapshot<unknown> | undefined {
  if (!sessionId) return undefined
  try {
    const sessions = ctx.get('sessions') as {
      binding?(id: string): { readonly session: { readonly projections: { faceOf(key: string): MenuSnapshot<unknown> } } } | undefined
    } | undefined
    const face = sessions?.binding?.(sessionId)?.session?.projections?.faceOf('workingDirectory')
    return face !== undefined && typeof face.getSnapshot === 'function' && typeof face.subscribe === 'function' ? face : undefined
  } catch {
    return undefined
  }
}

/**
 * Whether the local-changes tab can show a file of this panel. A stale sample
 * is not enough for an entry that opens a file of a newer list.
 * @param ctx - client context (read per call: the bundle may load after us).
 * @param sessionId - the panel's session.
 * @param sample - the panel's aligned Git sample, null while not ready.
 * @param directory - the session's live workingDirectory face, resolved once by
 *   the panel and shared with the menu's `observe` list.
 */
export function reviewViewAvailable(
  ctx: ClientCtx, sessionId: string | undefined, sample: ReviewSample | null,
  directory: MenuSnapshot<unknown> | undefined,
): boolean {
  if (!sessionId || sample === null || !sample.fresh || faceOf(ctx) === undefined) return false
  if (directory === undefined) return false
  try {
    const live = directory.getSnapshot()
    return typeof live === 'string' && atCheckoutRoot(live, { root: sample.root })
  } catch {
    return false
  }
}

/**
 * Open the local-changes tab of a session at one file.
 * @param ctx - client context.
 * @param sessionId - the session whose sidebar shows the tab.
 * @param path - repository-relative path to scroll to.
 * @param sample - the panel's aligned sample, re-read at click time.
 * @param directory - the live workingDirectory face, re-read at click time.
 * @returns whether the tab was asked to open — false when the face is gone or
 *   refused (it throws for a session the sidebar does not show).
 */
export function openReviewView(
  ctx: ClientCtx, sessionId: string, path: string, sample: ReviewSample | null,
  directory: MenuSnapshot<unknown> | undefined,
): boolean {
  if (!reviewViewAvailable(ctx, sessionId, sample, directory)) return false
  const face = faceOf(ctx)
  if (face === undefined) return false
  try {
    face.open({ sessionId, source: { kind: 'local' } }, path === '' ? undefined : { path })
    return true
  } catch {
    return false
  }
}
