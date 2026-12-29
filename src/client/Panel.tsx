/**
 * Main Git panel shell: Overview / Changes / Files over the conversation.view
 * slot, three sub-tabs in every layout (the browser alone for a cwd with no
 * checkout). Snapshot state chooses the initial tab unless the input-bar pill
 * supplied a one-shot focus request.
 *
 * The repository list has no page of its own: it leads the surface that holds
 * the branch tree (and, outside compact, the changes column), both copies
 * sharing one collapse state owned here. The panel also owns the per-session
 * checkout pick, the file browser's root selector, and the switch between
 * checkouts.
 */
import { createElement as h, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { inertAttr } from './inert.js'
import type { JSX } from 'react'
import { SegmentedTabs, type SegmentedTab } from './ui/segmented.js'
import { StateDot } from './ui/state-dot.js'
import { writeClipboard } from './ui/clipboard.js'
import { gitPanelRemoteOf, hasSession, type ClientCtx } from './rpc.js'
import { useGitView, controllerFor } from './registry.js'
import { takeSubTab, subscribeSubTab, stashSubTab, recentSubTab, publishShownSubTab, clearShownSubTab, type SubTab } from './jump.js'
import { OverviewTab } from './OverviewTab.js'
import { ChangesTab } from './ChangesTab.js'
import { FilesTab } from './FilesTab.js'
import { autoPickRepo, filesRootRows, gitRepoForFilesRoot, listVerdict, repoChoices, repoChoicesWithBranch, repoListIncomplete, repoProbeFailed as listProbeFailed } from './repo-list.js'
import { CommitIcon, DiffIcon, FilesIcon } from './icons.js'
import { usePanelLayout } from './layout.js'
import { isCramped, panelMode, STACKED_TIGHT_BP } from './panel-fit.js'
import { hasConfigForms, writePanelConfigField } from './config-write.js'
import type { FontDelta, GitAction, GitRepoEntry, GitSnapshot } from './types.js'
import type { ActionReply } from './op-runner.js'
import type { RepoChoice } from './repo-list.js'
import type { GitKey } from './locales.js'
import { opErrorText, renderConfirmModal } from './ops-modals.js'
import { workspaceHintMessage } from './workspace-hint.js'
import { flowRepoContext } from './flow-repo.js'
import { discardUnsavedEdit, hasUnsavedEdit } from './edit-store.js'
import { NoticeBar } from './notice.js'
import { VersionBar } from './version-bar.js'
import { usePageVisibility } from './use-page-visibility.js'
import { clearFilesRootPin, filesRootPick, filesRootSelector, filesRootVersion, hasRepoPick, pickFilesRoot, knownFilesFollowConfig, resumeFilesRootFollow, selectedRepo, selectRepo, pinnedFilesRoot, subscribeRepoSelection, syncFilesFollowConfig, withRepo } from './repo-select.js'
import type { UseProjection } from './follow-checkout.js'
import { useSessionCheckouts } from './use-session-checkouts.js'
import { PanelMenuContext } from './menu-context.js'
import { PanelRootContext } from './panel-root.js'
import { usePanelMenu } from './use-panel-menu.js'
import { useMenuActive } from './use-menu-active.js'
import { TipSuppressedContext } from './tip-context.js'
import { contextMenusOf } from './menu-register.js'
import { insertSessionQuote, quoteAvailable, sessionDraft } from './quote.js'
import { menuSampleOf } from './menu-sample.js'
import { conversationLayout } from './conversation-layout.js'
import { openReviewView, reviewViewAvailable, workingDirectorySource, type ReviewSample } from './review-view.js'
import type { ReviewHost } from './DiffReviewBar.js'
import { nextReviewIndex } from './review-quote.js'
import { CompareHost, type CompareRequest } from './compare-host.js'
import { compareApplies } from './compare-refs.js'
import { runRemoteFetch } from './fetch-report.js'
import type { OverviewMenuCommands, OverviewMenuFacts } from './overview-menu.js'
import type { ChangesMenuCommands, ChangesMenuFacts } from './changes-menu.js'
import type { ReposMenuCommands, ReposMenuFacts } from './repos-menu.js'
import { MENU_KIND } from './menu-owners.js'
import type { TreeTargetValue } from './menu-owners.js'
import type { UseContextMenu } from './menu-types.js'
import type { MenuSource } from './menu-types.js'

const EMPTY_REPOS: readonly GitRepoEntry[] = []

/** No overview mounted: the branch/commit entries cannot act, and the owner is
 * only reachable from rows that overview renders. */
const EMPTY_OVERVIEW_COMMANDS: OverviewMenuCommands = {
  switchBranch: () => {},
  filterRef: () => {},
  openTagCreate: () => {},
  pushTag: () => {},
  openBranchDelete: () => {},
  openRemoteBranchDelete: () => {},
  openBranchCreate: () => {},
  openBranchMerge: () => {},
  openFlowStart: () => {},
  openFlowFinish: () => {},
  openFlowIntegrate: () => {},
  openCherryPick: () => {},
  openRevert: () => {},
  openReset: () => {},
  openCheckout: () => {},
  quote: () => {},
}

/** No changes tab mounted: its rows do not exist, so nothing can reach these. */
const EMPTY_CHANGES_COMMANDS: ChangesMenuCommands = {
  openDiff: () => {},
  stage: () => {},
  openDiscard: () => {},
  stashApply: () => {},
  stashPop: () => {},
  openStashDrop: () => {},
}

function coerceFontDelta(value: unknown): FontDelta {
  return value === -1 || value === 1 ? value : 0
}

/** Pre-migration localStorage key for the panel font step (removed from the
 * write path when fontDelta moved into the host config). */
const LEGACY_FONT_KEY = 'gp.panel.fontDelta'

interface PanelProps {
  readonly ctx: ClientCtx
  readonly sessionId?: string
  readonly t: (key: GitKey, params?: Record<string, string | number>) => string
  /** Where the panel is mounted. The sidebar has no composer under it, so the
   * conversation view's overlay mode and its reserved height do not apply. */
  readonly host?: 'conversation' | 'sidebar'
  /** Whether the mounting surface is currently on screen. The sidebar reports
   * its own tab's visibility, so a hidden tab starts no queries. */
  readonly visible?: boolean
  /** The slot's injected menu bindings (dsh ≥ 0.2.2-alpha.3); absent on older
   * hosts, where rows keep the native context menu. */
  readonly useContextMenu?: UseContextMenu
  /** The slot's standard projection hook. Absent on older hosts: the panel
   * then never follows the session's working directory (manual switching). */
  readonly useProjection?: UseProjection
}

export function Panel({ ctx, sessionId, t, host = 'conversation', visible, useContextMenu, useProjection }: PanelProps): JSX.Element {
  const pageVisible = usePageVisibility()
  const [fontPending, setFontPending] = useState<FontDelta | null>(null)
  // Monotonic token for the latest font write: a slow host set for an older
  // click must not clear (or race) a newer pending step.
  const fontWriteGen = useRef(0)
  // The leaving sub-tab is restored in the initializer, not in an effect: an
  // effect lands after the first paint, so a return to the panel showed
  // `tabs[0]` for one frame before jumping to the page the user left.
  const [selection, setSelection] = useState<{ sessionId: string; tab: SubTab } | null>(() => {
    if (sessionId === undefined) return null
    const recent = recentSubTab(sessionId)
    return recent === null ? null : { sessionId, tab: recent }
  })
  const [rootEl, setRootEl] = useState<HTMLElement | null>(null)
  // Compact layout kicks in on a narrow panel (phone / squeezed split): the
  // three-column tabs collapse to single-column drill-in. Width-driven, so it
  // recovers the full layout as soon as the panel widens.
  const layout = usePanelLayout(rootEl)
  // The mode folds the width/height facts with the mount point: a tall narrow
  // right sidebar stacks its panes (PC height, no drilling), while phones and
  // squeezed conversation columns drill exactly as before (panel-fit.ts).
  const mode = panelMode(layout, host)
  const compact = mode === 'compact'
  const stacked = mode === 'stacked'
  // A sidebar dragged to its minimum cannot host the full tab labels plus the
  // font stepper; it drops to the phone's treatment instead (short labels,
  // stepper hidden). Below the threshold the row reads crushed, not merely
  // clipped — flex absorbs the width without any overflow to detect.
  const stackedTight = stacked && layout.width > 0 && layout.width <= STACKED_TIGHT_BP
  const shortLabels = compact || stackedTight
  // Narrow AND short is the only case that trades content away for room (the
  // commit editor's fold, the change timestamps): a big screen whose column a
  // sidebar narrowed keeps them, because it has the height to spare.
  const cramped = isCramped(layout)
  const view = useGitView(sessionId)
  const remote = gitPanelRemoteOf(ctx)
  const repo = useSyncExternalStore(
    subscribeRepoSelection,
    () => (sessionId === undefined ? '' : selectedRepo(sessionId)),
  )
  // Monotonic scope token for asynchronous action replies. A→B→A must count
  // as two switches even though the final selector equals the starting one.
  const actionScopeRef = useRef({ key: `${sessionId ?? ''}\u0000${repo}`, version: 0 })
  const actionScopeKey = `${sessionId ?? ''}\u0000${repo}`
  if (actionScopeRef.current.key !== actionScopeKey) {
    actionScopeRef.current = { key: actionScopeKey, version: actionScopeRef.current.version + 1 }
  }
  // The font stepper writes through the settings form; without it the control
  // would silently no-op, so it is not rendered at all.
  const fontWritable = hasConfigForms(ctx)
  // git not installed degrades to the file browser too; inside a repo we add a
  // notice, outside one it is a silent fallback (same as not-a-git-repo).
  const gitUnavailable = view.state === 'error' && view.error.code === 'git-unavailable'
  const filesOnly = view.state === 'error' && (view.error.code === 'not-a-git-repo' || view.error.code === 'git-unavailable')
  // The absolute directory the browser is rooted at, for the Files status bar.
  // Only the failure carries it (the snapshot is null in the degrade); an
  // older host that omits the field degrades to a bar without a path rather
  // than a fabricated one.
  const browsePath = view.state === 'error' ? view.error.cwd : undefined
  const gitMissingInRepo = gitUnavailable && view.state === 'error' && view.error.isGitRepo === true
  // Wait for the snapshot before mounting any git-backed pane. An explicit pill
  // jump takes priority; switching sessions resets the one-shot default.
  const pickedTab = selection !== null && selection.sessionId === sessionId ? selection.tab : null
  // A cwd that is not a checkout has a single page — the browser — with no
  // repository menu of its own; every selection lands there.
  const activeTab: SubTab | null = filesOnly ? 'files' : pickedTab
  // A repository switch keeps the previous sample on screen while the new one
  // is in flight; this flag drives the dimmer and the tab-bar badge.
  const repoSwitching = hasSession(sessionId) && (view.state === 'ready' || view.state === 'error')
    && controllerFor(sessionId).sampledRepo() !== repo
  const visited = useRef<{ sessionId?: string; tabs: Set<SubTab> }>({ tabs: new Set() })
  if (visited.current.sessionId !== sessionId) visited.current = { sessionId, tabs: new Set() }
  if (activeTab !== null) visited.current.tabs.add(activeTab)
  // The stored pick counts as a visit even while the browser overrides it: a
  // pick that lands on a checkout must find its page mounted once the new
  // sample arrives, not a placeholder counting as "never opened".
  if (pickedTab !== null) visited.current.tabs.add(pickedTab)
  const filesVisited = visited.current.tabs.has('files')

  useEffect(() => {
    if (!hasSession(sessionId)) return
    if (filesOnly) {
      // The browser is the only page here, so a pick of any other tab still
      // lands on it. A switch in flight is the exception: the pick may land on
      // a checkout, and its target tab must survive until the new sample says
      // whether it exists.
      if (selection?.sessionId === sessionId && selection.tab === 'files') return
      if (repoSwitching) return
      setSelection({ sessionId, tab: 'files' })
      return
    }
    // A pending pill jump outranks both the restored pick and the stored
    // selection: it is an explicit request, consumed once per mount.
    const pending = takeSubTab(sessionId)
    if (pending !== null) { setSelection({ sessionId, tab: pending }); return }
    if (selection?.sessionId === sessionId) return
    // A quick return (within the sticky window) restores the last sub-tab
    // instead of recomputing the default entry; an explicit pill jump above
    // still wins.
    const recent = recentSubTab(sessionId)
    if (recent !== null) { setSelection({ sessionId, tab: recent }); return }
    if (view.state === 'ready') setSelection({ sessionId, tab: view.snapshot.dirty ? 'changes' : 'overview' })
  }, [sessionId, view, filesOnly, repoSwitching, selection?.sessionId, selection?.tab])

  // While mounted, receive pill jumps live (a click when the panel is already
  // visible must still switch sub-tabs, not sit in the pending map).
  useEffect(() => {
    if (!hasSession(sessionId)) return
    return subscribeSubTab(sessionId, (requested) => setSelection({ sessionId, tab: requested }))
  }, [sessionId])

  // Publish the page on screen so the input-bar marker's text appearances show
  // the matching glyph (branch for the git pages, repository for the browser).
  // The owner is the mount surface, not this instance: a tab switch unmounts
  // and remounts the panel, and a fresh instance must not take the marker back
  // onto whatever page it opened on (`jump.ts` explains the store's semantics).
  // A page nobody can see must not decide the glyph either: the sidebar keeps
  // its pages mounted while collapsed, and such a page can still switch on its
  // own (a non-checkout cwd drops straight to the file browser), which would
  // otherwise repaint the marker of the panel the user is looking at.
  const tabVisible = visible !== false
  useEffect(() => {
    if (!hasSession(sessionId) || activeTab === null || !tabVisible) return undefined
    publishShownSubTab(sessionId, host, activeTab)
    return () => { clearShownSubTab(sessionId, host) }
  }, [sessionId, activeTab, tabVisible, host])

  // Stash the sub-tab the panel is leaving on so a quick return restores it.
  // A ref carries the latest value into the unmount-only cleanup.
  const leavingRef = useRef<{ sessionId?: string; tab: SubTab | null }>({ tab: null })
  leavingRef.current = { sessionId, tab: activeTab }
  useEffect(() => () => {
    const { sessionId: sid, tab } = leavingRef.current
    if (sid !== undefined && tab !== null) stashSubTab(sid, tab)
  }, [])

  // Visible leaf tabs subscribe to query ticks and the restore gate themselves;
  // a same-fingerprint catch-up must not require a Panel business notification.
  // In the sidebar the mount is only on screen while its tab is selected, so the
  // host's own visibility gates the queries too.
  const queryVisible = pageVisible && hasSession(sessionId) && visible !== false

  // Work-tree generation: bumped whenever the *contents* of the work tree are
  // replaced wholesale — a branch switch, or a switch that stashed the local
  // changes first (which removes files even when the checkout then fails). The
  // Files tab keeps a per-session directory cache that would otherwise serve
  // the previous branch's tree for up to a minute; this tells it to drop it.
  const [worktreeGen, setWorktreeGen] = useState(0)
  // The git-not-installed banner can be dismissed for this mount.
  const [gitNoticeClosed, setGitNoticeClosed] = useState(false)
  // The outage banner has its own latch: dismissal lives exactly as long as
  // the outage (a recovered view resets it, so the next outage announces
  // itself), and closing it must not silence the unrelated git-missing banner.
  const [staleNoticeClosed, setStaleNoticeClosed] = useState(false)
  useEffect(() => {
    if (view.state !== 'ready' || view.stale !== true) setStaleNoticeClosed(false)
  }, [view])
  // A repository switch that would move the file browser away from an unsaved
  // edit waits here for the user's answer.
  const [pendingLeave, setPendingLeave] = useState<{ readonly sessionId: string; readonly repo: string; readonly next: string } | null>(null)

  // One discovery result per session, even with the pill and both panel seats
  // mounted. The visible pill keeps following when this panel is absent.
  // Two readings of the same list: `listAuthoritative` is the evidence question
  // (may a repair or a follow trust these rows), while `listAvailable` is the
  // display question (are there rows to show). A scan in flight makes the rows
  // non-authoritative without taking the switcher and the root dropdown away.
  const { list: checkoutList, ready: listAuthoritative, working: checkoutWorking, refetch: refetchRepos } = useSessionCheckouts(sessionId, queryVisible, useProjection)
  const listAvailable = checkoutList !== null
  const repos = checkoutList?.repos ?? EMPTY_REPOS
  const repoProbeFailed = listProbeFailed(checkoutList)
  const worktreesFailed = checkoutList?.worktrees === 'failed'
  const repoWorkspace = checkoutList?.codeWorkspace
  const repoCwd = checkoutList?.cwd || null
  const [repoWorkspaceEnabling, setRepoWorkspaceEnabling] = useState(false)
  const [repoWorkspaceFailed, setRepoWorkspaceFailed] = useState(false)
  // The list block's collapsed state belongs to the panel, not the overview, so
  // it survives navigating between panes. It boots collapsed.
  const [reposCollapsed, setReposCollapsed] = useState(true)
  // The repository search (issue #161) lives here for the same reason: both
  // docked copies read one value, so switching panes keeps the query. It is a
  // display filter only — it never reaches the host.
  const [repoQuery, setRepoQuery] = useState('')
  // Folding the block ends the search: a query would otherwise reappear on the
  // next expand, filtering rows the user never typed this session.
  useEffect(() => {
    if (reposCollapsed) setRepoQuery('')
  }, [reposCollapsed])
  // File-root picks live in the same store and are broadcast the same way: a
  // repair or a config flip one panel applies re-renders the other copy too.
  useSyncExternalStore(subscribeRepoSelection, filesRootVersion)
  useEffect(() => {
    setRepoWorkspaceEnabling(false)
    setRepoWorkspaceFailed(false)
    // A new session's list is not the old one's: a surviving query would
    // filter rows the user never asked about here.
    setRepoQuery('')
  }, [sessionId])
  // A confirmation belongs to the exact session + checkout selection that
  // opened it. If either moves (including another panel changing the pick),
  // the prompt closes instead of letting its confirmation act on the new one.
  useEffect(() => {
    setPendingLeave((current) => current !== null && (current.sessionId !== sessionId || current.repo !== repo) ? null : current)
  }, [sessionId, repo])
  // The body goes inert for the switch (the sample on screen belongs to the
  // previous checkout while every write is already tagged with the next one),
  // which drops focus to the document; hand it back to the control that held
  // it once the body is live again. Only a control focused at the *end* of the
  // panel's own focus counts: a target the user left long before (a click on the
  // page background, a dialog, the composer) is forgotten, or a follow the user
  // did not start would grab the keyboard.
  const switchFocus = useRef<HTMLElement | null>(null)
  // Read by the blur handler, which runs after the inert commit has already
  // dropped the focus: that blur belongs to the switch and must keep the target.
  const switchingRef = useRef(false)
  switchingRef.current = repoSwitching
  useLayoutEffect(() => {
    if (repoSwitching) return
    const el = switchFocus.current
    switchFocus.current = null
    // A hidden panel (the sidebar copy of another session) is not a place to
    // put the keyboard: its visible sibling restores instead.
    if (el === null || !el.isConnected || visible === false) return
    if (document.activeElement !== null && document.activeElement !== document.body) return
    el.focus({ preventScroll: true })
  }, [repoSwitching, visible])
  // Every repository-scoped call of the panes and of the write path goes
  // through this face: the tabs stay unaware of the selection.
  const repoRemote = useMemo(() => withRepo(remote, repo), [remote, repo])
  // Shared checkout lifecycle aligns the controller in the selection event,
  // so requests never tag a new selector with the previous checkout's sample.
  const switchRepo = (next: string, options: { readonly persist?: boolean; readonly intent?: boolean } = {}): boolean => {
    if (!hasSession(sessionId) || next === repo) return false
    selectRepo(sessionId, next, { persist: options.persist !== false, intent: options.intent !== false })
    return true
  }

  const chooseRepo = (next: string, persist = true): void => {
    // A pick this panel makes on its own (`persist: false`: the files-only
    // default pick) is not intent, so it must not release a follow the way a
    // click on a row does.
    if (!hasSession(sessionId) || !switchRepo(next, { persist, intent: persist })) return
    // By default a pick leaves the block open: the rows stay where the pointer
    // left them, so switching again is one click. `collapseReposOnPick` folds it
    // instead, handing the column back to the branch tree. Both docked copies
    // share that state; a repeat pick of the current checkout returns above and
    // leaves the block alone.
    if (collapseOnPick) setReposCollapsed(true)
    // The pick comes from the list on the page in front — the overview's
    // branch surface (column, band, drawer or sheet) or the changes column — so
    // that page stays put; an entry that no longer resolves is the fall-through
    // to the browser.
    const target = repos.find((entry) => entry.path === next)
    const stay: SubTab = activeTab === 'changes' ? 'changes' : 'overview'
    setSelection({ sessionId, tab: target !== undefined ? stay : 'files' })
  }

  // Whether a pick folds the repository list rides the snapshot too, sticky at
  // the last ready answer; an older host omits it → off, the list stays open.
  const collapseOnPickRef = useRef(false)
  if (view.state === 'ready') collapseOnPickRef.current = view.snapshot.collapseReposOnPick ?? false
  const collapseOnPick = collapseOnPickRef.current

  // The browser's follow switch rides the snapshot the same way, sticky at the
  // last ready answer (a view dip must not flip it); an older host omits the
  // field → off, the browser parks at the project root by default. It is only
  // the default: a session can override it either way from the root dropdown.
  // Before this panel's first ready sample it borrows the value another panel
  // already read: the config is host-wide.
  const filesFollowRef = useRef<boolean | null>(null)
  if (view.state === 'ready') filesFollowRef.current = view.snapshot.filesFollowRepo ?? false
  const filesFollow = filesFollowRef.current ?? knownFilesFollowConfig() ?? false
  // A config flip re-arms the default for every session: overrides belong to
  // the setting that was in force when they were made. The detection lives in
  // the module store, keyed on sample age, so a cold mount or a second panel
  // instance reading the value for the first time is not mistaken for a flip.
  // The store broadcasts any override it drops.
  const readyFollow = view.state === 'ready' ? view.snapshot.filesFollowRepo ?? false : null
  const readyAt = view.state === 'ready' ? view.snapshot.checkedAt : null
  useEffect(() => {
    if (readyFollow === null || readyAt === null) return
    syncFilesFollowConfig(readyFollow, readyAt)
  }, [readyFollow, readyAt])
  // The browser runs under its own selector — an explicit root pick → the
  // follow opt-in → the config default (off: the project root, on: the
  // repository the panel follows). FilesTab uses the selector directly, so
  // switching Git repositories while Files stays at the project root keeps
  // its tree intact.
  const filesSelector = sessionId === undefined ? '' : filesRootSelector(sessionId, filesFollow)
  const filesRemote = useMemo(() => withRepo(remote, filesSelector), [remote, filesSelector])
  // The edit switch is host-wide config riding the sample, sticky at the last
  // ready answer like the follow switch; an older host omits it → on (the
  // host still decides per read whether a file is editable).
  const allowEditRef = useRef(true)
  if (view.state === 'ready') allowEditRef.current = view.snapshot.allowFileEdit ?? true
  const allowFileEdit = allowEditRef.current
  // The package-folding switch is host-wide config riding the same sample;
  // sticky so a repository switch does not briefly flip the browser's shape.
  // An older host omits it → on, and the request flag is then ignored there.
  const compactPackagesRef = useRef(true)
  if (view.state === 'ready') compactPackagesRef.current = view.snapshot.compactPackages ?? true
  const compactPackages = compactPackagesRef.current
  // Blame needs a host that answers the query and the plugin setting on. An
  // older host declares neither: the browser then offers nothing, instead of
  // sending a query kind that host would reject.
  const blameRef = useRef(false)
  if (view.state === 'ready') blameRef.current = view.snapshot.capabilities?.blame === true && view.snapshot.filesBlame === true
  const blame = blameRef.current
  // A root pick is a directory switch, and Git follows every directory switch:
  // a root that is a checkout moves the overview and changes with it (the
  // browser stays in front). The reverse is the follow setting's call.
  const applyFilesRootPick = (selector: string | null): void => {
    if (sessionId === undefined) return
    if (selector === null) resumeFilesRootFollow(sessionId)
    else pickFilesRoot(sessionId, selector)
    const gitTarget = gitRepoForFilesRoot(selector, repos)
    if (gitTarget !== null) switchRepo(gitTarget)
  }

  // The browser's own pin gets the same repair: a pinned checkout that left the
  // list (probe switched off, directory gone) or can no longer be chosen
  // returns the session to the config default — otherwise the address and its
  // dropdown would vanish with the root while the tree stayed on the old one.
  const pinnedRoot = sessionId === undefined ? undefined : pinnedFilesRoot(sessionId)
  // "There may be more rows" is the question here, not "did the probe fail": a
  // list cut at the worktree row ceiling still names the checkouts it carries,
  // so a pin it does not mention is not proof the directory is gone. The gate is
  // the same one `checkout-controller` uses for the repository pick (ADR-0038).
  const listIncomplete = repoListIncomplete(checkoutList)
  useEffect(() => {
    if (!listAuthoritative || listIncomplete || sessionId === undefined || pinnedRoot === undefined) return
    const verdict = listVerdict(repos, pinnedRoot)
    if (verdict === 'keep') return
    clearFilesRootPin(sessionId, { forget: verdict === 'forget' })
  }, [listAuthoritative, listIncomplete, repos, pinnedRoot, sessionId])

  const onAction = async (action: GitAction): Promise<ActionReply> => {
    if (!hasSession(sessionId)) return { ok: false, error: t('error.noCwd') }
    // The selection can move while the write is in flight; the reply carries a
    // snapshot of the work tree it started in. Handing that to a controller
    // that already switched repositories would both paint the old tree and
    // bump the generation, discarding the refresh the switch had started.
    const startedRepo = repo
    const startedScope = actionScopeRef.current.version
    const worktreeStart = action.kind === 'flow-start' && action.worktree === true
    const result = await repoRemote.run({ sessionId, action })
    // A worktree start adds a checkout and the host already dropped its
    // certification cache: the list is what stands between that checkout and the
    // switcher. Re-read it whether or not the reply reported success — a
    // `flow-partial` (the checkout exists, the publish did not land) would
    // otherwise leave a row nobody can see, and the retry would hit the branch
    // that is already there. It starts before the selection changes on purpose:
    // the read being in flight is what makes the repair keep the pick instead of
    // judging it against rows that predate the checkout (ADR-0038).
    if (worktreeStart) refetchRepos()
    const controller = controllerFor(sessionId)
    const scopeChanged = actionScopeRef.current.version !== startedScope
    if (result.ok) {
      // An isolated tag push only changes the remote; there is no sample to publish.
      if (result.kind === 'tag-pushed') {
        return { ok: true, ...(scopeChanged || controller.getRepo() !== startedRepo ? { switched: true as const } : {}) }
      }
      // Land the panel on the checkout the request created — that is the
      // workspace the user asked for (ADR-0035).
      const created = worktreeStart ? result.createdCheckout : undefined
      const switchedTo = created?.selector
      if (switchedTo !== undefined) switchRepo(switchedTo, { persist: true, intent: true })
      if (scopeChanged || controller.getRepo() !== startedRepo) {
        // The switch above (or a manual one) already owns the refresh: `setRepo`
        // starts it, so asking again here would only add a round-trip.
        if (switchedTo === undefined) void controller.refresh()
        return { ok: true, switched: true }
      }
      // The run already returned a fresh snapshot; feed it to the controller
      // instead of triggering another git round-trip. It also rides back to the
      // caller: the diverged sync chains its push on the post-merge counts, and
      // a failure after the merge must not leave the bar showing the old ones.
      controller.accept(result.snapshot)
      if (action.kind === 'branch-checkout') setWorktreeGen((n) => n + 1)
      return { ok: true, snapshot: result.snapshot }
    }
    // A nonzero result can still alter the work tree or refs (e.g. a stash pop
    // conflicts, or a push advances the branch but a tag is rejected).
    if (action.kind === 'branch-checkout' && action.stashMessage !== undefined) setWorktreeGen((n) => n + 1)
    // Only this checkout can have changed: keep the other checkouts' remembered
    // samples replayable (that is what makes switching back instant).
    if (controller.getRepo() === startedRepo) void controller.refreshRepo()
    return {
      ok: false,
      error: opErrorText(result.error.code, result.error.message, t),
      errorCode: result.error.code,
      ...(scopeChanged || controller.getRepo() !== startedRepo ? { switched: true as const } : {}),
    }
  }

  const adjustFont = (delta: FontDelta): void => {
    if (delta === fontDelta) return
    const gen = ++fontWriteGen.current
    setFontPending(delta)
    void writePanelConfigField(ctx, 'fontDelta', delta).then((ok) => {
      // Ignore a write that lost the race to a newer click. A failed write
      // drops the optimistic step; a successful one keeps it until the
      // resynced snapshot catches up (effect below).
      if (fontWriteGen.current !== gen) return
      if (!ok) setFontPending(null)
    })
  }

  // Font step lives in the host config and rides every snapshot; a pending
  // write shows optimistically until the resync lands.
  const snapFont = view.state === 'ready' ? coerceFontDelta(view.snapshot.fontDelta) : 0
  const fontDelta = fontPending ?? snapFont
  useEffect(() => {
    if (fontPending !== null && snapFont === fontPending) setFontPending(null)
  }, [snapFont, fontPending])

  // One-shot bootstrap: a pre-migration localStorage step is written into the
  // host config (only while the config still reads the default) and the key is
  // dropped so a later reset is not resurrected from storage.
  const fontMigrated = useRef(false)
  useEffect(() => {
    if (fontMigrated.current || view.state !== 'ready' || snapFont !== 0) return
    if (typeof localStorage === 'undefined') return
    const raw = localStorage.getItem(LEGACY_FONT_KEY)
    if (raw === null) return
    const legacy = coerceFontDelta(Number(raw))
    localStorage.removeItem(LEGACY_FONT_KEY)
    if (legacy === 0) return
    fontMigrated.current = true
    void writePanelConfigField(ctx, 'fontDelta', legacy)
  }, [ctx, view, snapFont])

  // Wide keeps the long labels; compact (phone / squeezed) and a minimum-width
  // stacked sidebar show the short pair so the three cells still read as words
  // next to the trailing controls.
  const tabLabelKeys: Record<SubTab, { full: GitKey; short: GitKey }> = {
    overview: { full: 'tab.overview', short: 'tab.overviewShort' },
    changes: { full: 'tab.changes', short: 'tab.changesShort' },
    files: { full: 'tab.files', short: 'tab.filesShort' },
  }
  const tabIcons: Record<SubTab, JSX.Element> = {
    overview: h(CommitIcon, { size: 14 }),
    changes: h(DiffIcon, { size: 14 }),
    files: h(FilesIcon, { size: 14 }),
  }
  // Derived once per list: the search filter and the row slider both key off
  // this array, and a fresh one on every render would re-run both for a panel
  // re-render that did not touch the workspace.
  const repoList = useMemo(() => repoChoices(repos), [repos])
  // A scan answers the list; a write answers only a snapshot. A branch checkout
  // therefore leaves the checked row's `branch` on the branch it left, while
  // the snapshot already names the new one — and the label, collapsed head and
  // search haystack read that field. Write the live sample onto the row it was
  // taken in before anything derives from the list; a panel mid-switch still
  // holds the previous checkout's sample, so it opts out.
  const liveRoot = view.state === 'ready' && !repoSwitching ? view.snapshot.root : null
  const liveBranch = view.state === 'ready' && !repoSwitching ? view.snapshot.branch : null
  const repoRows = useMemo(
    () => repoChoicesWithBranch(repoList, liveRoot, liveBranch),
    [repoList, liveRoot, liveBranch],
  )
  // A list below two rows is no chooser at all: the block renders nothing, and
  // a query left behind in the panel would come back filtering rows the user
  // never typed it against the moment a worktree reappears.
  useEffect(() => {
    if (repoRows.length < 2) setRepoQuery('')
  }, [repoRows.length])
  // The browser's displayed root follows its own selector, not the sample: the
  // project root (the cwd's own checkout when it has one, else the scan's cwd),
  // a picked checkout's listed root, the snapshot's realpath for the followed
  // one. A sample of the same selector is authoritative — it answers even
  // before the list does (or when the host cannot answer it at all); the rest
  // resolves from the list, the error's cwd, or stays hidden.
  const projectRoot = repoRows.find((c) => c.path === '')?.root ?? repoCwd ?? browsePath ?? null
  // Mid-switch the sample on screen is still the previous checkout's, so the
  // root comes off the list until the new one lands.
  const filesRoot = filesSelector === repo && view.state === 'ready' && !repoSwitching
    ? view.snapshot.root
    : filesSelector === ''
      ? projectRoot ?? (repo === '' && view.state === 'ready' ? view.snapshot.root : null)
      : repoRows.find((c) => c.path === filesSelector)?.root ?? null

  // ── context menus ─────────────────────────────────────────────────────
  // Rows publish their menu through the panel's facade (use-panel-menu.ts):
  // the captured target carries this instance's id, so an action runs against
  // the copy that raised the gesture, and the browse root is read when the
  // gesture happens rather than when the row rendered.
  const filesRootRef = useRef<string | null>(null)
  filesRootRef.current = filesRoot
  // A Git group needs a checkout behind the browser's root. The snapshot is the
  // answer when the browser follows the panel's repository; otherwise the root
  // is a directory inside a checkout, which the file tree itself proves (its
  // entries carry ignore marks) but the snapshot does not. Until the panel can
  // tell, offering compare/history on paths git may not track would be a guess,
  // so the group waits for the same-root case.
  const viewRootIsGit = useRef(false)
  viewRootIsGit.current = !filesOnly && filesSelector === repo && view.state === 'ready'
  const capabilitiesRef = useRef<{ revDiff: boolean; pathHistory: boolean }>({ revDiff: false, pathHistory: false })
  if (view.state === 'ready') {
    capabilitiesRef.current = {
      revDiff: view.snapshot.capabilities?.revDiff === true,
      pathHistory: view.snapshot.capabilities?.pathHistory === true,
    }
  }
  const browseRootOf = useCallback((): string | null => filesRootRef.current, [])
  // The aligned sample the change rows were rendered from. A stale sample is
  // still this checkout's last good read: the rows on screen and their diff /
  // stage / discard actions must keep working while the transport is away. The
  // review entries, which open a file of a list the platform reads itself, ask
  // for `fresh` separately.
  const menuSample = useCallback(() => {
    if (!hasSession(sessionId)) return null
    const controller = controllerFor(sessionId)
    return menuSampleOf(controller.getSnapshot(), controller.sampledRepo(), selectedRepo(sessionId))
  }, [sessionId])
  const menuSnapshot = useCallback((): GitSnapshot | null => menuSample()?.snapshot ?? null, [menuSample])
  const reviewSample = useCallback((): ReviewSample | null => {
    const sample = menuSample()
    return sample === null ? null : { root: sample.snapshot.root, fresh: sample.fresh }
  }, [menuSample])
  // Quote to the composer; a composer that is not there falls back to the
  // clipboard so the gesture never drops the text on the floor.
  const quoteRun = useCallback((text: string): void => {
    if (!hasSession(sessionId)) return
    if (insertSessionQuote(ctx, sessionId, text)) return
    // The composer is gone (unmounted, another session took it, an old host):
    // keep the text and say where it went instead of failing silently. The
    // local `writeClipboard` (`ui/clipboard.ts`) covers the non-secure-origin
    // case that a bare `navigator.clipboard` does not.
    const menus = contextMenusOf(ctx)
    void writeClipboard(text).then((ok) => {
      menus?.notify(ok ? t('menu.quoteFailed') : t('menu.copyFailed'), false)
    })
  }, [ctx, sessionId, t])
  // Diff line comments (ADR-0039): offered only where a composer can take
  // them, so a gutter never invites a comment that has nowhere to go. The
  // repository root rides along because the panel may show a checkout other
  // than the session cwd.
  const reviewRoot = view.state === 'ready' ? view.snapshot.root : null
  const canReview = hasSession(sessionId) && quoteAvailable(ctx, sessionId)
  // Comments this panel put into each session's composer: the numbering
  // fallback for a composer whose draft cannot be read. Keyed by session, so a
  // repository switch (the same composer) keeps counting.
  const reviewAdded = useRef(new Map<string, number>())
  const reviewHost = useMemo((): ReviewHost | undefined => {
    if (!canReview || !hasSession(sessionId)) return undefined
    return {
      ...(reviewRoot === null ? {} : { repository: reviewRoot }),
      add: (text, summary) => {
        if (!insertSessionQuote(ctx, sessionId, text, summary)) return false
        reviewAdded.current.set(sessionId, (reviewAdded.current.get(sessionId) ?? 0) + 1)
        return true
      },
      nextIndex: () => nextReviewIndex(sessionDraft(ctx, sessionId), reviewAdded.current.get(sessionId) ?? 0),
    }
  }, [canReview, ctx, sessionId, reviewRoot])
  // Resolve the projection face once per session: the store's subscribe,
  // the menu's observe list and the review gate all read the same identity.
  const directorySource = useMemo(() => workingDirectorySource(ctx, sessionId), [ctx, sessionId])
  useSyncExternalStore(
    useCallback((listener: () => void) => directorySource?.subscribe(listener) ?? (() => {}), [directorySource]),
    useCallback(() => directorySource?.getSnapshot(), [directorySource]),
  )
  const reviewViewOn = reviewViewAvailable(ctx, sessionId, reviewSample(), directorySource)
  const openLocalReview = useCallback((path: string): void => {
    if (!hasSession(sessionId)) return
    if (!openReviewView(ctx, sessionId, path, reviewSample(), directorySource)) contextMenusOf(ctx)?.notify(t('diff.openReviewViewFailed'), false)
  }, [ctx, sessionId, t, reviewSample, directorySource])
  const menuSources = useCallback(
    (): readonly MenuSource[] => {
      if (!hasSession(sessionId)) return []
      return directorySource === undefined ? [controllerFor(sessionId)] : [controllerFor(sessionId), directorySource]
    },
    [sessionId, directorySource],
  )
  // The comparison flows and the file-history filter are menu outcomes: the
  // request lives here so the picker reuses this panel's remote (and therefore
  // its repository tag), while compare-host.tsx owns the picker and overlay.
  const [compare, setCompare] = useState<CompareRequest | null>(null)
  // A one-shot request, not a filter: the sequence makes a repeat of the same
  // path a new request, and `repo` scopes it to the checkout it was raised on.
  const [historyRequest, setHistoryRequest] = useState<{ path: string; seq: number; repo: string; sessionId: string } | null>(null)
  const historySeq = useRef(0)
  const openCompare = useCallback((mode: CompareRequest['mode'], value: TreeTargetValue): void => {
    if (!hasSession(sessionId)) return
    setCompare({ mode, path: value.path, repo, sessionId })
  }, [repo, sessionId])
  // A request names one path in one checkout of one session: a panel that has
  // since moved must not consume it.
  const historyRequestApplies = (request: { sessionId: string; repo: string }, liveSession: string | undefined, liveRepo: string): boolean =>
    request.sessionId === liveSession && request.repo === liveRepo
  const showHistory = useCallback((value: TreeTargetValue): void => {
    // The history filter replaces the page, so the overview must be the visible
    // sub-tab before the chip can mean anything.
    historySeq.current += 1
    if (!hasSession(sessionId)) return
    setHistoryRequest({ path: value.path, seq: historySeq.current, repo, sessionId })
    if (hasSession(sessionId)) setSelection({ sessionId, tab: 'overview' })
  }, [sessionId, repo])
  // A comparison names a path inside one checkout. Switching repository (or
  // session) under an open picker must close it: the picker would otherwise
  // re-query the new checkout with the old path and show a diff that belongs to
  // neither.
  // A commit the file browser's blame card sent the overview to: a one-shot
  // request like the file-history chip, scoped to the checkout the commit is in.
  const [commitRequest, setCommitRequest] = useState<{ commit: string; path?: string; seq: number; repo: string; sessionId: string } | null>(null)
  const commitSeq = useRef(0)
  // Read through a ref so the callback keeps one identity for the file
  // browser's memoized blame props.
  const switchRepoRef = useRef(switchRepo)
  switchRepoRef.current = switchRepo
  const locateCommit = useCallback((commit: string, path?: string): void => {
    if (!hasSession(sessionId)) return
    // The commit belongs to the checkout the browser is showing. Git usually
    // follows the browser there already; when it was switched elsewhere, the
    // request brings it back, as picking the root in the browser does.
    const target = gitRepoForFilesRoot(filesSelector, repos)
    if (filesSelector !== repo && target !== null) switchRepoRef.current(target)
    commitSeq.current += 1
    setCommitRequest({ commit, ...(path === undefined ? {} : { path }), seq: commitSeq.current, repo: target ?? repo, sessionId })
    setSelection({ sessionId, tab: 'overview' })
  }, [sessionId, filesSelector, repo, repos])
  useEffect(() => {
    setCompare(null); setHistoryRequest(null)
    // A request for another checkout than the one now shown is dropped; one
    // raised together with the switch that lands here must survive it.
    setCommitRequest((request) => request !== null && request.sessionId === sessionId && request.repo === repo ? request : null)
  }, [sessionId, repo])
  const isGitRoot = useCallback((): boolean => filesRootRef.current !== null && viewRootIsGit.current, [])
  const capabilities = useCallback((): { revDiff: boolean; pathHistory: boolean } => capabilitiesRef.current, [])
  // The overview's own runs and busy flag are published by the tab into this
  // ref each render (it owns the switch map, the filter and the dialogs); the
  // menu owner reads them at resolve time.
  const overviewCommandsRef = useRef<OverviewMenuCommands | null>(null)
  const overviewStateRef = useRef<OverviewMenuFacts>({ busy: false })
  const overviewCommands = useCallback((): OverviewMenuCommands => overviewCommandsRef.current ?? EMPTY_OVERVIEW_COMMANDS, [])
  const overviewFacts = useCallback((): OverviewMenuFacts => overviewStateRef.current, [])
  // The changes tab publishes its runs, busy flag and checked set the same way.
  const changesCommandsRef = useRef<ChangesMenuCommands | null>(null)
  const changesStateRef = useRef<ChangesMenuFacts>({ busy: false })
  const changesPickRef = useRef<ReadonlySet<string>>(new Set())
  const changesCommands = useCallback((): ChangesMenuCommands => changesCommandsRef.current ?? EMPTY_CHANGES_COMMANDS, [])
  const changesFacts = useCallback((): ChangesMenuFacts => changesStateRef.current, [])
  const changesPick = useCallback((): ReadonlySet<string> => changesPickRef.current, [])
  // The repository rows' remote check. A row is usually not the checkout the
  // panes act on, so the fetch reports through the menu toast rather than a
  // status bar; the sampled checkout answers whether it has a remote at all,
  // and a row nobody sampled has to answer for itself (a failed fetch says so).
  const fetchClaimsRef = useRef<Set<string>>(new Set())
  const runRepoFetch = useCallback((live: string, repoTag: string): void => {
    runRemoteFetch(ctx, t, live, repoTag, fetchClaimsRef.current)
  }, [ctx, t])
  // Read the two booleans rather than the sample object so the menu owner is
  // not re-registered on every poll: the sample changes identity each
  // snapshot, its two facts do not.
  const sampleReady = view.state === 'ready'
  const sampleHasRemote = sampleReady && view.snapshot.remote !== null
  const reposFacts = useCallback((repoTag: string): ReposMenuFacts => {
    if (!hasSession(sessionId) || !sampleReady) return { canFetch: false }
    // The sampled checkout is the only one whose remote is known; a worktree
    // shares it, and a scanned foreign repository answers when asked.
    return { canFetch: repoTag === repo ? sampleHasRemote : true }
  }, [sessionId, repo, sampleReady, sampleHasRemote])
  const reposCommandsRef = useRef<ReposMenuCommands>({ fetch: () => {} })
  reposCommandsRef.current = { fetch: (repoTag: string): void => { if (hasSession(sessionId)) runRepoFetch(sessionId, repoTag) } }
  const reposCommands = useCallback((): ReposMenuCommands => reposCommandsRef.current, [])

  const panelMenu = usePanelMenu({
    ctx, t, sessionId, repo, browseRoot: browseRootOf, snapshot: menuSnapshot, reviewSample, directory: directorySource,
    useContextMenu, observe: menuSources,
    isGit: isGitRoot, capabilities,
    overviewCommands,
    overviewFacts,
    changesCommands,
    changesFacts,
    changesPick,
    reposCommands,
    reposFacts,
    onCompareRevision: useCallback((value: TreeTargetValue) => openCompare('revision', value), [openCompare]),
    onCompareRef: useCallback((value: TreeTargetValue) => openCompare('ref', value), [openCompare]),
    onShowHistory: showHistory,
    onQuote: quoteRun,
  })
  // The browse-root dropdown exists whenever the list offers a second root,
  // follow config on or off: the config sets the session default, but the
  // dropdown is where a session opts the other way (park at a root while the
  // default follows, follow while the default parks). With one candidate the
  // address keeps its plain click-to-copy behaviour.
  const rootPick = sessionId === undefined ? null : filesRootPick(sessionId, filesFollow)
  const rootRows = projectRoot === null || !listAvailable
    ? []
    : filesRootRows(projectRoot, repoRows, rootPick)
  const rootMenu = rootRows.length > 1
    ? { rows: rootRows, followActive: rootPick === null }
    : null
  // Every layout hosts the repository list where the branch tree lives (and,
  // outside compact, at the top of the changes column), so the bar never needs
  // a tab for it.
  type PanelTab = { key: SubTab; label: string; icon: JSX.Element }
  const tabFor = (key: SubTab): PanelTab => ({
    key,
    label: t(shortLabels ? tabLabelKeys[key].short : tabLabelKeys[key].full),
    icon: tabIcons[key],
  })
  // A non-git directory exposes the browser alone: without a checkout behind
  // it the overview has no content to render. Both sets have a first tab.
  const tabs: [PanelTab, ...PanelTab[]] = filesOnly
    ? [tabFor('files')]
    : [tabFor('overview'), tabFor('changes'), tabFor('files')]
  // The switcher is the plugin SegmentedTabs control: it owns the tablist
  // role, the sliding indicator and the keyboard walk; we own the panes and
  // wire them up with instance-scoped ids (a panel can be mounted per session).
  const tabsId = useId()
  const tabItem = (tb: PanelTab): SegmentedTab => ({
    value: tb.key,
    label: [
      h('span', { key: 'i', className: 'gp-tab__icon' }, tb.icon),
      // data-label feeds the hidden bold copy that reserves the selected width
      // (css/base.ts), so the track does not resize as the selection moves.
      h('span', { key: 'l', className: 'gp-tab__label', 'data-label': tb.label }, tb.label),
    ],
    id: `${tabsId}-${tb.key}`,
    panelId: `${tabsId}-${tb.key}-panel`,
  })
  const tabItems: [SegmentedTab, ...SegmentedTab[]] = [tabItem(tabs[0]), ...tabs.slice(1).map(tabItem)]
  // SegmentedTabs requires the value to belong to items; before a snapshot lands
  // (cold/loading/no-cwd) there is no active pane, so show the first tab. The
  // tab set can also shrink under the selection (a cwd turning files-only),
  // and a value that belongs to no item would leave every pane hidden.
  const tabKeys = tabs.map((tb) => tb.key)
  const selectedTab: SubTab = activeTab !== null && tabKeys.includes(activeTab)
    ? activeTab
    : tabs[0]?.key ?? 'overview'
  // Keep the stored selection on a tab that exists.
  const tabKeyList = tabKeys.join(' ')
  useEffect(() => {
    if (!hasSession(sessionId) || selection?.sessionId !== sessionId) return
    // A pick may target a page the current sample cannot offer yet (a cwd
    // without a checkout picking one of its nested repositories). Clamping now
    // would undo the pick before the new sample says the page exists.
    if (repoSwitching) return
    const keys = tabKeyList === '' ? [] : tabKeyList.split(' ')
    if (keys.includes(selection.tab)) return
    const fallback = keys[0]
    if (fallback !== undefined) setSelection({ sessionId, tab: fallback as SubTab })
  }, [sessionId, tabKeyList, selection?.sessionId, selection?.tab, repoSwitching])

  // Every tab in `tabs` always gets its own role=tabpanel node — in the ready
  // view and in the loading / no-cwd / error / files-only states alike — so a
  // tab's aria-controls never dangles. While the body is a placeholder it lives
  // in the selected pane; pane *content* still mounts on first visit.
  const placeholder: JSX.Element | null = ((): JSX.Element | null => {
    if (!hasSession(sessionId) || view.state === 'no-cwd') return h('div', { className: 'gp-empty' }, t('error.noCwd'))
    if (filesOnly) return null
    // The copy names which repair applies: an unresolvable pick is the picker's
    // own stale state, a lost connection is not a missing git either.
    if (view.state === 'error') {
      const label = view.error.code === 'invalid-repo'
        ? t('error.invalidRepo')
        : view.error.code === 'transport' ? t('error.transport') : t('pill.unavailable')
      return h('div', { className: 'gp-empty' }, label)
    }
    if (view.state === 'cold' || view.state === 'loading' || activeTab === null) return h('div', { className: 'gp-empty' }, t('common.loading'))
    return null
  })()

  // A cwd that is not a checkout opens straight into its first sub-repository
  // when this session has never picked anything: the root itself has no git
  // view behind it. Only `not-a-git-repo` counts (git being missing would
  // reject every pick); one attempt per session keeps a pick the host then
  // rejects from ping-ponging. The choice reads the authoritative list, not the
  // rows on screen: a scan in flight still shows the previous rows, and a pick
  // made from them would land on a checkout the repair then drops — with the
  // one attempt already spent.
  const autoPickedSession = useRef<string | null>(null)
  useEffect(() => {
    if (!hasSession(sessionId) || !filesOnly) return
    if (view.state !== 'error' || view.error.code !== 'not-a-git-repo') return
    if (repo !== '' || hasRepoPick(sessionId)) return
    const target = autoPickRepo(repoRows, listAuthoritative && !repoProbeFailed, autoPickedSession.current === sessionId)
    if (target === null) return
    autoPickedSession.current = sessionId
    // A convenience pick, not the user's: it stays in memory, so a reload
    // re-derives it from the list instead of pinning it as intent.
    chooseRepo(target, false)
    // chooseRepo only reads state this effect already guards on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, listAuthoritative, repoProbeFailed, filesOnly, view, repo, repoRows])

  // One shared list block: the overview's branch surface and the changes
  // column both dock it, so collapse state and the choice wiring stay in sync
  // across the panes. Compact docks it in the overview's branch filter only:
  // the single-column changes page keeps its height for the change list.
  // A pick moves the file browser too when it follows the Git selection; an
  // unsaved edit there is confirmed away first (the browser's own root menu
  // asks the same question in the files tab).
  const chooseRepoGuarded = (next: string): void => {
    if (hasSession(sessionId) && next !== repo && filesRootPick(sessionId, filesFollow) === null && hasUnsavedEdit(sessionId)) {
      setPendingLeave({ sessionId, repo, next })
      return
    }
    chooseRepo(next)
  }
  const leaveEditModal = pendingLeave === null || !hasSession(sessionId)
    || pendingLeave.sessionId !== sessionId || pendingLeave.repo !== repo
    ? null
    : renderConfirmModal({
      title: t('files.editDiscardTitle'),
      body: t('files.editDiscardBody'),
      confirmLabel: t('files.editDiscard'),
      danger: true,
      error: null,
      onClose: () => setPendingLeave(null),
      onConfirm: () => {
        if (pendingLeave.sessionId !== sessionId || pendingLeave.repo !== repo) { setPendingLeave(null); return }
        const next = pendingLeave.next
        setPendingLeave(null)
        discardUnsavedEdit(pendingLeave.sessionId)
        chooseRepo(next)
      },
      t,
    })

  // A row's menu: reveal and copy the checkout's absolute root (the platform's
  // directory family, resolved per row) plus the remote check. The row names its
  // own checkout — the menu must not follow the panel's later switch.
  const repoRowMenu = panelMenu === undefined
    ? undefined
    : (choice: RepoChoice): Record<string, unknown> =>
      panelMenu.bind(MENU_KIND.repos, { repo: choice.path, root: choice.root })
  // Turning the workspace file on from the list itself. The write is
  // plugin-wide (the row says so), so every session gains the setting; the host
  // rebuilds its service around the new config, and the list is read again
  // after that hand-over. Two reads: the first for the common case, the second
  // for a slow rebuild. Both are cancelled with the panel — a refetch that
  // lands after the session switched would ask with the new session's cwd about
  // the old one's setting.
  const workspaceTimers = useRef<readonly ReturnType<typeof setTimeout>[]>([])
  const workspaceEnableGen = useRef(0)
  const workspaceScopeRef = useRef(sessionId)
  workspaceScopeRef.current = sessionId
  useEffect(() => {
    workspaceEnableGen.current += 1
    return () => {
      // Invalidate replies and timer callbacks from the session being left,
      // then release its pending timers; a late reply must not install new
      // handles after this cleanup.
      workspaceEnableGen.current += 1
      for (const timer of workspaceTimers.current) clearTimeout(timer)
      workspaceTimers.current = []
    }
  }, [sessionId])
  const enableWorkspace = (): void => {
    if (repoWorkspaceEnabling) return
    const scopeSession = sessionId
    const token = ++workspaceEnableGen.current
    setRepoWorkspaceFailed(false)
    setRepoWorkspaceEnabling(true)
    void writePanelConfigField(ctx, 'codeWorkspace', 'auto').then((ok) => {
      if (token !== workspaceEnableGen.current || workspaceScopeRef.current !== scopeSession) return
      setRepoWorkspaceEnabling(false)
      if (!ok) {
        setRepoWorkspaceFailed(true)
        return
      }
      for (const timer of workspaceTimers.current) clearTimeout(timer)
      workspaceTimers.current = [400, 1500].map((delay) =>
        setTimeout(() => {
          if (token === workspaceEnableGen.current && workspaceScopeRef.current === scopeSession) refetchRepos()
        }, delay))
    })
  }
  const retryWorkspace = (): void => {
    if (repoWorkspaceEnabling || checkoutWorking) return
    refetchRepos()
  }
  const repositories = hasSession(sessionId)
    ? {
      choices: repoRows,
      current: repo,
      onChoose: chooseRepoGuarded,
      collapsed: reposCollapsed,
      onToggleCollapse: () => setReposCollapsed((v) => !v),
      rowMenu: repoRowMenu,
      workspaceHint: repoWorkspace,
      worktreesFailed,
      onEnableWorkspace: hasConfigForms(ctx) ? enableWorkspace : undefined,
      workspaceEnabling: repoWorkspaceEnabling,
      workspaceFailed: repoWorkspaceFailed,
      onRetryWorkspace: retryWorkspace,
      workspaceWorking: checkoutWorking,
      query: repoQuery,
      onQueryChange: setRepoQuery,
      truncated: checkoutList?.worktreesTruncated === true,
    }
    : undefined

  // The repository a Git Flow start runs in: a worktree start lands under the
  // *anchor's* primary checkout, and in a session that can reach several
  // repositories the selected row alone does not say which repository that is —
  // nor, when the row is a linked worktree, where the pool actually sits
  // (ADR-0035). Both come from the list, so the first start (no pool yet) can
  // still name the repository.
  const flowRepo = flowRepoContext(repos, repo)

  // The overview hosts the list above the branch tree, so a pick never hides
  // the branches or the commit list.
  const overviewPane = (): JSX.Element | null => {
    const live = hasSession(sessionId) ? sessionId : undefined
    const snapshot = live !== undefined && view.state === 'ready' ? view.snapshot : null
    const mounted = snapshot !== null && visited.current.tabs.has('overview')
    const overview = mounted && snapshot !== null && live !== undefined
      ? h(OverviewTab, {
      key: live,
      remote: repoRemote,
      sessionId: live,
      // Only the pane's own page keeps it live: a hidden pane must start no
      // queries.
      visible: queryVisible && selectedTab === 'overview',
      defaultDiffView: snapshot.defaultDiffView,
      snapshot,
      currentSnapshot: menuSnapshot,
      tagMenuAvailable: useContextMenu !== undefined && contextMenusOf(ctx) !== undefined,
      onAction,
      onRefresh: () => controllerFor(live).refreshRepo(),
      onResync: () => controllerFor(live).resync(),
      compact,
      stacked,
      tight: stackedTight,
      phone: layout.phone ?? false,
      repositories,
      ...(flowRepo !== null ? { flowRepo } : {}),
      // Only the checkout the request was raised on may consume it: a
      // repository switch drops the request instead of filtering the new tree by
      // a path from the old one.
      exactPath: historyRequest !== null && historyRequestApplies(historyRequest, sessionId, repo) ? historyRequest.path : undefined,
      exactPathSeq: historyRequest !== null && historyRequestApplies(historyRequest, sessionId, repo) ? historyRequest.seq : undefined,
      onClearExactPath: () => setHistoryRequest(null),
      commitFocus: commitRequest !== null && historyRequestApplies(commitRequest, sessionId, repo) ? { commit: commitRequest.commit, ...(commitRequest.path === undefined ? {} : { path: commitRequest.path }) } : undefined,
      commitFocusSeq: commitRequest !== null && historyRequestApplies(commitRequest, sessionId, repo) ? commitRequest.seq : undefined,
      onClearCommitFocus: () => setCommitRequest(null),
      panelMenu,
      menuCommandsRef: overviewCommandsRef,
      menuFactsRef: overviewStateRef,
      onQuote: quoteRun,
      ...(reviewHost === undefined ? {} : { review: reviewHost }),
      // The About dialog's switch-off writes the plugin setting; without the
      // settings service there is no way back on, so no button either.
      ...(hasConfigForms(ctx) ? { onDisableFlow: () => writePanelConfigField(ctx, 'flowEnabled', false) } : {}),
      t,
      })
      : undefined
    return overview ?? placeholder
  }

  const paneOwner = (key: SubTab): boolean => key === selectedTab

  const paneContent = (key: SubTab): JSX.Element | null => {
    if (key === 'overview') return overviewPane()
    // The state placeholder (loading / no-cwd / error, including no-session)
    // lives in the selected pane; the guard below only narrows sessionId for the
    // tab components.
    if (placeholder !== null) return paneOwner(key) ? placeholder : null
    if (!hasSession(sessionId)) return null
    // A non-git directory still browses files (host resolves the cwd as root).
    if (filesOnly) {
      return filesVisited
        ? h(FilesTab, { key: sessionId, remote: filesRemote, editBaseRemote: remote, sessionId, compact, visible: queryVisible && paneOwner(key), stacked, worktreeGen, snapshot: null, browseRoot: filesRoot, rootKey: filesSelector, allowEdit: allowFileEdit, compactPackages, blame: false, onLocateCommit: locateCommit, rootMenu, onPickRoot: applyFilesRootPick, t })
        : null
    }
    if (view.state !== 'ready') return null
    const snapshot = view.snapshot
    if (key === 'changes') {
      return visited.current.tabs.has('changes')
        ? h(ChangesTab, { key: sessionId, remote: repoRemote, sessionId, visible: queryVisible && activeTab === 'changes', snapshot, onAction, onRefresh: () => controllerFor(sessionId).refresh(), onSetFullChanges: (full) => controllerFor(sessionId).setFullChanges(full), onSetChangesView: (view) => writePanelConfigField(ctx, 'changesView', view), compact, stacked, cramped, repositories: compact ? undefined : repositories, panelMenu, menuCommandsRef: changesCommandsRef, menuFactsRef: changesStateRef, menuPickRef: changesPickRef, ...(reviewHost === undefined ? {} : { review: reviewHost }), ...(reviewViewOn ? { onOpenReviewView: openLocalReview } : {}), t })
        : null
    }
    // Files tab mounts on first visit (keeps cold cost zero — no dir-list
    // until the user opens it), then stays mounted to retain its tree state.
    // The sample describes the browser's files only when both sides sit on the
    // same checkout and it is not the previous one's mid-switch.
    const filesSnapshot = filesSelector === repo && !repoSwitching ? snapshot : null
    return filesVisited ? h(FilesTab, { key: sessionId, remote: filesRemote, editBaseRemote: remote, sessionId, compact, visible: queryVisible && paneOwner(key), stacked, worktreeGen, snapshot: filesSnapshot, browseRoot: filesRoot, rootKey: filesSelector, allowEdit: allowFileEdit, compactPackages, blame, onLocateCommit: locateCommit, rootMenu, onPickRoot: applyFilesRootPick, t }) : null
  }

  // One panel per tab, so every tab's aria-controls resolves.
  const paneKeys: SubTab[] = tabKeys
  const menuActive = useMenuActive(panelMenu?.active)
  const tipsSuppressed = menuActive || !queryVisible || repoSwitching
  const panes = paneKeys.map((key) => h('div', {
    key, id: `${tabsId}-${key}-panel`, role: 'tabpanel',
    'aria-labelledby': `${tabsId}-${key}`,
    style: paneOwner(key) ? { display: 'contents' } : { display: 'none' },
  }, h(TipSuppressedContext.Provider, { value: tipsSuppressed || !paneOwner(key) }, paneContent(key))))

  // A lost connection keeps the last sample on screen: say so above it rather
  // than letting the numbers read as current.
  const staleNotice = view.state === 'ready' && view.stale === true && !staleNoticeClosed
    ? h(NoticeBar, { key: 'stale', text: t('error.transport'), closeLabel: t('common.close'), onClose: () => setStaleNoticeClosed(true) })
    : null
  // git-not-installed inside a repo: stack a notice above the browser.
  // A cwd with no checkout of its own hides every Git pane, so the switcher's
  // workspace offer has nowhere to land: the browser carries it instead. This is
  // the hub layout the feature exists for — the offer has to be reachable before
  // anything is enabled, and a file that cannot be used has to explain the empty
  // list after (ADR-0035).
  const workspaceNotice = ((): JSX.Element | null => {
    // An unverified selected root has no Git panes to host the switcher hint.
    // Keep discovery retry visible above the error placeholder too.
    if (!filesOnly && !(view.state === 'error' && repoProbeFailed)) return null
    const hint = workspaceHintMessage(repoWorkspace, repoWorkspaceFailed, worktreesFailed)
    if (hint === null) return null
    const action = hint.action === 'retry' ? retryWorkspace : hint.action === 'enable' && hasConfigForms(ctx) ? enableWorkspace : undefined
    return h('div', { key: 'wsnotice', className: `gp-notice${hint.warn ? ' gp-notice--warn' : ''}` }, [
      h('span', { key: 'tx', className: 'gp-notice__text', role: hint.warn ? 'status' : undefined }, t(hint.key, hint.params)),
      action !== undefined
        ? h('button', {
          key: 'go', type: 'button', className: 'gp-notice__act',
          disabled: repoWorkspaceEnabling || checkoutWorking,
          onClick: action,
        }, hint.action === 'retry' ? t('repos.workspaceRetry') : repoWorkspaceEnabling ? t('repos.workspaceEnabling') : t('repos.workspaceEnable'))
        : null,
    ])
  })()
  // A session whose cwd belongs to no repository keeps only the browser, so the
  // Git panes — and Git Flow with them — have nowhere to land until a
  // repository is picked. The list is not on screen here (the overview is
  // hidden), but the browser's own root menu is, so the notice points at the
  // control that can actually do it (ADR-0035). It shares that control's own
  // conditions: no root menu means nothing to point at, and a missing git means
  // picking a repository would not bring Git Flow either.
  const flowRepoNotice = filesOnly && !gitUnavailable && workspaceNotice === null && repo === '' && rootMenu !== null
    ? h('div', { key: 'flownotice', className: 'gp-notice' }, [
      h('span', { key: 'tx', className: 'gp-notice__text' }, t('files.flowNeedsRepo')),
    ])
    : null
  // The notices stack above the panes in one wrapper, and the wrapper only
  // exists when something has to be said: an extra element around a
  // `display: contents` pane would change the flex chain the panes rely on.
  const notices = [
    workspaceNotice,
    flowRepoNotice,
    gitMissingInRepo && !gitNoticeClosed
      ? h(NoticeBar, { key: 'notice', text: t('files.gitNotInstalled'), closeLabel: t('common.close'), onClose: () => setGitNoticeClosed(true) })
      : null,
    staleNotice,
  ].filter((node) => node !== null) as JSX.Element[]
  const body = notices.length === 0
    ? h('div', { style: { display: 'contents' } }, panes)
    : h('div', { className: 'gp-files-wrap' }, [...notices, ...panes])

  // Hosts through 0.4.0-alpha.1 constrain a view that opts into their
  // `data-conversation-composer-overlay` contract. From 0.4.0-alpha.2 the
  // host lays every view out the same way; the conversation view owns the
  // full-bleed box under the sticky composer (base.ts). Keep the old marker
  // only for old hosts, and never put the conversation contract on a sidebar.
  const hostLayout = host === 'conversation' ? conversationLayout() : undefined
  const layoutAttrs = hostLayout === undefined ? {} : {
    'data-gp-conversation-layout': hostLayout,
    ...(hostLayout === 'legacy-overlay' ? { 'data-conversation-composer-overlay': '' } : {}),
  }
  return h(TipSuppressedContext.Provider, { value: tipsSuppressed },
    h('div', { className: 'gp-panel', ref: setRootEl, ...layoutAttrs, 'data-gp-host': host, 'data-font-delta': fontDelta, 'data-layout': mode, ...(repoSwitching ? { 'data-repo-switching': 'true' } : {}) }, [
    // data-tab-count reports how many cells the bar carries (three, or the
    // browser alone); no rule reads it — tests and diagnostics do.
    // browser alone for a cwd without a checkout).
    leaveEditModal,
    h('div', { key: 'tabs', className: 'gp-tabbar', 'data-tab-count': tabs.length }, [
      h(SegmentedTabs, {
        key: 'switcher',
        // A lone tab (non-git directory → Files only) has nothing to switch
        // between, so it must not stretch across the compact bar.
        className: `gp-tabbar__tabs${tabs.length === 1 ? ' gp-tabbar__tabs--single' : ''}`,
        label: t('panel.tabs'),
        items: tabItems,
        value: selectedTab,
        // `SegmentedTabs` hands back a plain string; accept only one of our tabs.
        onChange: (next: string) => {
          const picked = tabs.find((tb) => tb.key === next)
          if (picked !== undefined && hasSession(sessionId)) setSelection({ sessionId, tab: picked.key })
        },
      }),
      // Trailing cluster (font stepper + version bar). `display:contents` in the
      // wide layout keeps it transparent to the tab-bar flex (identical to the
      // flat layout). Compact drops both: the font step lives on the plugin
      // config page, and the version cluster would cost a second tab-bar row.
      // The stepper also requires the settings form (configForms) to write
      // back; without it the control would silently no-op.
      h('div', { key: 'trailing', className: 'gp-tabbar__trailing' }, [
        // The body keeps the previous sample while a switch is in flight; this
        // badge is what tells the dimmed panes apart from a stuck panel.
        repoSwitching
          ? h('span', { key: 'switching', className: 'gp-tabbar__switching', role: 'status' }, [
            h(StateDot, { key: 'dot', state: 'ongoing', size: 12 }),
            h('span', { key: 'label', className: 'gp-tabbar__switching-label' }, t('repo.switching')),
          ])
          : null,
        compact || stackedTight || !fontWritable
          ? null
          : h('div', { key: 'font', className: 'gp-font', role: 'group', 'aria-label': t('panel.fontSize') }, [
            h('button', { key: 'dec', type: 'button', className: 'gp-font__decrease', 'aria-pressed': fontDelta === -1, onClick: () => adjustFont(-1), 'aria-label': t('panel.fontDecrease') }, 'A−'),
            h('button', { key: 'reset', type: 'button', className: 'gp-font__reset', 'aria-pressed': fontDelta === 0, onClick: () => adjustFont(0), 'aria-label': t('panel.fontReset') }, 'A'),
            h('button', { key: 'inc', type: 'button', className: 'gp-font__increase', 'aria-pressed': fontDelta === 1, onClick: () => adjustFont(1), 'aria-label': t('panel.fontIncrease') }, 'A+'),
          ]),
        // The version cluster needs the wide bar's horizontal room, so every
        // narrow mode drops it. Compact has no spare row at all; stacked spends
        // its row on the tabs plus the font stepper, and an icon-only pill there
        // reads as "refresh this panel" rather than "check for a new version".
        // The check therefore stays a wide-layout control.
        compact || stacked ? null : h(VersionBar, { key: 'ver', remote, t }),
      ]),
    ]),
    // Inert while a switch is in flight: the panes still show the previous
    // checkout, but every request is tagged with the next one, so a stage or a
    // discard clicked on the old list would land on the new work tree.
    compare !== null && sessionId !== undefined && compareApplies(compare, sessionId, repo)
      ? h(CompareHost, {
        // Re-keyed on the checkout so a switch tears the flow down even when the
        // effect above has not run yet. The gate is the render-time half: the
        // child's effects run before this panel's cleanup, so a request that no
        // longer names the current checkout must never reach the tree at all.
        key: `compare:${sessionId}:${repo}`, remote: repoRemote, sessionId, request: compare,
        compact, defaultDiffView: view.state === 'ready' ? view.snapshot.defaultDiffView : 'unified',
        onClose: () => setCompare(null), t,
        ...(reviewHost === undefined ? {} : { review: reviewHost }),
      })
      : null,
    h('div', { key: 'body', className: 'gp-body',
      onFocusCapture: (event: { target: EventTarget | null }) => {
        if (event.target instanceof HTMLElement) switchFocus.current = event.target
      },
      // Focus leaving the panel is the user's choice, not a switch: forget the
      // target, so a later switch only returns focus it actually took.
      onBlur: (event: { relatedTarget: EventTarget | null; currentTarget: EventTarget }) => {
        if (switchingRef.current) return
        const next = event.relatedTarget
        if (next instanceof Node && event.currentTarget instanceof Node && event.currentTarget.contains(next)) return
        switchFocus.current = null
      },
      ...inertAttr(repoSwitching), ...(repoSwitching ? { 'aria-busy': 'true' } : {}) },
      h(PanelRootContext.Provider, { value: rootEl },
        h(PanelMenuContext.Provider, { value: panelMenu }, body))),
  ]))
}
