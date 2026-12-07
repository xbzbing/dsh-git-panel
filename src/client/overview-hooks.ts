/**
 * Data hooks backing OverviewTab. Each owns one concern's state + fetch timing,
 * lifted out of the view so generation guards, the detail LRU, paging and the
 * history path-search capability stay testable without a renderer.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { queryAs, type GitPanelRemote } from './rpc.js'
import { DIFF_EXPAND_CONTEXT, type GitBranch, type GitCommit, type GitDiffPayload, type GitFileStat, type GitGraphNode, type GraphCommit, type DiffViewMode } from './types.js'
import type { DiffMode } from './DiffView.js'
import type { FileDiffTarget } from './overview-filediff.js'
import { useVisibleRequest } from './use-visible-request.js'
import { pageVisibility } from './visibility.js'
import type { QueryKey } from './query-key.js'
import { CommitShowReader, type ShowPriority } from './commit-show-reader.js'
import { PREVIEW_DWELL_MS } from './preview-fit.js'

const PAGE = 100

export interface BranchTree {
  current: string | null
  defaultBranch: string | null
  local: readonly GitBranch[]
  remote: readonly GitBranch[]
  tags: readonly GitBranch[]
}

export interface HistoryFilter {
  ref: string | null
  search: string
  /** File / path history search; mutually exclusive with `search` on the wire. */
  pathSearch?: string
  /** One exact file whose history is shown (the "show Git history" entry); it
   * replaces every other filter, and its menu entry is hidden unless the host
   * declared `capabilities.pathHistory`. */
  exactPath?: string
  author: string
  since: string
}

export type PathSearchSupport = 'unknown' | 'supported' | 'unsupported'

type CommitDetail = {
  commit: GitCommit | null
  body: string
  stats: readonly GitFileStat[]
  insertions: number
  deletions: number
  /** The host read the commit truncated (name-status/numstat lossy): the file
   * list and the +/- counts are incomplete and must say so, not render as zero. */
  truncated?: boolean
}

/** One wire `show` reply → the record both the pane and the LRU cache hold. */
function detailFromShow(show: { commit: GitCommit | null; body: string; stats: readonly GitFileStat[]; insertions: number; deletions: number; truncated?: boolean }): CommitDetail {
  return {
    commit: show.commit,
    body: show.body,
    stats: show.stats,
    insertions: show.insertions,
    deletions: show.deletions,
    ...(show.truncated === true ? { truncated: true } : {}),
  }
}

/**
 * Left column: branch/tag tree + author list. Reloads on `queryKey` (commit
 * landed / poll) and on mount; a fetch failure surfaces `treeError` with retry.
 */
export function useBranchTree(remote: GitPanelRemote, sessionId: string, queryKey: QueryKey, visible = true): {
  tree: BranchTree | null
  treeError: boolean
  authors: readonly string[]
  reload: () => void
} {
  const [tree, setTree] = useState<BranchTree | null>(null)
  const [treeError, setTreeError] = useState(false)
  const [authors, setAuthors] = useState<readonly string[]>([])

  const reload = useVisibleRequest([sessionId, ...queryKey], visible, async (isCurrent, canContinue) => {
    setTreeError(false)
    const [branchesRes, tagsRes] = await Promise.all([
      remote.query({ sessionId, query: { kind: 'branches' } }),
      remote.query({ sessionId, query: { kind: 'tags' } }),
    ])
    if (!isCurrent()) return
    const branches = queryAs(branchesRes, 'branches')
    const tags = queryAs(tagsRes, 'tags')
    if (branches === null) { setTreeError(true); return }
    setTree({
      current: branches.current,
      defaultBranch: branches.defaultBranch,
      local: branches.local,
      remote: branches.remote,
      tags: tags?.tags ?? tree?.tags ?? [],
    })
    // Secondary queries must not hide successful branches; authors cannot start
    // after a hide while refs load.
    if (!canContinue()) return
    const res = await remote.query({ sessionId, query: { kind: 'authors' } })
    if (!isCurrent()) return
    const result = queryAs(res, 'authors')
    setAuthors(result?.authors ?? [])
  }, () => setTreeError(true))

  return { tree, treeError, authors, reload }
}

