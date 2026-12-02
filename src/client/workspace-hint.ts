/**
 * The workspace-file hint's wording.
 *
 * `repo-list` reports one recognition state; `invalid` additionally reports
 * which check refused the file, because the repairs differ: a malformed setting,
 * a symlink out of the cwd, a directory in the file's place, a file past the
 * size cap, an unreadable file, and content that is not a workspace file each
 * need something else from the user. One sentence for all of them only says that
 * something is wrong (ADR-0035).
 *
 * Kept pure and out of the two components that render it (the switcher's hint
 * row and the browser's notice bar) so both say the same thing, and so the
 * fallback for a host that predates the field is tested without a browser.
 */
import type { GitKey } from './locales.js'
import { baseName } from './path-name.js'
import type { GitRepoList, WorkspaceInvalidReason } from './types.js'

/** Locale key for an `invalid` recognition.
 *
 * An older host sends no reason, and the generic message is then the honest
 * answer rather than a guess at which check failed. A reason this build does not
 * know (a newer host) takes the same path. */
export function workspaceInvalidKey(reason: WorkspaceInvalidReason | undefined): GitKey {
  switch (reason) {
    case 'name': return 'repos.workspaceInvalidName'
    case 'link': return 'repos.workspaceInvalidLink'
    case 'not-file': return 'repos.workspaceInvalidNotFile'
    case 'size': return 'repos.workspaceInvalidSize'
    case 'read': return 'repos.workspaceInvalidRead'
    case 'parse': return 'repos.workspaceInvalidParse'
    default: return 'repos.workspaceInvalid'
  }
}

export interface WorkspaceHintMessage {
  readonly key: GitKey
  readonly params?: Record<string, string | number>
  readonly warn: boolean
  readonly action: 'enable' | 'retry' | null
}

/** One discovery message for the switcher and the files-only notice. */
export function workspaceHintMessage(hint: GitRepoList['codeWorkspace'], failed = false, worktreesFailed = false): WorkspaceHintMessage | null {
  // The shared retry reads both discovery sources. Keep it reachable while a
  // family is unknown; the workspace-specific message returns after recovery.
  if (worktreesFailed) return { key: 'repos.worktreesFailed', warn: true, action: 'retry' }
  if (failed) return { key: 'repos.workspaceEnableFailed', warn: true, action: null }
  if (hint === undefined) return null
  const file = hint.file === undefined ? '' : baseName(hint.file)
  switch (hint.state) {
    case 'available': {
      const count = hint.count ?? (hint.file === undefined ? 0 : 1)
      return count > 1
        ? { key: 'repos.workspaceMany', params: { n: count }, warn: false, action: null }
        : { key: 'repos.workspaceAvailable', params: { file }, warn: false, action: count === 1 ? 'enable' : null }
    }
    case 'missing': return { key: 'repos.workspaceMissing', params: { file }, warn: true, action: null }
    case 'invalid': return { key: workspaceInvalidKey(hint.reason), params: { file }, warn: true, action: null }
    case 'ambiguous': return { key: 'repos.workspaceAmbiguous', warn: true, action: null }
    case 'applied':
      if (hint.partial === true) return { key: 'repos.workspacePartial', warn: true, action: 'retry' }
      return hint.roots === 0 ? { key: 'repos.workspaceEmpty', warn: true, action: null } : null
    default: return null
  }
}
