import type { GitChange, GitChangeStatus, GitSnapshot } from './types.js'

// A staged add/rename remains one after a later edit. An untracked file at
// the same path as a staged deletion is a newly recreated working-tree file.
const priority: Record<GitChangeStatus, number> = {
  modified: 0, typechange: 1, renamed: 2, added: 3, deleted: 4, untracked: 5, conflicted: 6,
}

export interface FilesGitStatus {
  readonly files: ReadonlyMap<string, GitChangeStatus>
  readonly directories: ReadonlySet<string>
  /** True when a change names a directory, so the rows under it are unmarked
   * without being unchanged: a collapsed untracked tree, or a nested repository
   * the snapshot reports as one `?? dir/` entry. */
  readonly partial: boolean
}

/** The host-reported root and the matching HEAD known when the read started.
 * `undefined` HEAD means no matching sample, unlike a known unborn HEAD. */
export interface FilesListedRoot {
  readonly key: string
  readonly gen: number
  readonly root: string | null
  readonly head: string | null | undefined
}

/**
 * The sample whose statuses may decorate the listed rows, or null. Status
 * paths are repository-root relative, so a sample of another root — or of the
 * checkout the tree is being switched away from — would paint rows it says
 * nothing about. The root is compared too: a selector can keep its name while
 * resolving to another checkout (following the session's working directory).
 */
export function filesStatusSnapshot(
  listed: FilesListedRoot | null,
  root: { readonly key: string; readonly gen: number },
  snapshot: GitSnapshot | null,
  browseRoot: string | null,
): GitSnapshot | null {
  return listed !== null && listed.key === root.key && listed.gen === root.gen
    && browseRoot !== null && listed.root === browseRoot
    && snapshot !== null && snapshot.root === browseRoot && listed.head === snapshot.head ? snapshot : null
}

/** Whether a parked tree still describes the current work tree. A browse root
 * or commit that moved while the tree was parked makes its rows another
 * tree's, so they are read again instead of restored. */
export function parkedTreeMatches(
  parked: Pick<FilesListedRoot, 'root' | 'head'>,
  current: Pick<FilesListedRoot, 'root' | 'head'>,
): boolean {
  return current.root !== null && current.head !== undefined && parked.root === current.root && parked.head === current.head
}

/** Index only paths actually reported by Git. A collapsed untracked directory
 * proves a directory change, not that every file under it is untracked. */
export function indexFilesGitStatus(changes: readonly GitChange[], aliases?: GitSnapshot['worktreePathAliases']): FilesGitStatus {
  const files = new Map<string, GitChangeStatus>()
  const directories = new Set<string>()
  let partial = false
  const addParents = (path: string): void => {
    for (let slash = path.lastIndexOf('/'); slash > 0; slash = path.lastIndexOf('/', slash - 1)) {
      const parent = path.slice(0, slash)
      if (directories.has(parent)) break
      directories.add(parent)
    }
  }
  for (const { path, status, isDirectory, oldPath } of changes) {
    addParents(path)
    if (isDirectory) { directories.add(path); partial = true }
    else {
      const previous = files.get(path)
      if (previous === undefined || priority[status] > priority[previous]) files.set(path, status)
    }
    // A rename also removed an entry from its source directory. Copies (added
    // with an oldPath) did not, and neither creates a row for the old file.
    if (status === 'renamed' && oldPath !== undefined) addParents(oldPath)
  }
  if (aliases === undefined) return { files, directories, partial }

  // Exact keys take priority. When two Git spellings resolve to the same row
  // and neither is exact, don't guess which status to announce for that row.
  const alternateFiles = new Map<string, { readonly source: string; readonly status: GitChangeStatus } | null>()
  const alternateDirs = new Set<string>()
  for (const { gitPath, worktreePath } of aliases) {
    if (directories.has(gitPath)) alternateDirs.add(worktreePath)
    const status = files.get(gitPath)
    if (status === undefined || files.has(worktreePath)) continue
    const previous = alternateFiles.get(worktreePath)
    alternateFiles.set(worktreePath, previous === undefined || previous?.source === gitPath ? { source: gitPath, status } : null)
  }
  for (const [path, alias] of alternateFiles) if (alias !== null) files.set(path, alias.status)
  for (const path of alternateDirs) directories.add(path)
  return { files, directories, partial }
}
