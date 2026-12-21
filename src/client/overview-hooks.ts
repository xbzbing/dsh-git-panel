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
export function useBranchTree(remote: GitPanelRemote, sessionId: string, queryKey: QueryKey, visible = true, root?: string): {
  tree: BranchTree | null
  tagsCurrent: boolean
  treeError: boolean
  authors: readonly string[]
  reload: () => void
} {
  const [tree, setTree] = useState<BranchTree | null>(null)
  const [tagSource, setTagSource] = useState<{ remote: GitPanelRemote; sessionId: string; root: string | undefined } | null>(null)
  const [treeError, setTreeError] = useState(false)
  const [authors, setAuthors] = useState<readonly string[]>([])

  // The previous list stays visible while the new checkout loads, but it
  // cannot authorize an isolated write against the newly selected checkout.
  const tagsCurrent = tagSource?.remote === remote && tagSource.sessionId === sessionId && tagSource.root === root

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
    if (tags !== null) setTagSource({ remote, sessionId, root })
    setTree({
      current: branches.current,
      defaultBranch: branches.defaultBranch,
      local: branches.local,
      remote: branches.remote,
      // Keep a loaded tag list across a failed secondary read only while that
      // list belongs to this checkout. Otherwise a ref filter chosen from the
      // previous checkout's tags would survive pruning here and keep asking
      // the new checkout for a tag it never listed.
      tags: tags?.tags ?? (tagsCurrent ? tree?.tags : undefined) ?? [],
    })
    // Secondary queries must not hide successful branches; authors cannot start
    // after a hide while refs load.
    if (!canContinue()) return
    const res = await remote.query({ sessionId, query: { kind: 'authors' } })
    if (!isCurrent()) return
    const result = queryAs(res, 'authors')
    setAuthors(result?.authors ?? [])
  }, () => setTreeError(true))

  return { tree, tagsCurrent, treeError, authors, reload }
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
  readonly key: string
  readonly commits: readonly GraphCommit[]
  readonly firstPageLength: number
  readonly exhausted?: boolean
  readonly revision?: string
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

function reusePathCapability(previous: PathCapabilityState, next: PathCapabilityState): PathCapabilityState {
  return previous.scope === next.scope && previous.support === next.support && previous.refused === next.refused ? previous : next
}

interface HistoryOptions {
  readonly visible?: boolean
  /** Resolved checkout, including when the same selector is repointed. */
  readonly root?: string
  /** Invalidate loaded older pages when HEAD moves or an explicit ref edit
   * changes decorations; ordinary snapshot ticks are not revisions. */
  readonly revision?: { readonly head: string | null; readonly refEpoch: number }
}

/**
 * The repository and filters own the paging generation; content ticks refresh
 * that generation without invalidating an append. Keep old rows until the
 * replacement covers the loaded range, so polling does not shrink the list
 * beneath the viewport. Only a filter change resets selection and scroll.
 */
