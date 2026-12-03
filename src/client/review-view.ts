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
 * Whether the local-changes tab can show a file of this panel.
 * @param ctx - client context (read per call: the bundle may load after us).
 * @param sessionId - the panel's session.
 * @param checkoutRoot - the panel's current Git root, null while not aligned.
 */
export function reviewViewAvailable(ctx: ClientCtx, sessionId: string | undefined, checkoutRoot: string | null): boolean {
  if (!sessionId || !checkoutRoot || faceOf(ctx) === undefined) return false
  try {
    const directory = workingDirectorySource(ctx, sessionId)?.getSnapshot()
    return typeof directory === 'string' && atCheckoutRoot(directory, { root: checkoutRoot })
  } catch {
    return false
  }
}

/**
 * Open the local-changes tab of a session at one file.
 * @param ctx - client context.
 * @param sessionId - the session whose sidebar shows the tab.
 * @param path - repository-relative path to scroll to.
 * @param checkoutRoot - captured Git root, checked against the current projection.
 * @returns whether the tab was asked to open — false when the face is gone or
 *   refused (it throws for a session the sidebar does not show).
 */
export function openReviewView(ctx: ClientCtx, sessionId: string, path: string, checkoutRoot: string | null): boolean {
  if (!reviewViewAvailable(ctx, sessionId, checkoutRoot)) return false
  const face = faceOf(ctx)
  if (face === undefined) return false
  try {
    face.open({ sessionId, source: { kind: 'local' } }, path === '' ? undefined : { path })
    return true
  } catch {
    return false
  }
}
