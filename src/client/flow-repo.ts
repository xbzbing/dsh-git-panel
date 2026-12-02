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
 *    repository it belongs to (`dsh-git-panel`) — when the list does not say
 *    where the primary is, the answer is "cannot say" (`null`) rather than that
 *    directory.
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
 * list does not carry it or cannot prove the primary (no `primaryRoot` and no
 * positively identified main workspace checkout). Those keep the plain wording.
 */
export function flowRepoContext(
  repos: readonly GitRepoEntry[],
  selector: string,
): FlowRepoContext | null {
  const row = repos.find((entry) => entry.path === selector)
  if (row === undefined) return null
  const anchor = anchorOf(repos, row) ?? row
  // A linked anchor is named after its checkout directory, not its repository.
  // The cwd can also be linked: an absent role (disabled detection, a failed
  // probe, or an older host) proves nothing. Only a primary path or a positively
  // identified main workspace checkout lets us name the repository.
  const provable = anchor.primaryRoot !== undefined || (anchor.kind === 'workspace' && anchor.role === 'main')
  if (!provable) return null
  const primaryName = anchor.primaryRoot !== undefined && anchor.primaryRoot !== anchor.root
    ? baseName(anchor.primaryRoot)
    : ''
  const name = anchor.label ?? (primaryName !== '' ? primaryName : anchor.name)
  if (name === '') return null
  // The pool lives under the primary checkout. When the anchor row *is* that
  // primary, its own selector is the shortest correct prefix (`''` for the cwd
  // itself). A different primary is described absolutely: its relative form is
  // not derivable here, and a wrong relative prefix is worse than a long one.
  if (anchor.primaryRoot !== undefined) {
    return { name, poolBase: anchor.primaryRoot === anchor.root ? anchor.path : anchor.primaryRoot }
  }
  // Without a primary path, only an explicitly main workspace row proves that
  // its selector addresses the pool; an unknown role must not promise a pool
  // under a linked checkout while the host writes under the real primary.
  return { name, poolBase: anchor.path }
}