/** Hidden (non-visible) topology nodes kept across pages. Visible commits never
 * spend this budget and are never dropped; an over-budget ancestry simply ends
 * as a shorter boundary in the projection (no extra query is issued to refill). */
const HIDDEN_TOPOLOGY_CAP = 20000

/**
 * Merge one page's raw ancestry into the accumulated topology.
 *
 * `pageTopology === undefined` means the response carried no topology data at
 * all; the projection stays undefined and the caller decides what to draw. Page 0
 * starts a fresh generation (replace); later pages merge by hash.
 *
 * Visible commits are authoritative and go in first: the page's own `%P` is the
 * truth for a commit we actually show, even when the bounded walk reported
 * different parents for the same hash (shallow boundary, budget truncation) or
 * dropped the seed entirely. Hidden nodes then fill only what the page does not
 * own, capped so a long scroll cannot grow the cache without bound.
 *
 * For a hidden hash the NEWEST record wins: an earlier page can only see a
 * shallow boundary (no parents) while a later one has the real links, so a
 * first-wins rule would freeze the empty record and truncate the path.
 */
function mergeTopology(
  previous: readonly GitGraphNode[] | undefined,
  pageTopology: readonly GitGraphNode[] | undefined,
  commits: readonly GraphCommit[],
): readonly GitGraphNode[] | undefined {
  if (pageTopology === undefined) return previous
  const visible = commits.map((commit) => ({ hash: commit.hash, parents: commit.parents }))
  const visibleHashes = new Set(visible.map((node) => node.hash))
  // Re-inserting moves a re-seen hash to the tail, so the cap keeps the newest.
  const hidden = new Map<string, readonly string[]>()
  for (const node of [...(previous ?? []), ...pageTopology]) {
    if (visibleHashes.has(node.hash)) continue
    hidden.delete(node.hash)
    hidden.set(node.hash, node.parents)
  }
  const entries = [...hidden]
  const kept = entries.length > HIDDEN_TOPOLOGY_CAP ? entries.slice(entries.length - HIDDEN_TOPOLOGY_CAP) : entries
  return [...visible, ...kept.map(([hash, parents]) => ({ hash, parents }))]
}

interface HistoryData {
  readonly commits: readonly GraphCommit[]
  readonly topology: readonly GitGraphNode[] | undefined
  readonly total: number
  readonly appliedFilter: HistoryFilter
}

interface PathCapabilityState {
  readonly scope: number
  readonly support: PathSearchSupport
  /** A path request answered without the capability field. It describes only
   * the current path query: it is kept for as long as the same path query is
   * retried (so the explanation does not unmount on every poll and does not
   * vanish when a retry fails), and it does not assert anything about the
   * host — the scope menu's disabled-state copy is keyed on `support`, which
   * survives a scope switch away from path and back. */
  readonly refused: boolean
}

/**
 * Middle column: paged commit history. One effect owns page 0 (keyed on
 * filter + queryKey) so a filter change and a snapshot advance can't race and
 * discard each other; `seqRef` drops stale responses, `loadingRef` guards a
 * double page-append from two scroll events in one frame.
 *
 * `onReset` fires only when the *filter* changed (branch / search / author /
 * date), where the selected commit may have dropped out of the new list. A
 * content tick reloads page 0 to pick up new commits but preserves the
 * selection and scroll — otherwise a background poll would wipe the commit the
 * user is reading.
 */
