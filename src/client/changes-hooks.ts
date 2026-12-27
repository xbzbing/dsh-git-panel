import { useCallback, useEffect, useRef, useState } from 'react'
import { queryAs, type GitPanelRemote } from './rpc.js'
import { DIFF_EXPAND_CONTEXT, type GitDiffPayload, type GitSnapshot, type StashEntry } from './types.js'
import { useVisibleRequest } from './use-visible-request.js'
import type { QueryKey } from './query-key.js'

type DiffTarget = { path: string; base: 'worktree' | 'staged'; expand: boolean; version: number }

/** Only request orchestration lives here; drafts, selection and confirmations
 * stay in ChangesTab and continue updating even while the tab is hidden. */
export function useChangesData(
  remote: GitPanelRemote,
  sessionId: string,
  snapshot: GitSnapshot,
  visible: boolean,
  onStashError: () => void,
  queryKey: QueryKey,
): {
  stashes: readonly StashEntry[]
  diffPath: DiffTarget | null
  diffData: GitDiffPayload | null
  /** Whether the context is expanded for the next diff (the toolbar's state). */
  expanded: boolean
  /** Whether `diffData` was read with expanded context: the text on screen
   * lags `expanded` while a context switch loads. */
  diffExpanded: boolean
  /** Open a file's diff; `contextOnly` switches the context of the open file
   * and keeps its diff on screen until the new text arrives. */
  showDiff: (path: string, base: 'worktree' | 'staged', expand?: boolean, contextOnly?: boolean) => void
  /** The last read for the open diff failed; previous data (if any) is kept. */
  diffError: boolean
  retryDiff: () => void
} {
  const [stashes, setStashes] = useState<readonly StashEntry[]>([])
  const [diffPath, setDiffPath] = useState<DiffTarget | null>(null)
  const [loaded, setLoaded] = useState<{ readonly data: GitDiffPayload; readonly expand: boolean } | null>(null)
  const [diffError, setDiffError] = useState(false)
  const selection = useRef<DiffTarget | null>(null)
  const version = useRef(0)
  useVisibleRequest([sessionId, ...queryKey], visible, async (isCurrent) => {
    const res = await remote.query({ sessionId, query: { kind: 'stash-list' } })
    if (!isCurrent()) return
    const result = queryAs(res, 'stash-list')
    if (result !== null) setStashes(result.entries)
    else onStashError()
  }, onStashError)

  const stillThere = diffPath !== null && snapshot.changes.some((c) => c.path === diffPath.path)
  useEffect(() => {
    if (diffPath === null || stillThere) return
    selection.current = null
    setDiffPath(null)
    setLoaded(null)
    setDiffError(false)
  }, [diffPath, stillThere])

  // Each open changes version: identical parameters still reload cleared data.
  const diffQueryKey: QueryKey = [sessionId, ...queryKey, diffPath?.path, diffPath?.base, diffPath?.expand, diffPath?.version]
  const reloadDiff = useVisibleRequest(diffQueryKey, visible && stillThere, async (isCurrent) => {
    if (diffPath === null) return
    const target = diffPath
    let res: Awaited<ReturnType<GitPanelRemote['query']>>
    try {
      res = await remote.query({
        sessionId,
        query: { kind: 'diff', path: target.path, base: target.base, ...(target.expand ? { context: DIFF_EXPAND_CONTEXT } : {}) },
      })
    } catch {
      if (isCurrent() && selection.current === target) setDiffError(true)
      return
    }
    if (!isCurrent() || selection.current !== target) return
    const result = queryAs(res, 'diff')
    if (result === null) {
      // Keep the previous successful text for the same target; only a newer
      // successful empty diff may replace it with an empty document.
      setDiffError(true)
      return
    }
    setDiffError(false)
    setLoaded({ data: { text: result.text, newLines: result.newLines, truncated: result.truncated }, expand: target.expand })
  }, () => setDiffError(true))

  const showDiff = useCallback((path: string, base: 'worktree' | 'staged', expand = false, contextOnly = false): void => {
    const target: DiffTarget = { path, base, expand, version: ++version.current }
    const previous = selection.current
    selection.current = target
    setDiffPath(target)
    setDiffError(false)
    // Switching the context of the open file keeps its diff on screen until
    // the new text arrives: the DiffView stays mounted, and so does a line
    // comment being written on it (ADR-0039). Opening a file, the same one
    // included, starts from the loading state.
    const sameFile = previous !== null && previous.path === path && previous.base === base
    if (!(contextOnly && sameFile)) setLoaded(null)
  }, [])

  const retryDiff = useCallback((): void => {
    setDiffError(false)
    void reloadDiff()
  }, [reloadDiff])

  return {
    stashes, diffPath, diffData: loaded?.data ?? null, expanded: diffPath?.expand ?? false,
    diffExpanded: loaded?.expand ?? false, showDiff, diffError,
    retryDiff,
  }
}
