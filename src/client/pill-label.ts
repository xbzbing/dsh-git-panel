/**
 * The two halves of the input-bar marker.
 *
 * A primary checkout is named by its directory: `<repo> (<branch>)`. A linked
 * worktree's directory is usually named after its branch
 * (`.agents/worktrees/<branch>`), so repeating both prints the same string
 * twice; the marker names the checkout kind instead: `<branch> (worktree)`.
 * The role comes from the host snapshot (`checkoutRole`); a host that predates
 * the field omits it, and the primary form is what those hosts shipped. The
 * repository list's rows apply the same naming rule (`repoRowName` in
 * `repo-list.ts`: a linked row is named by its branch), which is a display rule
 * over its own model — this function only names the one checkout a snapshot is
 * about, so neither derives from the other at runtime.
 */
import { baseName } from './path-name.js'
import type { MarkerContent } from './types.js'

/** The label halves, plus whether the checkout is a linked worktree. */
export interface PillLabel {
  /** Text before the parentheses: the repository directory, or the branch. */
  readonly head: string
  /** Text inside the parentheses: the branch, or the worktree kind. */
  readonly suffix: string
  readonly linked: boolean
  /** The checkout's own directory name (the basename of its root). */
  readonly dir: string
}

/**
 * Name the checkout for the composer marker.
 * @param root - realpath of the checkout the session works in.
 * @param branch - current branch; null when detached.
 * @param role - the host's checkout role; absent on older hosts.
 * @param detached - copy for a detached HEAD.
 * @param worktree - copy naming a linked worktree.
 * @returns the label halves.
 */
export function pillLabel(
  root: string,
  branch: string | null,
  role: 'main' | 'linked' | undefined,
  detached: string,
  worktree: string,
): PillLabel {
  // The host hands over realpaths, but a trailing separator still reaches this
  // function through tests and hand-written fixtures.
  const name = baseName(root.replace(/[/\\]+$/, '')) || root
  if (role !== 'linked') return { head: name, suffix: branch ?? detached, linked: false, dir: name }
  // A detached worktree has no branch to name it; its directory is the only
  // identity left (and `git worktree add` tends to name it after the branch
  // anyway), so the kind stays the suffix.
  return { head: branch ?? name, suffix: worktree, linked: true, dir: name }
}

/** The two visible halves after applying the content preference. */
export interface PillParts {
  /** Text before the parentheses (or the whole label when `suffix` is null). */
  readonly head: string
  /** Text inside the parentheses; null when the content mode has no suffix. */
  readonly suffix: string | null
}

/**
 * Apply `markerContent` to the full label.
 *
 * `full` keeps both halves. `branch` drops the repository name from a primary
 * checkout and makes the branch (or the detached label) the whole marker; a
 * linked worktree's `head` is its branch when one is checked out and its
 * directory name on a detached HEAD, while its `(worktree)` suffix names the
 * checkout kind rather than the repository, so both linked halves stay in
 * place. `repo` keeps only the checkout's directory name (`dir`), for both
 * checkout kinds and without the branch or the `(worktree)` suffix. The
 * caller's accessible name still comes from the full label, not from what was
 * shortened visibly.
 */
export function pillParts(label: PillLabel, content: MarkerContent): PillParts {
  if (content === 'full') return { head: label.head, suffix: label.suffix }
  if (content === 'repo') return { head: label.dir, suffix: null }
  if (label.linked) return { head: label.head, suffix: label.suffix }
  return { head: label.suffix, suffix: null }
}