export function useHistory(
  remote: GitPanelRemote,
  sessionId: string,
  filter: HistoryFilter,
  queryKey: QueryKey,
  onReset: () => void,
  visible = true,
): {
  commits: readonly GraphCommit[]
  /** Raw ancestry accumulated across the pages of one generation; undefined when
   * the responses carried no topology data. */
  topology: readonly GitGraphNode[] | undefined
  /** Filter that produced the published rows and topology, not the pending request. */
  appliedFilter: HistoryFilter
  total: number
  loading: boolean
  listError: boolean
  pathSearchSupport: PathSearchSupport
  /** The current path query was refused because the host omitted its capability. */
  pathSearchUnsupported: boolean
  hasMore: boolean
  /** Mutable: the caller attaches the list node through a composing callback ref
   * (the viewport tracker needs the same node), so the ref must be assignable. */
  listRef: React.MutableRefObject<HTMLDivElement | null>
  loadMore: () => void
} {
  // The layout policy travels with its data, so a pending toolbar filter cannot
  // reinterpret the previous rows, even when React does not batch state updates.
  const [history, setHistory] = useState<HistoryData>({ commits: [], topology: undefined, total: 0, appliedFilter: filter })
  const { commits, topology, total, appliedFilter } = history
  const [loading, setLoading] = useState(false)
  const [listError, setListError] = useState(false)
  // The request boundary serializes keys: remote objects themselves cannot
  // distinguish facades. A local serial also invalidates responses while hidden.
  const scopeRef = useRef({ remote, sessionId, serial: 0 })
  if (scopeRef.current.remote !== remote || scopeRef.current.sessionId !== sessionId) {
    scopeRef.current = { remote, sessionId, serial: scopeRef.current.serial + 1 }
  }
  const scope = scopeRef.current.serial
  const [capability, setCapability] = useState<PathCapabilityState>({ scope, support: 'unknown', refused: false })
  const pathSearchSupport = capability.scope === scope ? capability.support : 'unknown'
  const pathSearchUnsupported = capability.scope === scope && capability.refused
  const seqRef = useRef(0)
  const loadingRef = useRef(false)
  // Pagination merges against the last complete publication, not render timing.
  const historyRef = useRef(history)
  const appendReady = useRef(false)
  const currentPage = useRef<() => boolean>(() => false)
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const listRef = useRef<HTMLDivElement>(null)

  const loadPage = useCallback(async (skip: number, f: HistoryFilter, isCurrent: () => boolean) => {
    if (loadingRef.current) return
    loadingRef.current = true
    const seq = seqRef.current
    setLoading(true)
    setListError(false)
    const res = await remote.query({
      sessionId,
      query: {
        kind: 'history', limit: PAGE, skip,
        ...(f.ref ? { ref: f.ref } : {}),
        ...(f.search ? { search: f.search } : {}),
        ...(f.pathSearch?.trim() ? { pathSearch: f.pathSearch.trim() } : {}),
        ...(f.exactPath !== undefined && f.exactPath !== '' ? { exactPath: f.exactPath } : {}),
        ...(f.author ? { author: f.author } : {}),
        ...(f.since ? { since: f.since } : {}),
      },
    })
    if (!isCurrent() || seq !== seqRef.current) return
    loadingRef.current = false
    setLoading(false)
    const history = queryAs(res, 'history')
    if (history === null) { setListError(true); return }
    const supported = history.pathSearchSupported === true
    const refused = Boolean(f.pathSearch?.trim()) && !supported
    setCapability({ scope, support: supported ? 'supported' : 'unsupported', refused })
    if (refused) {
      // Even an append from a previously capable host must re-confirm support.
      // Its unfiltered rows cannot join a path result or permit another append.
      appendReady.current = false
      setListError(true)
      return
    }
    const previous = historyRef.current
    const commits = skip === 0 ? history.commits : [...previous.commits, ...history.commits]
    const next: HistoryData = {
      commits,
      topology: mergeTopology(skip === 0 ? undefined : previous.topology, history.topology, commits),
      total: history.total,
      appliedFilter: f,
    }
    historyRef.current = next
    appendReady.current = true
    setHistory(next)
  }, [remote, sessionId, scope])

  const prevFilter = useRef(filter)
  useVisibleRequest([scope, sessionId, ...queryKey, filter.ref, filter.search, filter.pathSearch?.trim() ?? '', filter.exactPath ?? '', filter.author, filter.since], visible, async (isCurrent) => {
    seqRef.current += 1
    loadingRef.current = false
    currentPage.current = isCurrent
    // A refusal outlives the request that produced it: the host stays unable to
    // answer the same path query, so clearing it here would flash the notice on
    // every poll and drop the explanation for good if this retry fails.
    setCapability((previous) => ({
      scope,
      support: previous.scope === scope ? previous.support : 'unknown',
      refused: previous.scope === scope && previous.refused && (filter.pathSearch?.trim() ?? '') !== '',
    }))
    // A failed replacement may leave old rows visible, but cannot append a page
    // from the new filter/session to that retained result.
    appendReady.current = false
    // Only a changed filter clears selection/scroll; poll and visibility do not.
    if (prevFilter.current !== filter) {
      prevFilter.current = filter
      onReset()
      if (listRef.current) listRef.current.scrollTop = 0
    }
    await loadPage(0, filter, isCurrent)
  }, () => { loadingRef.current = false; setLoading(false); setListError(true) })

  const hasMore = !pathSearchUnsupported && (total < 0 || commits.length < total)
  const loadMore = useCallback(() => {
    if (!visibleRef.current || !pageVisibility.isVisible() || loadingRef.current || !appendReady.current || !hasMore || !currentPage.current()) return
    const isCurrent = currentPage.current
    void loadPage(commits.length, filter, isCurrent).catch(() => {
      if (!isCurrent()) return
      loadingRef.current = false
      setLoading(false)
      setListError(true)
    })
  }, [loadPage, commits.length, filter, hasMore])

  return { commits, topology, appliedFilter, total, loading, listError, pathSearchSupport, pathSearchUnsupported, hasMore, listRef, loadMore }
}

