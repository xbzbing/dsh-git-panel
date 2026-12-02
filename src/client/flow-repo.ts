/**
 * Which repository a Git Flow start runs in, and where its worktree lands.
 *
 * A session can reach several repositories: the cwd's own, the nested ones a
 * scan finds, and the roots a `.code-workspace` file certifies. The flow dialogs
 * only know the selected row, so both answers have to be derived from the list:
 *
 *  - the **name** is the anchor's — the repository, not the checkout. A linked
 *    worktree's row is named after its branch, which says nothing about which
 *    repository the pool belongs to.
 *  - the **path prefix** is what a reader must put in front of
 *    `.agents/worktrees/<branch>` to get a selector that resolves. When the
 *    anchor's row *is* its repository's primary checkout that selector addresses
 *    the pool directly; when the selected row is a linked worktree the pool sits
 *    under a primary the list describes by absolute path instead (the client has
 *    no other way to express it), and when neither is known the prefix is absent
 *    so the dialog keeps the repository-relative wording rather than a path that
 *    points at the wrong directory.
 */
import type { GitRepoEntry } from './types.js'

export interface FlowRepoContext {
  /** The repository's display name (`folders[].name` first, else the directory). */
  readonly name: string
  /** Prefix for the worktree path: '' means the cwd itself, an absolute path
   * means the primary checkout the list named, and null means "cannot say". */
  readonly poolBase: string | null
}

/** The row of the repository `row` belongs to: itself when it is a repository,
 * else the anchor it names. */
function anchorOf(repos: readonly GitRepoEntry[], row: GitRepoEntry): GitRepoEntry | undefined {
  if (row.anchorPath === undefined) return row
  return repos.find((entry) => entry.path === row.anchorPath)
}

/**
 * The flow start's repository context for one selected row, or null when the
 * list does not carry it (a list still in flight, or an older host whose rows
 * have neither `anchorPath` nor `primaryRoot` — those keep the plain wording).
 */
export function flowRepoContext(
  repos: readonly GitRepoEntry[],
  selector: string,
): FlowRepoContext | null {
  const row = repos.find((entry) => entry.path === selector)
  if (row === undefined) return null
  const anchor = anchorOf(repos, row) ?? row
  const name = anchor.label ?? anchor.name
  if (name === '') return null
  // The pool lives under the primary checkout. When the anchor row *is* that
  // primary, its own selector is the shortest correct prefix (`''` for the cwd
  // itself). A different primary is described absolutely: its relative form is
  // not derivable here, and a wrong relative prefix is worse than a long one.
  if (anchor.primaryRoot !== undefined && anchor.primaryRoot !== anchor.root) {
    return { name, poolBase: anchor.primaryRoot }
  }
  // No probe answered. A repository of its own is its own primary; a linked
  // worktree is not, and guessing its parent is how a hint sends people to the
  // wrong directory.
  if (anchor.role === 'linked') return { name, poolBase: null }
  return { name, poolBase: anchor.path }
}
