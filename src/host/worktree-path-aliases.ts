import { join, sep } from 'node:path'
import type { GitChange, GitSnapshot } from './types.js'
import { isGitInternalPath, isSafePath } from './validate.js'

// A large or remote worktree must not turn one status sample into a directory
// walk. Count both kinds of metadata probes (including failed lookups).
const PROBE_LIMIT = 96
const CONCURRENCY = 8
type Aliases = NonNullable<GitSnapshot['worktreePathAliases']>
type PathDeps = {
  readonly fs: {
    realpath(path: string): Promise<string>
    lstat(path: string): Promise<{ isDirectory(): boolean; isSymbolicLink(): boolean }>
  }
  readonly signal?: AbortSignal
}
type Candidate = { readonly path: string; readonly directory: boolean }

function safeSegments(path: string): string[] | null {
  if (!isSafePath(path) || isGitInternalPath(path) || /[\0\\]/.test(path)) return null
  const parts = path.split('/')
  // Win32 device names, streams and silently stripped suffixes are not
  // alternate spellings of directory entries. POSIX may use them literally.
  return parts.some((p) => p === '' || p === '.' || p === '..'
    || (sep === '\\' && (/[:<>"|?*]|[. ]$/.test(p) || /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:[. ]|$)/i.test(p))))
    ? null : parts
}

function spellingKey(segment: string): string {
  // Only a filter on the result of a native lookup, never identity evidence.
  return segment.normalize('NFC').toLowerCase().normalize('NFC')
}

function parentOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')))
}

async function proveSpelling(
  fs: PathDeps['fs'], root: string, gitPath: string, resolved: string, needsDirectory: boolean, spend: () => boolean,
): Promise<Aliases> {
  const browsePrefix = root.endsWith(sep) ? root : root + sep
  const requested = join(root, gitPath)
  if (resolved === requested || !resolved.startsWith(browsePrefix)) return []
  const worktreePath = resolved.slice(browsePrefix.length).split(sep).join('/')
  const actual = safeSegments(worktreePath)
  const wanted = safeSegments(gitPath)
  if (actual === null || wanted === null || actual.length !== wanted.length
    || !wanted.every((p, i) => spellingKey(p) === spellingKey(actual[i]))) return []

  // A folding-equivalent symlink is still a different directory entry.
  const aliases: Array<Aliases[number]> = []
  let gitPrefix = ''
  let fsPrefix = ''
  try {
    for (let i = 0; i < wanted.length; i++) {
      if (!spend()) return []
      gitPrefix += (i === 0 ? '' : '/') + wanted[i]
      fsPrefix += (i === 0 ? '' : '/') + actual[i]
      const info = await fs.lstat(join(root, gitPrefix))
      if (info.isSymbolicLink()) return []
      if ((i < wanted.length - 1 || needsDirectory) && !info.isDirectory()) return []
      if (gitPrefix !== fsPrefix) aliases.push({ gitPath: gitPrefix, worktreePath: fsPrefix })
    }
    if (!spend() || await fs.realpath(requested) !== resolved) return []
  } catch { return [] }
  return aliases
}

/** Prove that Git's spelling names the exact already-authorized native path. */
export async function isWorktreePathAlias(deps: PathDeps, root: string, gitPath: string, worktreePath: string): Promise<boolean> {
  if (deps.signal?.aborted || safeSegments(gitPath) === null || safeSegments(worktreePath) === null) return false
  const nativePath = join(root, worktreePath)
  let remaining = PROBE_LIMIT
  const spend = () => !deps.signal?.aborted && remaining-- > 0
  try {
    if (!spend() || await deps.fs.realpath(join(root, gitPath)) !== nativePath) return false
    const aliases = await proveSpelling(deps.fs, root, gitPath, nativePath, false, spend)
    return !deps.signal?.aborted && aliases.some((alias) => alias.gitPath === gitPath && alias.worktreePath === worktreePath)
  } catch { return false }
}

/** Read-only hints for Files. Git's spelling remains the source for Git actions. */
export async function resolveWorktreePathAliases(deps: PathDeps, root: string, changes: readonly GitChange[]): Promise<Aliases> {
  if (changes.length === 0 || deps.signal?.aborted) return []
  const usual = new Map<string, Candidate>()
  const likely = new Map<string, Candidate>()
  const add = (path: string, directory: boolean, priority: boolean): void => {
    if (path === '') return
    const preferred = likely.get(path)
    const previous = preferred ?? usual.get(path)
    const next = { path, directory: directory && previous?.directory !== false }
    if (preferred !== undefined || priority || /[^\x00-\x7f]/.test(path)) {
      usual.delete(path)
      likely.set(path, next)
    } else usual.set(path, next)
  }
  for (const change of changes) {
    // Deleted/rename-source leaves may be absent or have been replaced. Their
    // ancestors still contribute directory dots, but not a leaf alias.
    if (safeSegments(change.path) !== null) {
      const parentOnly = change.status === 'deleted' && !change.isDirectory
      add(parentOnly ? parentOf(change.path) : change.path, parentOnly || change.isDirectory,
        change.status === 'renamed' || change.isDirectory)
    }
    if (change.status === 'renamed' && change.oldPath !== undefined && safeSegments(change.oldPath) !== null) {
      add(parentOf(change.oldPath), true, true)
    }
  }
  if (likely.size === 0 && usual.size === 0) return []
  let remaining = PROBE_LIMIT
  const spend = (): boolean => {
    if (deps.signal?.aborted || remaining === 0) return false
    remaining -= 1
    return true
  }

  const probe = async (candidate: Candidate): Promise<Aliases> => {
    for (let gitPath = candidate.path; gitPath !== ''; gitPath = parentOf(gitPath)) {
      if (!spend()) return []
      const requested = join(root, gitPath)
      const needsDirectory = gitPath !== candidate.path || candidate.directory
      let resolved: string
      try { resolved = await deps.fs.realpath(requested) } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code
        if (code === 'ENOENT' || code === 'ENOTDIR') continue
        return []
      }
      return proveSpelling(deps.fs, root, gitPath, resolved, needsDirectory, spend)
    }
    return []
  }

  const candidates = [...likely.values(), ...usual.values()]
  const verified = new Map<string, string | null>()
  for (let i = 0; i < candidates.length && remaining > 0 && !deps.signal?.aborted; i += CONCURRENCY) {
    for (const aliases of await Promise.all(candidates.slice(i, i + CONCURRENCY).map(probe))) {
      for (const { gitPath, worktreePath } of aliases) {
        const previous = verified.get(gitPath)
        verified.set(gitPath, previous === undefined || previous === worktreePath ? worktreePath : null)
      }
    }
  }
  return deps.signal?.aborted ? [] : [...verified].flatMap(([gitPath, worktreePath]) =>
    worktreePath === null ? [] : [{ gitPath, worktreePath }])
}