export interface CommitHover {
  readonly commit: GraphCommit
  /** The row the card anchors to. The card reads its rectangle at open and on
   *  every re-measure, so a reflow between the dwell and the open cannot leave
   *  it on a stale position. */
  readonly anchorEl: HTMLElement
}

/**
 * Right column + hover card: the selected commit's detail and its changed-file
 * diffs. Owns an LRU `show` cache (immutable per hash) shared by the detail
 * pane and the hover card, the full-width file-diff overlay (generation-guarded
 * + Esc-to-close), and the debounced, bounded preview read.
 *
 * `menuOpen` is the shared context-menu popup's presence. Preview reads and the
 * read-only row card stay suppressed while that popup owns the gesture.
 */
export function useCommitDetail(remote: GitPanelRemote, sessionId: string, defaultDiffView: DiffViewMode, visible = true, menuOpen = false, previewEnabled = true): {
  selected: GraphCommit | null
  detail: CommitDetail | null
  detailError: boolean
  select: (commit: GraphCommit) => void
  /** Replace the selected row object (e.g. after a reload brought fresh refs)
   *  without refetching detail; no-op unless the hash matches the selection. */
  resyncSelected: (commit: GraphCommit) => void
  clearSelection: () => void
  fileDiff: FileDiffTarget | null
  /** Diff text + its new-side line count (one query result; the gap logic
   * needs both, so they are stored and cleared together). */
  fileDiffData: GitDiffPayload | null
  fileDiffError: boolean
  fileDiffMode: DiffMode
  setFileDiffMode: (m: DiffMode) => void
  /** Whether the context is expanded for the next diff (the toolbar's state). */
  fileDiffExpanded: boolean
  /** Whether `fileDiffData` was read with expanded context: the text on screen
   * lags `fileDiffExpanded` while a context switch loads. */
  fileDiffDataExpanded: boolean
  /** Open a file of a commit; `contextOnly` switches the context of the open
   * file and keeps its diff on screen until the new text arrives. */
  openFileDiff: (path: string, hash: string, shortHash: string, expand?: boolean, contextOnly?: boolean) => void
  /** Open the "compare with a revision" overlay: `<rev>` (old side) against the
   * work tree. `label` names the old side in the header. */
  closeFileDiff: () => void
  hover: CommitHover | null
  hoverBody: string | null
  /** The preview read failed: the card reports the failure instead of claiming
   *  the commit has no message. */
  hoverError: boolean
  onHoverEnter: (commit: GraphCommit, row: HTMLElement) => void
  onHoverLeave: () => void
  /** The hover path's bounded read; also the single-flight entry used by tests. */
  readPreview: (hash: string, signal?: AbortSignal) => Promise<string | null>
} {
  const [selected, setSelected] = useState<GraphCommit | null>(null)
  const [detail, setDetail] = useState<CommitDetail | null>(null)
  const [detailError, setDetailError] = useState(false)
  const [fileDiff, setFileDiff] = useState<FileDiffTarget | null>(null)
  const [fileDiffData, setFileDiffData] = useState<GitDiffPayload | null>(null)
  const [fileDiffError, setFileDiffError] = useState(false)
  const [fileDiffMode, setFileDiffMode] = useState<DiffMode>(defaultDiffView)
  const [fileDiffExpanded, setFileDiffExpanded] = useState(false)
  const [fileDiffDataExpanded, setFileDiffDataExpanded] = useState(false)
  const fileDiffSeq = useRef(0)
  // The open target, readable inside openFileDiff without waiting for a render.
  const fileDiffOpen = useRef<{ readonly path: string; readonly hash: string } | null>(null)
  const selectedHash = useRef<string | null>(null)
  const detailReader = useRef<CommitShowReader<CommitDetail> | null>(null)
  const selectionRead = useRef<AbortController | null>(null)
  const scopeRef = useRef({ remote, sessionId, serial: 0 })
  if (scopeRef.current.remote !== remote || scopeRef.current.sessionId !== sessionId) {
    scopeRef.current = { remote, sessionId, serial: scopeRef.current.serial + 1 }
    detailReader.current?.dispose()
    detailReader.current = null
    selectionRead.current?.abort()
    selectionRead.current = null
    selectedHash.current = null
    fileDiffSeq.current += 1
  }
  const scope = scopeRef.current.serial
  const mounted = useRef(true)
  const lifetime = useRef(0)

  // Resolve the reader at call time: StrictMode replays effects without replacing
  // their callback identities. A cleaned-up lifetime must start a fresh reader.
  const getReader = useCallback((): CommitShowReader<CommitDetail> => {
    if (detailReader.current === null) {
      const epoch = lifetime.current
      detailReader.current = new CommitShowReader((hash, signal) => {
        // Queued work needs the same guard as a new read, not just its reply.
        if (!mounted.current || scopeRef.current.serial !== scope || lifetime.current !== epoch || signal.aborted) return Promise.resolve(null)
        return remote.query({ sessionId, query: { kind: 'show', ref: hash } }, signal).then((res) => {
          if (!mounted.current || lifetime.current !== epoch || scopeRef.current.serial !== scope || signal.aborted) return null
          const show = queryAs(res, 'show')
          return show === null ? null : detailFromShow(show)
        })
      })
    }
    return detailReader.current
  }, [remote, sessionId, scope])

  const readDetail = useCallback((hash: string, priority: ShowPriority, signal?: AbortSignal): Promise<CommitDetail | null> => {
    if (!mounted.current || scopeRef.current.serial !== scope) return Promise.resolve(null)
    return getReader().read(hash, priority, signal)
  }, [getReader, scope])

  const clearSelection = useCallback(() => {
    selectionRead.current?.abort()
    selectionRead.current = null
    setSelected(null)
    setDetail(null)
    selectedHash.current = null
  }, [])

  // After a history reload (e.g. a tag create/delete bumped the list) the
  // selected row object is stale — its `refs` no longer reflect the repo. Swap
  // in the fresh row for the same hash so the detail's tag chips stay correct;
  // detail body/stats are unaffected (keyed by hash, served from the LRU cache).
  const resyncSelected = useCallback((commit: GraphCommit) => {
    if (selectedHash.current !== commit.hash) return
    setSelected(commit)
  }, [])

  const select = useCallback(async (commit: GraphCommit) => {
    if (!mounted.current || scopeRef.current.serial !== scope) return
    const epoch = lifetime.current
    selectionRead.current?.abort()
    const intent = new AbortController()
    selectionRead.current = intent
    selectedHash.current = commit.hash
    setSelected(commit)
    setDetailError(false)
    // Selecting a different commit drops any open file-diff overlay.
    fileDiffSeq.current += 1
    fileDiffOpen.current = null
    setFileDiff(null)
    setFileDiffData(null)
    setFileDiffError(false)
    const cached = getReader().peek(commit.hash)
    if (cached !== undefined) { setDetail(cached); return }
    setDetail(null)
    const d = await readDetail(commit.hash, 'selection', intent.signal)
    if (intent.signal.aborted || selectionRead.current !== intent || !mounted.current || lifetime.current !== epoch || scopeRef.current.serial !== scope || selectedHash.current !== commit.hash) return
    if (d !== null) setDetail(d)
    else setDetailError(true)
  }, [getReader, readDetail, scope])

  const openFileDiff = useCallback(async (path: string, hash: string, shortHash: string, expand = false, contextOnly = false) => {
    if (!mounted.current || scopeRef.current.serial !== scope) return
    const epoch = lifetime.current
    const seq = ++fileDiffSeq.current
    const previous = fileDiffOpen.current
    fileDiffOpen.current = { path, hash }
    setFileDiff({ path, hash, shortHash })
    // Switching the context of the open file keeps its diff on screen until
    // the new text arrives: the DiffView stays mounted, and so does a line
    // comment being written on it (ADR-0039). Opening a file, the same one
    // included, starts from the loading state.
    const sameFile = previous !== null && previous.path === path && previous.hash === hash
    if (!(contextOnly && sameFile)) setFileDiffData(null)
    setFileDiffError(false)
    setFileDiffExpanded(expand)
    const res = await remote.query({ sessionId, query: { kind: 'diff', path, base: 'commit', commit: hash, ...(expand ? { context: DIFF_EXPAND_CONTEXT } : {}) } })
    if (!mounted.current || lifetime.current !== epoch || scopeRef.current.serial !== scope || seq !== fileDiffSeq.current) return
    const diff = queryAs(res, 'diff')
    if (diff !== null) {
      setFileDiffData({ text: diff.text, newLines: diff.newLines, truncated: diff.truncated })
      setFileDiffDataExpanded(expand)
    } else { setFileDiffData(null); setFileDiffError(true) }
  }, [remote, sessionId, scope])

  const closeFileDiff = useCallback(() => {
    fileDiffSeq.current += 1
    fileDiffOpen.current = null
    setFileDiff(null)
    setFileDiffData(null)
    setFileDiffError(false)
    setFileDiffExpanded(false)
  }, [])

  // Esc closes the file-diff modal.
  useEffect(() => {
    if (fileDiff === null) return
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') closeFileDiff() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [fileDiff, closeFileDiff])

  const [hover, setHover] = useState<CommitHover | null>(null)
  const [hoverBody, setHoverBody] = useState<string | null>(null)
  const [hoverError, setHoverError] = useState(false)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const hoverHash = useRef<string | null>(null)
  const hoverRead = useRef<AbortController | null>(null)
  const hoverScroll = useRef<(() => void) | null>(null)
  // The menu/layout/visibility may change during either the dwell or show read.
  const previewRef = useRef({ enabled: visible && !menuOpen && previewEnabled, serial: 0 })
  const previewAllowed = visible && !menuOpen && previewEnabled
  if (previewRef.current.enabled !== previewAllowed) {
    previewRef.current = { enabled: previewAllowed, serial: previewRef.current.serial + 1 }
    if (!previewAllowed) detailReader.current?.cancelPreviews()
  }
  const readPreview = useCallback(async (hash: string, signal?: AbortSignal): Promise<string | null> => {
    const cancelled = (): boolean => signal?.aborted === true
    if (cancelled() || !mounted.current || !previewRef.current.enabled || !pageVisibility.isVisible() || scopeRef.current.serial !== scope) return null
    const serial = previewRef.current.serial
    const d = await readDetail(hash, 'preview', signal)
    if (cancelled() || !mounted.current || scopeRef.current.serial !== scope || previewRef.current.serial !== serial
      || !previewRef.current.enabled || !pageVisibility.isVisible()) return null
    return d?.body ?? null
  }, [readDetail, scope])

  // The dwell belongs to one row. A scroll that moves that row cancels the
  // preview instead of opening a card on the rectangle it had a moment ago;
  // the listener only sees scrolls of the row's own ancestors, so scrolling
  // another pane does not drop a card the user is reading.
  const dropHover = useCallback(() => {
    if (hoverTimer.current !== undefined) clearTimeout(hoverTimer.current)
    hoverRead.current?.abort()
    hoverRead.current = null
    hoverHash.current = null
    hoverScroll.current?.()
    hoverScroll.current = null
    setHover(null)
    setHoverBody(null)
    setHoverError(false)
  }, [])

  const onHoverEnter = useCallback((commit: GraphCommit, row: HTMLElement) => {
    if (!mounted.current || !previewRef.current.enabled || !pageVisibility.isVisible() || scopeRef.current.serial !== scope) return
    const serial = previewRef.current.serial
    if (hoverTimer.current !== undefined) clearTimeout(hoverTimer.current)
    hoverRead.current?.abort()
    hoverRead.current = null
    hoverScroll.current?.()
    hoverScroll.current = null
    if (typeof document !== 'undefined') {
      const onScroll = (event: Event): void => {
        const target = event.target
        if (target instanceof Node && target.contains(row)) dropHover()
      }
      document.addEventListener('scroll', onScroll, { capture: true, passive: true })
      hoverScroll.current = () => document.removeEventListener('scroll', onScroll, { capture: true })
    }
    hoverTimer.current = setTimeout(() => {
      if (!mounted.current || !previewRef.current.enabled || previewRef.current.serial !== serial
        || !pageVisibility.isVisible() || scopeRef.current.serial !== scope || !row.isConnected) return
      hoverHash.current = commit.hash
      setHover({ commit, anchorEl: row })
      setHoverError(false)
      const cached = getReader().peek(commit.hash)
      if (cached !== undefined) { setHoverBody(cached.body); return }
      setHoverBody(null)
      const intent = new AbortController()
      hoverRead.current = intent
      void readPreview(commit.hash, intent.signal).then((body) => {
        if (intent.signal.aborted || hoverRead.current !== intent || !mounted.current || scopeRef.current.serial !== scope || previewRef.current.serial !== serial
          || !previewRef.current.enabled || !pageVisibility.isVisible() || hoverHash.current !== commit.hash) return
        setHoverBody(body)
        setHoverError(body === null)
      })
    }, PREVIEW_DWELL_MS)
  }, [dropHover, getReader, readPreview, scope])

  const onHoverLeave = dropHover

  useEffect(() => { if (!previewAllowed) onHoverLeave() }, [previewAllowed, onHoverLeave])
  const resetScope = useRef(scope)
  useEffect(() => {
    if (resetScope.current === scope) return
    resetScope.current = scope
    clearSelection()
    closeFileDiff()
    onHoverLeave()
  }, [scope, clearSelection, closeFileDiff, onHoverLeave])
  useEffect(() => pageVisibility.subscribe(() => {
    if (pageVisibility.isVisible()) return
    previewRef.current.serial += 1
    detailReader.current?.cancelPreviews()
    onHoverLeave()
  }), [onHoverLeave])
  // Invalidate callbacks and pending replies after teardown, including reads
  // whose card was dismissed before the reply arrived.
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      lifetime.current += 1
      fileDiffSeq.current += 1
      detailReader.current?.dispose()
      detailReader.current = null
      selectionRead.current?.abort()
      selectionRead.current = null
      hoverRead.current?.abort()
      hoverRead.current = null
      previewRef.current.serial += 1
      if (hoverTimer.current !== undefined) clearTimeout(hoverTimer.current)
      hoverScroll.current?.()
      hoverScroll.current = null
    }
  }, [])

  return {
    selected, detail, detailError, select, resyncSelected, clearSelection,
    fileDiff, fileDiffData, fileDiffError, fileDiffMode, setFileDiffMode, fileDiffExpanded, fileDiffDataExpanded, openFileDiff, closeFileDiff,
    hover, hoverBody, hoverError, onHoverEnter, onHoverLeave, readPreview,
  }
}