export function useHistory(
  remote: GitPanelRemote,
  sessionId: string,
  filter: HistoryFilter,
  queryKey: QueryKey,
  onReset: () => void,
  { visible = true, root, revision: revisionInput }: HistoryOptions = {},
): {
  commits: readonly GraphCommit[]
  /** Raw ancestry accumulated across the pages of one generation; undefined when
   * the responses carried no topology data. */
  topology: readonly GitGraphNode[] | undefined
  /** Filter that produced the published rows and topology, not the pending request. */
  appliedFilter: HistoryFilter
  total: number
  /** User-facing activity; background refreshes retain the previous footer. */
  showLoading: boolean
  pageError: 'refresh' | 'append' | null
  pathSearchSupport: PathSearchSupport
  /** The current path query was refused because the host omitted its capability. */
  pathSearchUnsupported: boolean
  hasMore: boolean
  hasOlderPages: boolean
  canLoadMore: boolean
  /** Mutable: the caller attaches the list node through a composing callback ref
   * (the viewport tracker needs the same node), so the ref must be assignable. */
  listRef: React.MutableRefObject<HTMLDivElement | null>
  loadMore: () => void
  retry: () => Promise<void>
} {
  // The layout policy travels with its data, so a pending toolbar filter cannot
  // reinterpret the previous rows, even when React does not batch state updates.
  const [history, setHistory] = useState<HistoryData>({ key: '', commits: [], firstPageLength: 0, topology: undefined, total: 0, appliedFilter: filter })
  const { commits, topology, total, appliedFilter } = history
  const [showLoading, setShowLoading] = useState(false)
  const [pageError, setPageError] = useState<'refresh' | 'append' | null>(null)
  const scopeRef = useRef({ remote, sessionId, root, serial: 0 })
  if (scopeRef.current.remote !== remote || scopeRef.current.sessionId !== sessionId || scopeRef.current.root !== root) {
    scopeRef.current = { remote, sessionId, root, serial: scopeRef.current.serial + 1 }
  }
  const scope = scopeRef.current.serial
  const historyKey: QueryKey = [scope, filter.ref, filter.search, filter.pathSearch?.trim() ?? '', filter.exactPath ?? '', filter.author, filter.since]
  const filterKey = JSON.stringify(historyKey)
  const refreshSignal = JSON.stringify(queryKey)
  const revision = revisionInput === undefined ? undefined : JSON.stringify([revisionInput.head, revisionInput.refEpoch])
  const [capability, setCapability] = useState<PathCapabilityState>({ scope, support: 'unknown', refused: false })
  const pathSearchSupport = capability.scope === scope ? capability.support : 'unknown'
  const pathSearchUnsupported = capability.scope === scope && capability.refused
  // Pagination merges against the last complete publication, not render timing.
  const historyRef = useRef(history)
  const rebuildNeeded = useRef<string | null>(null)
  const pendingAppend = useRef<string | null>(null)
  const appendFailed = useRef<string | null>(null)
  const refusedKey = useRef<string | null>(null)
  const flight = useRef<{ key: string; kind: 'refresh' | 'append'; promise: Promise<void> } | null>(null)
  const targetRef = useRef({ filterKey, visible, generation: 0, activation: 0, lifetime: 0, alive: true, revision, refreshSignal })
  const target = targetRef.current
  if (target.filterKey !== filterKey) target.generation += 1
  if (visible && !target.visible) target.activation += 1
  if (!visible) pendingAppend.current = null
  Object.assign(target, { filterKey, visible, revision, refreshSignal })
  const { activation, generation } = target
  const key = JSON.stringify([generation, ...historyKey])
  const desiredRefresh = JSON.stringify([generation, activation, refreshSignal, revision])
  const startedRefresh = useRef('')
  const startedKey = useRef<string | null>(null)
  useEffect(() => {
    const lifetime = targetRef.current
    lifetime.alive = true
    return () => {
      lifetime.alive = false
      lifetime.lifetime += 1
      flight.current = null
      pendingAppend.current = null
      startedKey.current = null
    }
  }, [])
  const listRef = useRef<HTMLDivElement>(null)

  const readPage = useCallback(async (skip: number, f: HistoryFilter) => queryAs(await remote.query({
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
  }), 'history'), [remote, sessionId])

  const acceptPage = (page: NonNullable<Awaited<ReturnType<typeof readPage>>>): boolean => {
    const supported = page.pathSearchSupported === true
    const refused = Boolean(filter.pathSearch?.trim()) && !supported
    refusedKey.current = refused ? key : null
    setCapability((previous) => reusePathCapability(previous, { scope, support: supported ? 'supported' : 'unsupported', refused }))
    if (refused) setPageError(null)
    return !refused
  }
  const publish = (next: HistoryData): void => {
    historyRef.current = next
    setHistory(next)
  }

  const prevFilter = useRef(filter)
  const refresh = useVisibleRequest([generation, ...historyKey], visible, async (isCurrent, canContinue) => {
    // Refreshes join the current append before calculating the range to retain.
    // A different scope starts immediately; the old completion cannot publish.
    const active = flight.current
    const job: Promise<void> = (async () => {
      if (active?.key === key && active.kind === 'append') await active.promise
      if (!canContinue()) return
      setShowLoading(startedKey.current !== key)
      startedKey.current = key
      const revisionAtRead = target.revision
      startedRefresh.current = JSON.stringify([generation, target.activation, target.refreshSignal, revisionAtRead])
      // Don't flash away a capability refusal during an unrelated poll or retry.
      setCapability((previous) => reusePathCapability(previous, {
        scope,
        support: previous.scope === scope ? previous.support : 'unknown',
        refused: previous.scope === scope && previous.refused && (filter.pathSearch?.trim() ?? '') !== '',
      }))
      if (prevFilter.current !== filter) {
        prevFilter.current = filter
        onReset()
        if (listRef.current) listRef.current.scrollTop = 0
      }
      const previous = historyRef.current
      const same = previous.key === key
      const page = await readPage(0, filter)
      if (!isCurrent()) return
      if (page === null) { setPageError('refresh'); return }
      if (!acceptPage(page)) return
      const commits = [...page.commits]
      let exhausted = page.commits.length === 0 && page.total <= 0
      if (page.commits.length === 0 && page.total > 0) { setPageError('refresh'); return }
      // Offsets beyond page one are reusable only if the first page's order and
      // the total agree. Otherwise rebuild the loaded depth before publishing,
      // without joining rows from two different offsets.
      const samePrefix = same && rebuildNeeded.current !== key && revisionAtRead === previous.revision && page.total === previous.total
        && page.commits.length === previous.firstPageLength
        && page.commits.every((commit, i) => commit.hash === previous.commits[i]?.hash)
      if (samePrefix) {
        exhausted ||= previous.exhausted === true
        for (let i = page.commits.length; i < previous.commits.length; i++) commits.push(previous.commits[i]!)
      }
      const rawTopology = page.topology === undefined ? undefined : new Map<string, GitGraphNode>()
      const rememberTopology = (nodes: readonly GitGraphNode[] | undefined): void => {
        if (rawTopology === undefined || nodes === undefined) return
        for (const node of nodes) { rawTopology.delete(node.hash); rawTopology.set(node.hash, node) }
        while (rawTopology.size > HIDDEN_TOPOLOGY_CAP) {
          const oldest = rawTopology.keys().next()
          if (oldest.done === true) break
          rawTopology.delete(oldest.value)
        }
      }
      rememberTopology(page.topology)
      if (same && !samePrefix) {
        const depth = page.total < 0 ? previous.commits.length : Math.min(page.total, previous.commits.length)
        const seen = new Set(commits.map((commit) => commit.hash))
        while (commits.length > 0 && commits.length < depth) {
          if (!canContinue()) return
          const older = await readPage(commits.length, filter)
          if (!isCurrent()) return
          if (older === null) { setPageError('refresh'); return }
          if (!acceptPage(older)) return
          if (older.total !== page.total) { setPageError('refresh'); return }
          if (older.commits.length === 0) {
            if (page.total >= 0) { setPageError('refresh'); return }
            exhausted = true
            break
          }
          if (older.commits.some((commit) => seen.has(commit.hash))) { setPageError('refresh'); return }
          for (const commit of older.commits) seen.add(commit.hash)
          commits.push(...older.commits)
          rememberTopology(older.topology)
        }
      }
      const topology = mergeTopology(samePrefix ? previous.topology : undefined, rawTopology === undefined ? undefined : [...rawTopology.values()], commits)
      publish({ key, commits, firstPageLength: page.commits.length, exhausted, revision: revisionAtRead, topology, total: page.total, appliedFilter: filter })
      rebuildNeeded.current = null
      const more = !exhausted && (page.total < 0 || commits.length < page.total)
      if (!more && appendFailed.current === key) appendFailed.current = null
      setPageError(appendFailed.current === key ? 'append' : null)
      // A scroll during refresh owns one turn before a newer tick can start
      // another refresh. Failed or hidden replacements don't consume it.
      if (pendingAppend.current === key && canContinue() && more) {
        pendingAppend.current = null
        await append(true)
      }
    })().catch(() => { if (isCurrent()) setPageError('refresh') }).finally(() => {
      if (flight.current?.promise === job) {
        flight.current = null
        if (pendingAppend.current === key) pendingAppend.current = null
        if (isCurrent()) setShowLoading(false)
      }
    })
    flight.current = { key, kind: 'refresh', promise: job }
    await job
  }, () => { setShowLoading(false); setPageError('refresh') })

  useEffect(() => {
    if (!visible) return
    let current = true
    // The visible-request hook joins work already in flight. If a newer tick
    // arrived after its read started, follow with one coalesced catch-up read.
    void refresh().then(() => {
      if (current && startedRefresh.current !== desiredRefresh) void refresh()
    })
    return () => { current = false }
  }, [visible, refresh, desiredRefresh])

  const hasMore = !history.exhausted && !pathSearchUnsupported && (total < 0 || commits.length < total)
  const canLoadMore = visible && hasMore && history.key === key && pageError !== 'refresh'
  const append = (afterRefresh = false, explicit = false): Promise<void> => {
    if ((!afterRefresh && !canLoadMore) || target.generation !== generation || !target.visible || !pageVisibility.isVisible()
      || !target.alive || refusedKey.current === key) return Promise.resolve()
    // A scroll effect can still hold the previous render's pageError after
    // the request settles. Stop it before it can replace the failure with a
    // second loading state; only an explicit retry can bypass this latch.
    if (!afterRefresh && ((!explicit && appendFailed.current === key) || rebuildNeeded.current === key)) return Promise.resolve()
    const active = flight.current
    if (!afterRefresh && active?.key === key) {
      if (active.kind === 'refresh') pendingAppend.current = key
      return Promise.resolve()
    }
    const previous = historyRef.current
    if (previous.key !== key || previous.exhausted === true || (previous.total >= 0 && previous.commits.length >= previous.total)) return Promise.resolve()
    setShowLoading(true)
    const lifetime = target.lifetime
    const isCurrent = (): boolean => target.alive && target.lifetime === lifetime && target.generation === generation
    const fail = (error: 'refresh' | 'append'): void => {
      if (pendingAppend.current === key) pendingAppend.current = null
      if (error === 'append') appendFailed.current = key
      setPageError(error)
    }
    const job: Promise<void> = (async () => {
      const page = await readPage(previous.commits.length, filter)
      if (!isCurrent()) return
      if (page === null) { fail('append'); return }
      if (!acceptPage(page)) { if (pendingAppend.current === key) pendingAppend.current = null; return }
      // A live history can move underneath an offset. Never stamp a new count
      // over an old prefix, or append a duplicate row after an insertion.
      const loaded = new Set(previous.commits.map((commit) => commit.hash))
      if ((previous.total >= 0 && page.total >= 0 && page.total !== previous.total)
        || page.commits.some((commit) => loaded.has(commit.hash))) {
        rebuildNeeded.current = key
        fail('refresh')
        return
      }
      const commits = [...previous.commits, ...page.commits]
      if (page.commits.length === 0 && page.total > commits.length) { fail('append'); return }
      publish({ ...previous, commits, topology: mergeTopology(previous.topology, page.topology, commits),
        exhausted: page.commits.length === 0, total: page.total })
      if (appendFailed.current === key) appendFailed.current = null
      setPageError(null)
    })().catch(() => { if (isCurrent()) fail('append') }).finally(() => {
      if (flight.current?.promise === job) { if (isCurrent()) setShowLoading(false); flight.current = null }
    })
    flight.current = { key, kind: 'append', promise: job }
    return job
  }
  const loadMore = (): void => { if (pageError === null) void append() }
  const retry = (): Promise<void> => {
    if (pathSearchUnsupported || refusedKey.current === key || target.generation !== generation || !target.visible
      || !pageVisibility.isVisible() || !target.alive) return Promise.resolve()
    if (pageError === 'append' && canLoadMore) {
      const pending = append(false, true)
      if (pendingAppend.current === key) setShowLoading(true)
      return pending
    }
    const pending = refresh()
    if (flight.current?.key === key && flight.current.kind === 'refresh') setShowLoading(true)
    return pending
  }

  const visibleError = pathSearchUnsupported ? null : pageError
  return { commits, topology, appliedFilter, total, showLoading, pageError: visibleError,
    pathSearchSupport, pathSearchUnsupported, hasMore, hasOlderPages: commits.length > history.firstPageLength,
    canLoadMore, listRef, loadMore, retry }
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
