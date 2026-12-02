/**
 * Which repository a Git Flow start runs in, and where its worktree lands.
 *
 * A session can reach several repositories: the cwd's own, the nested ones a
 * scan finds, and the roots a `.code-workspace` file certifies. The flow dialogs
 * only know the selected row, so both answers have to be derived from the list:
 *
 *  - the **name** is the repository's, read off its primary checkout. The anchor
 *    row of a session sitting in a linked worktree *is* that worktree, so its own
 *    name is the checkout's directory (`multirepo-worktree`) and not the
 *    repository it belongs to (`dsh-git-panel`).
 *  - the **branch** is the picked row's own branch, so the form can say which
 *    checkout of that repository the start is raised from.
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
  /** The repository's display name: `folders[].name` first, else the primary
   * checkout's directory (never a linked checkout's). */
  readonly name: string
  /** The branch the anchor's own checkout has, or null for a detached HEAD or a
   * host that did not report one. */
  readonly branch: string | null
  /** Prefix for the worktree path: '' means the cwd itself, an absolute path
   * means the primary checkout the list named, and null means "cannot say". */
  readonly poolBase: string | null
}

/** Last segment of a POSIX or Windows path, without importing a path module
 * into the bundle for one call. */
function baseName(path: string): string {
  const parts = path.split(/[\\/]+/).filter((part) => part !== '')
  return parts[parts.length - 1] ?? ''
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
  // A linked anchor's own name is its checkout directory; the repository is the
  // primary. A main anchor is already named after its repository, and keeping
  // those rows' name avoids renaming a repository after a directory the list
  // reported differently.
  const primaryName = anchor.primaryRoot !== undefined && anchor.primaryRoot !== anchor.root
    ? baseName(anchor.primaryRoot)
    : ''
  const name = anchor.label ?? (primaryName !== '' ? primaryName : anchor.name)
  if (name === '') return null
  // The row the user picked is the checkout the start runs in, so its branch is
  // the one to print — a family row names that linked checkout, not the anchor.
  const branch = typeof row.branch === 'string' && row.branch !== '' ? row.branch : null
  // The pool lives under the primary checkout. When the anchor row *is* that
  // primary, its own selector is the shortest correct prefix (`''` for the cwd
  // itself). A different primary is described absolutely: its relative form is
  // not derivable here, and a wrong relative prefix is worse than a long one.
  if (anchor.primaryRoot !== undefined && anchor.primaryRoot !== anchor.root) {
    return { name, branch, poolBase: anchor.primaryRoot }
  }
  // No probe answered. A repository of its own is its own primary; a linked
  // worktree is not, and guessing its parent is how a hint sends people to the
  // wrong directory.
  if (anchor.role === 'linked') return { name, branch, poolBase: null }
  return { name, branch, poolBase: anchor.path }
}
