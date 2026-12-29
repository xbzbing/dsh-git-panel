/**
 * Git overview tab (IDE-style three-column):
 *  left   = branch/tag list (click to filter history; a row's switch button
 *           checks the branch out after a confirm)
 *  middle = commit history graph + search (message / hash / author / date)
 *  right  = selected commit's changed files + message (comment)
 */
import { createElement as h, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import { Menu, type MenuItem } from './ui/menu.js'
import { StateDot } from './ui/state-dot.js'
import { type GitPanelRemote } from './rpc.js'
import { selectTrigger } from './select-trigger.js'
import { hasOverlay, overlayDepth } from './dialog-focus.js'
import { renderBranchDrawer } from './overview-drawer.js'
import type { GitAction, GitSnapshot, GraphCommit, ResetMode, DiffViewMode } from './types.js'
import type { GitKey } from './locales.js'
import { ArrowLeftIcon, ChevronIcon, CloseIcon, CommitIcon, FilterIcon, RefreshIcon, ResetIcon, RevertIcon, TagIcon } from './icons.js'
import { layoutGraph, graphWidth, GRAPH_LANE_W, type GraphRow } from './git-graph.js'
import { layoutFilteredGraph } from './filtered-graph.js'
import { HISTORY_PATH_SEARCH_MAX_LENGTH, isHistoryFiltered } from './types.js'
import { HistorySearch, type HistorySearchScope } from './HistorySearch.js'
import { buildBranchTree, buildLocalBranchSection, pinPrimaryFirst, primaryBranchName, primaryRemoteRef } from './branch-tree.js'
import { buildFileTree } from './file-tree.js'
import { absoluteDateTime } from './time.js'
import { useBranchTree, useCommitDetail, useHistory, type HistoryFilter } from './overview-hooks.js'
import { useMenuActive } from './use-menu-active.js'
import { TipSuppressedContext } from './tip-context.js'
import { refFilterAvailable, searchPublish } from './history-filter.js'
import { useCopyFeedback } from './copy-feedback.js'
import { fileVersionKey, type FileVersionTarget } from './file-version.js'
import { useFileVersion } from './use-file-version.js'
import { NoticeBar, useDismissedNotices } from './notice.js'
import { useResizableColumn, useStackedSplit } from './resizable.js'
import { opErrorText, renderConfirmModal } from './ops-modals.js'
import { runRemoteAction, runSnapshotAction, type ActionReply } from './op-runner.js'
import { renderResetModal, renderTagCreateModal, TagPushModal } from './overview-modals.js'
import { useTagPush } from './use-tag-push.js'
import { renderBranchSwitchConfirm } from './branch-switch.js'
import { renderBranchDeleteConfirm, renderRemoteBranchDeleteConfirm } from './branch-delete.js'
import { renderBranchCreateModal } from './branch-create.js'
import { buildBranchOptions, isSelectable, type BranchOption } from './branch-options.js'
import { finishTargets, flowBases, flowMainlines, nextFlowVersion, startBase, type FlowDialog } from './flow.js'
import { renderFlowAboutModal, renderFlowFinishModal, renderFlowIntegrateModal, renderFlowStartModal } from './flow-dialogs.js'
import type { FlowRepoContext } from './flow-repo.js'
import { usePanelRoot } from './panel-root.js'
import { renderStatusBar } from './overview-statusbar.js'
import { RepoBar } from './overview-repobar.js'
import { PublishModal } from './PublishModal.js'
import { SetUpstreamModal } from './SetUpstreamModal.js'
import { ReposSection, type RepositoriesHost } from './ReposSection.js'
import { useRowSlider } from './row-slider.js'
import { useTimeColumnWidth } from './use-time-column.js'
import { useElementWidth } from './use-element-width.js'
import { commitColumns, compactGraphWidth } from './commit-columns.js'
import { buildTops, windowRange, VIEWPORT_FALLBACK, VOVERSCAN } from './virtual-list.js'
import { useViewportTracker } from './use-viewport.js'
import { canPush, canSetUpstream, canSync, tagPushRemotes } from './push-policy.js'
import { SyncConfirmModal } from './SyncConfirmModal.js'
import { useGitQuerySignal } from './registry.js'
import type { QueryKey } from './query-key.js'
import { BranchScroll, renderBranchSheet, type BranchTrees } from './overview-branches.js'
import type { OverviewMenuCommands, OverviewMenuFacts } from './overview-menu.js'
import { MENU_KIND } from './menu-owners.js'
import type { PanelMenu } from './menu-bindings.js'
import { CommitRow, renderCommitPreview, renderFileTree } from './overview-rows.js'
import { renderFileDiffModal } from './overview-filediff.js'
import { diffReviewOf, type ReviewHost } from './DiffReviewBar.js'

/** Stable empty collapsed-dirs set; shared so a fully-expanded tree never allocates. */
const EMPTY_DIRS: ReadonlySet<string> = new Set()

/** Time-filter rows: git's relative date value → its locale key. One source for
 * both the menu items and the trigger label, so they cannot drift apart. */
const SINCE_OPTIONS: ReadonlyArray<readonly [string, GitKey]> = [
  ['', 'overview.allTime'],
  ['1 day ago', 'overview.today'],
  ['7 days ago', 'overview.last7d'],
  ['30 days ago', 'overview.last30d'],
]

interface OverviewProps {
  readonly remote: GitPanelRemote
  readonly sessionId: string
  readonly visible?: boolean
  /** Default diff layout new file-diff overlays open with. */
  readonly defaultDiffView: DiffViewMode
  /** Live snapshot — the dirty flag + change list feed the reset/revert guards. */
  readonly snapshot: GitSnapshot
  /** Aligned controller snapshot at the moment a menu or confirmation acts. */
  readonly currentSnapshot: () => GitSnapshot | null
  readonly tagMenuAvailable: boolean
  /** HEAD-moving write path (revert/reset) routed through the controller so the
   * fresh snapshot refreshes the panel; tag ops bypass it (work tree untouched). */
  readonly onAction: (action: GitAction) => Promise<ActionReply>
  /** Re-sample the current checkout from the toolbar when there is no remote. */
  readonly onRefresh: () => Promise<void>
  /** Force an immediate snapshot refresh to re-pull the reset lost-file list. */
  readonly onResync: () => void
  /** Compact (single-column drill-in) layout for a narrow panel. */
  readonly compact: boolean
  /** Stacked layout: a tall narrow right sidebar — two columns in the top band
   * (branch list + history), commit detail spanning the width below. */
  readonly stacked: boolean
  /** Stacked sidebar at or below STACKED_TIGHT_BP: the top band's left column
   * (branch list + status bar) leaves the flex flow and becomes a drawer over
   * the history, collapsed by default (Panel measures; panel-fit.ts). */
  readonly tight?: boolean
  /** The DEVICE screen is phone-sized (panel-fit.ts): the compact branch
   * filter is the same left drawer the tight stacked sidebar uses, not the
   * bottom sheet a squeezed desktop column pops. */
  readonly phone?: boolean
  /** Repository list leading the branch tree's surface (left column, stacked
   * band or drawer, compact drawer or sheet), so a pick never hides the
   * branches or the commit list. */
  readonly repositories?: RepositoriesHost
  /** The repository the panel's Git Flow runs in, and where its pool sits
   * (`flow-repo.ts`). Absent when the list does not carry the selected row — the
   * dialogs then keep their repository-relative wording. */
  readonly flowRepo?: FlowRepoContext
  /** A file whose history is being shown (the "show Git history" entry): the
   * history is filtered to this exact path until the chip is dismissed. */
  readonly exactPath?: string
  /** Changes on every "show Git history" request, including a repeat of the
   * same path: the chip is a one-shot request, not a sticky filter. */
  readonly exactPathSeq?: number
  /** The panel drops its request when another filter takes over. */
  readonly onClearExactPath?: () => void | null
  /** A commit to bring into view (the file browser's blame card). The history
   * narrows to it by its hash; with `path`, that file's change in the commit
   * opens on top. Undefined once the panel drops the request. */
  readonly commitFocus?: { readonly commit: string; readonly path?: string }
  /** Changes on every request, including a repeat of the same commit. */
  readonly commitFocusSeq?: number
  /** The panel drops its request once the commit is on screen. */
  readonly onClearCommitFocus?: () => void | null
  /** The panel's menu face; branch and commit rows bind through it. */
  readonly panelMenu?: PanelMenu
  /** Refs the panel owns: the tab publishes its runs and busy flag into them
   * each render, and the menu owner reads them at resolve time. */
  readonly menuCommandsRef?: { current: OverviewMenuCommands | null }
  readonly menuFactsRef?: { current: OverviewMenuFacts }
  /** The panel's quote run (composer first, clipboard fallback) — the commit
   * row's menu entry uses it; the tab has no composer of its own. */
  readonly onQuote?: (text: string) => void
  /** Diff line comments into the composer (ADR-0039); absent without one. */
  readonly review?: ReviewHost
  /** Turns the Git Flow entries off from the About dialog. Absent when the
   * settings form is unreachable, which also hides that button. */
  readonly onDisableFlow?: () => Promise<boolean>
  readonly t: (key: GitKey, params?: Record<string, string | number>) => string
}

const ROW_H = 30

/** Shallow equality of two ref lists by kind/name/head (ignores array identity). */
function refsEqual(a: readonly GraphCommit['refs'][number][], b: readonly GraphCommit['refs'][number][]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.kind !== b[i]!.kind || a[i]!.name !== b[i]!.name || a[i]!.head !== b[i]!.head) return false
  }
  return true
}
/** Taller commit row in compact so each is a comfortable touch target and the
 * subject + meta can stack on two lines. The graph svg stretches to match it so
 * lane edges still connect between consecutive rows. */
const ROW_H_COMPACT = 46
/** Two-line rows in the stacked sidebar at pointer density: enough for subject
 * + meta without compact's touch padding. */
const ROW_H_STACKED = 40
/** Toolbar width below which the search placeholder drops its "(message / hash)"
 * hint — a placeholder is a DOM attribute CSS can't rewrite, so swap it here.
 * Measured on the toolbar (not the input): flex-wrap keeps the input's own
 * width nearly constant while the toolbar's width is the real space signal. */
const SEARCH_HINT_MIN_W = 260

/** Toolbar width below which the scope label collapses to its icon. The text
 * costs about 100px, and keeping it in a wide toolbar that also holds the author
 * / date / refresh controls pushes the last one onto a second row. Stacked puts
 * the search on its own row, so it keeps the label at the same width. */
const SCOPE_LABEL_MIN_W = 420

/** Observe an element's width; true once it is measured and below `min`. */
function useNarrow(el: HTMLElement | null, min: number): boolean {
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    if (el === null || typeof ResizeObserver === 'undefined') return
    const measure = (): void => setNarrow(el.clientWidth > 0 && el.clientWidth < min)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [el, min])
  return narrow
}

export function OverviewTab({ remote, sessionId, visible = true, defaultDiffView, snapshot, currentSnapshot, tagMenuAvailable, onAction, onRefresh, onResync, compact, stacked, tight = false, phone = false, repositories, flowRepo, exactPath, exactPathSeq, onClearExactPath, commitFocus, commitFocusSeq, onClearCommitFocus, panelMenu, menuCommandsRef, menuFactsRef, onQuote, onDisableFlow, review, t }: OverviewProps): JSX.Element {
  const { signal: querySignal, queryVisible, queryKey } = useGitQuerySignal(sessionId, visible, snapshot.root)
  // Latest snapshot for late replies: a direct status-bar write (pull / push /
  // clean switch) has no dialog, so nothing else would stop its failure from
  // landing in a checkout the user has moved to in the meantime. The guard
  // below compares the reply against the full checkout scope.
  const snapRef = useRef(snapshot)
  snapRef.current = snapshot
  const [filter, setFilter] = useState<HistoryFilter>({ ref: null, search: '', author: '', since: '' })
  // The file-history chip rides the same filter object: exactPath excludes every
  // other filter on the wire, so setting it clears the rest (and vice versa —
  // any other filter write drops the chip; see writeFilter below). The request
  // sequence is what makes a repeat meaningful: asking for the same file twice
  // closes the chip in between, and a path alone would not change.
  const appliedChipSeq = useRef<number | undefined>(undefined)
  // The panel withdraws the request when the checkout changes or a control takes
  // over. The local filter has to follow: the chip names a path in one checkout,
  // and leaving it set would filter the next one by a path it never had.
  useEffect(() => {
    if (exactPath !== undefined || appliedChipSeq.current === undefined) return
    appliedChipSeq.current = undefined
    setFilter((prev) => (prev.exactPath === undefined ? prev : { ...prev, exactPath: undefined }))
  }, [exactPath])
  useEffect(() => {
    // Apply once per request. Clearing the request from the panel's side (a
    // control took over, or the repository switched) must not re-apply an old
    // chip: the local filter was already cleared by whoever did the clearing,
    // and re-running here would race that write and put the chip back.
    if (exactPath === undefined || exactPathSeq === undefined) return
    if (appliedChipSeq.current === exactPathSeq) return
    appliedChipSeq.current = exactPathSeq
    // The chip replaces every other filter, the text one included. Emptying the
    // box here also kills the pending debounce: without it, a search typed just
    // before the click would publish a moment later, `searchPublish` would drop
    // the chip, and the click would look like it never happened.
    setSearchInput('')
    setFilter((prev) => ({ ...prev, exactPath, ref: null, search: '', pathSearch: '', author: '', since: '' }))
  }, [exactPath, exactPathSeq])
  // The debounce below runs in a timer, outside the render phase, so it reads
  // the current chip state through a ref instead of taking it as a dependency
  // (a dependency would restart the timer on every filter write).
  const filterRef = useRef(filter)
  filterRef.current = filter
  const clearChipRef = useRef<(() => void) | undefined>(onClearExactPath)
  clearChipRef.current = onClearExactPath
  /** Drop the file-history chip: the panel's request goes with it, so a new
   * request for the same path is a new request. */
  const clearChip = useCallback((): void => { clearChipRef.current?.() }, [])
  /** Write a filter from a control. The chip is exclusive with every other
   * filter on the wire (the host rejects the combination), so the write drops it. */
  const writeFilter = useCallback((patch: Partial<HistoryFilter>): void => {
    if (filterRef.current.exactPath !== undefined) clearChip()
    setFilter((prev) => ({ ...prev, ...patch, ...(prev.exactPath === undefined ? {} : { exactPath: undefined }) }))
  }, [clearChip])
  const [searchInput, setSearchInput] = useState('')
  const [searchScope, setSearchScope] = useState<HistorySearchScope>('message')
  /** Menu open state per filter: Menu is controlled and never closes itself. */
  const [authorOpen, setAuthorOpen] = useState(false)
  const [sinceOpen, setSinceOpen] = useState(false)
  const [searchEl, setSearchEl] = useState<HTMLElement | null>(null)
  const searchNarrow = useNarrow(searchEl, SEARCH_HINT_MIN_W)
  const scopeLabelNarrow = useNarrow(searchEl, SCOPE_LABEL_MIN_W)
  /** Compact-only: the secondary filters (author / since / refresh) hide behind
   * one chevron so the first row keeps the branch filter, search and the toggle. */
  const [moreOpen, setMoreOpen] = useState(false)
  const moreId = useId()
  /** Rows whose open state differs from its default (sections and top-level ref
   * dirs open, deeper dirs closed); `onToggle` flips membership. */
  const [closedSections, setClosedSections] = useState<ReadonlySet<string>>(new Set(['tags', 'remote']))
  // One toggle for every surface that lists branches (left column, stacked band,
  // compact drawer, bottom sheet): a section opens or closes the same way no
  // matter where it is drawn, so the four call sites share one stable function.
  const toggleSection = useCallback((section: string): void => {
    setClosedSections((prev) => {
      const next = new Set(prev)
      if (next.has(section)) next.delete(section)
      else next.add(section)
      return next
    })
  }, [])
  // Ref-only writes (tag create/delete, branch delete) don't change the work
  // tree, so they never bump the business snapshot; a local counter folds into
  // the query key so the history graph and branch/tag list pick up the new ref
  // set.
  const [opBump, setOpBump] = useState(0)
  const overviewQueryKey: QueryKey = [...queryKey, opBump]
  const afterRefOp = (): void => setOpBump((n) => n + 1)
  // Tag create modal (anchored to a commit) and tag delete confirm.
  const [tagForm, setTagForm] = useState<{ hash: string; shortHash: string } | null>(null)
  const [tagToDelete, setTagToDelete] = useState<string | null>(null)
  // Branch delete confirm; `deleteNeedsForce` means the safe `-d` refused the
  // branch as not fully merged and the dialog now asks for the forced `-D`.
  const [branchToDelete, setBranchToDelete] = useState<string | null>(null)
  const [deleteNeedsForce, setDeleteNeedsForce] = useState(false)
  // Remote delete confirm: the tracking ref the host resolves plus the row's
  // short name for display. One stage, acknowledgement mandatory (no server-side
  // merged check exists).
  const [remoteBranchToDelete, setRemoteBranchToDelete] = useState<{ ref: string; label: string } | null>(null)
  // Branch create form (issue #118): anchored to the captured start point like
  // the tag form, so an unrelated HEAD/branch move does not close it — the
  // ref or hash it names still resolves wherever HEAD went.
  const [branchCreateTarget, setBranchCreateTarget] = useState<{ start: string; label: string } | null>(null)
  // Merge and cherry-pick confirmations (issue #118): both name the current
  // branch in their body, so a scope move under the dialog closes them through
  // the shared op-scope effect below (same contract as the switch confirm).
  const [branchMergeTarget, setBranchMergeTarget] = useState<{ start: string; label: string } | null>(null)
  // Git Flow: one dialog state for the branch-list button and the branch rows'
  // right-click entries, so both raise the same dialog. The submit runs the
  // host's flow action through `onAction`: the fresh snapshot refreshes every
  // pane, and a refusal renders inside the dialog.
  const [flowDialog, setFlowDialog] = useState<FlowDialog | null>(null)
  const [flowBusy, setFlowBusy] = useState(false)
  const flowInFlight = useRef(false)
  const [pickTarget, setPickTarget] = useState<{ hash: string; shortHash: string; subject: string } | null>(null)
  // Commit-undo targets (revert confirm + reset mode dialog), each a selected commit.
  const [revertTarget, setRevertTarget] = useState<{ hash: string; shortHash: string; subject: string } | null>(null)
  const [resetTarget, setResetTarget] = useState<{ hash: string; shortHash: string; subject: string } | null>(null)
  const [checkoutTarget, setCheckoutTarget] = useState<{ hash: string; shortHash: string; subject: string } | null>(null)
  const [opError, setOpError] = useState<string | null>(null)
  // In-flight guard so a double-click on confirm can't fire two tag RPCs.
  const [opBusy, setOpBusy] = useState(false)
  const dismissedNotices = useDismissedNotices()
  // Left-column status bar: a sync check (fetch) and a fast-forward pull, each
  // with its own in-flight guard. The pull runs straight from the button: its
  // host side is `git pull --ff-only`, so a diverged branch refuses and a clean
  // fast-forward touches no uncommitted work — there is nothing to confirm.
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncError, setSyncError] = useState<string | null>(null)
  const syncInFlight = useRef(false)
  // A switch can abandon an unanswered snapshot or append. Its toolbar state
  // and late completion must not lock or release the new checkout's button.
  const refreshScope = useMemo(() => ({ remote, root: snapshot.root }), [remote, snapshot.root])
  const [refreshingScope, setRefreshingScope] = useState<typeof refreshScope | null>(null)
  const refreshInFlight = useRef<typeof refreshScope | null>(null)
  const refreshing = refreshingScope === refreshScope
  const [pullBusy, setPullBusy] = useState(false)
  const pullInFlight = useRef(false)
  // Double-click window guard for the direct status-bar push (see runPushDirect).
  const pushInFlight = useRef(false)
  const [pushBusy, setPushBusy] = useState(false)
  // Set-upstream always opens its chooser; the modal owns the in-flight lock
  // and reports it back through `setUpstreamBusy` (the status-bar busy state).
  const [setUpstreamBusy, setSetUpstreamBusy] = useState(false)
  const [setUpstreamOpen, setSetUpstreamOpen] = useState(false)
  const [publishBusy, setPublishBusy] = useState(false)
  const [publishConfirm, setPublishConfirm] = useState(false)
  // Diverged sync (ADR-0036): merge the upstream, then push. `mergeSyncBusy`
  // spans both halves so the bar keeps one label while `pushBusy` would
  // otherwise take over mid-flight; the confirm owns the two-step chain.
  const [mergeSyncBusy, setMergeSyncBusy] = useState(false)
  const [syncConfirmOpen, setSyncConfirmOpen] = useState(false)
  // Compact drill-in: 'list' shows the history, 'detail' the selected commit.
  // Ignored by the wide layout, which renders both columns at once.
  const [pane, setPane] = useState<'list' | 'detail'>('list')
  // Branch switch: the row target awaiting confirmation, and an in-flight
  // guard (a checkout moves the whole work tree).
  const [switchTarget, setSwitchTarget] = useState<BranchOption | null>(null)
  const [switchBusy, setSwitchBusy] = useState(false)
  const switchInFlight = useRef(false)
  // Compact branch/ref filter lives in a bottom sheet (a side column has no room
  // on a phone); the wide layout keeps the always-visible left column instead.
  const [sheetOpen, setSheetOpen] = useState(false)
  // A phone's compact overview takes the branch filter as the same left drawer
  // the tight stacked sidebar uses; a squeezed desktop column keeps the sheet.
  const branchDrawer = compact && phone === true
  // Escape dismisses the sheet, matching the file-diff modal's dialog contract —
  // unless a dialog opened from inside it is on top (the sheet declares its own
  // overlay identity, so a second layer means "not mine").
  useEffect(() => {
    if (!sheetOpen) return
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape' && overlayDepth() <= 1) setSheetOpen(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [sheetOpen])
  // The sheet is a compact-only surface; widening the panel (or a phone taking
  // the drawer instead) dismisses it so it never hangs over the layout.
  useEffect(() => {
    if ((!compact || branchDrawer) && sheetOpen) setSheetOpen(false)
  }, [compact, branchDrawer, sheetOpen])
  // Tight stacked sidebar, or a phone's compact overview: the branch list is a
  // drawer over the history, collapsed by default so the graph gets the full
  // width until the branch list is asked for (Panel passes tight ⇔ width ≤
  // STACKED_TIGHT_BP; the phone flag ⇔ device screen ≤ PHONE_SCREEN_BP).
  const [drawerOpen, setDrawerOpen] = useState(false)
  const drawerId = useId()
  const drawerRootRef = useRef<HTMLDivElement | null>(null)
  const drawerCloseRef = useRef<HTMLButtonElement | null>(null)
  const drawerToggleRef = useRef<HTMLButtonElement | null>(null)
  // Focus enters the drawer and returns to the toolbar toggle through the shared
  // dialog hook (overview-drawer.tsx). Escape yields to a dialog open above it:
  // that layer's own listener closes it in the same dispatch, so claiming the
  // keystroke here would dismiss both at once.
  useEffect(() => {
    if (!drawerOpen || !visible) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || hasOverlay()) return
      setDrawerOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [drawerOpen, visible])
  // Leaving the tier that owns the drawer (tight stacked sidebar, phone
  // compact) re-attaches the column inline; the overlay state would otherwise
  // outlive the drawer it belongs to.
  useEffect(() => {
    if (!tight && !branchDrawer && drawerOpen) setDrawerOpen(false)
  }, [tight, branchDrawer, drawerOpen])

  const { tree, tagsCurrent, treeError, authors, reload: reloadTree } = useBranchTree(remote, sessionId, overviewQueryKey, queryVisible, snapshot.root)
  const tagPush = useTagPush(remote, sessionId, snapshot.root, currentSnapshot, t)
  // Switch targets keyed like the branch rows (`local:<name>` / `remote:<ref>`);
  // only rows with a selectable target get a switch button.
  const switchOptions = useMemo(() => {
    const map = new Map<string, BranchOption>()
    if (tree === null) return map
    for (const o of buildBranchOptions(tree)) if (isSelectable(o, tree.current)) map.set(o.key, o)
    return map
  }, [tree])
  // Primary remote's name, shared by the pin selection and the row switch keys.
  const remoteName = snapshot.remote?.name ?? null
  // Section trees: pinning and folding read every ref name, so they run once per
  // snapshot — a render that only moves selection, expand state or a filter draft
  // reuses these arrays instead of refolding the list.
  const branchTrees: BranchTrees = useMemo(() => {
    const local = tree?.local ?? []
    const remote = tree?.remote ?? []
    const defaultBranch = tree?.defaultBranch ?? null
    const localPrimary = primaryBranchName(local, defaultBranch)
    const remotePrimary = primaryRemoteRef(remote, remoteName, defaultBranch)
    const localSection = buildLocalBranchSection(local, tree?.current ?? null, localPrimary)
    return {
      local: localSection.nodes,
      localNames: local.map((branch) => branch.name),
      localPinned: localSection.pinned,
      localPrimary,
      remotePrimary,
      remote: buildBranchTree(pinPrimaryFirst(remote, remotePrimary)),
      tags: buildBranchTree(tree?.tags ?? []),
    }
  }, [tree, remoteName])
  // Git Flow's long-lived branches and the names its dialogs offer as bases,
  // read from the same list the branch tree draws. These read every branch name,
  // so they are folded once per tree like `branchTrees`: a render that only
  // moves selection, expand state or a filter draft reuses them.
  const flowLocalNames = branchTrees.localNames
  const flowBasesInfo = useMemo(() => flowBases(flowLocalNames, tree?.defaultBranch ?? null), [flowLocalNames, tree])
  const flowMains = useMemo(() => flowMainlines(flowLocalNames, tree?.defaultBranch ?? null), [flowLocalNames, tree])
  const flowRemoteNames = useMemo(() => (tree?.remote ?? []).map((branch) => branch.name), [tree])
  // Two independent conditions: the host has to implement the flow actions, and
  // the user has to leave the entries switched on. An older host sends no
  // `flowEnabled`, which keeps the entries visible (they have no switch).
  const flowSupported = snapshot.capabilities?.flow === true && snapshot.flowEnabled !== false
  // A clean work tree switches straight away (git carries nothing across and
  // has nothing to lose); a dirty one still opens the confirm so the user can
  // pick between carrying the changes and stashing first.
  const openSwitch = (option: BranchOption): void => {
    setOpError(null)
    if (!snapshot.dirty) { void runBranchSwitch(option, false); return }
    setSwitchTarget(option)
  }
  // Git Flow entries: the button and the branch rows' menus raise the same
  // dialog. The form's submit runs the host action; the dialog holds the busy
  // state and the refusal so a double press or a second submit cannot fire.
  const openFlow = (dialog: FlowDialog): void => { setOpError(null); setFlowBusy(false); setFlowDialog(dialog) }
  const closeFlow = (): void => { setFlowDialog(null); setFlowBusy(false); setOpError(null) }
  const flowEnv = { busy: flowBusy, setBusy: setFlowBusy, setError: setOpError, inFlight: flowInFlight }
  const runFlow = (action: GitAction): void => {
    void runSnapshotAction(flowEnv, onAction, action, closeFlow, t('error.generic'))
  }
  // The shared popup is an overlay above everything the panel draws, including
  // the pointer-anchored commit card: keep the card out of its way while it is
  // open instead of letting it peek out from underneath.
  const menuOpen = useMenuActive(panelMenu?.active)
  const tipSuppressed = useContext(TipSuppressedContext)
  const detail = useCommitDetail(remote, sessionId, defaultDiffView, queryVisible, menuOpen, !compact && !stacked && !tipSuppressed)
  // Branch rows bind through the panel's face; the value carries only what the
  // menu needs, and the panel adds the identity at gesture time.
  const branchMenu = useMemo(
    () => (panelMenu === undefined
      ? undefined
      : (value: { name: string; isCurrent: boolean; isRemote: boolean; isTag: boolean; ref?: string }) => panelMenu.bind(MENU_KIND.branch, {
        ...value, ...(value.isTag ? { checkoutRoot: tagsCurrent ? snapshot.root : null } : {}),
      })),
    [panelMenu, tagsCurrent, snapshot.root],
  )
  const commitMenu = useMemo(
    () => (panelMenu === undefined
      ? undefined
      : (commit: { hash: string; shortHash: string; subject: string }) => panelMenu.bind(MENU_KIND.commit, commit, {
        // A right-click drops the hover card first: it is drawn at the cursor,
        // so the menu would open over its own text. The platform runs this
        // handler before its own and still opens the menu.
        onContextMenu: () => detail.onHoverLeave(),
      })),
    // `onHoverLeave` is stable for the life of the hook (useCallback with no deps).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panelMenu, detail.onHoverLeave],
  )
  const { commits, topology, appliedFilter, showLoading, pageError, hasMore, hasOlderPages, canLoadMore, listRef, loadMore, retry, pathSearchSupport, pathSearchUnsupported } = useHistory(
    remote, sessionId, filter, overviewQueryKey, detail.clearSelection,
    { visible: queryVisible, root: snapshot.root, revision: { head: snapshot.head, refEpoch: opBump } },
  )
  // The panel root lets the Git Flow dialogs render inside the panel instead of
  // over the whole window (panel-root.ts).
  const panelRoot = usePanelRoot()

  // A confirmation names the work tree it will act on (reset moves HEAD, revert
  // commits against it, switch changes the branch). Another actor — usually the
  // dsh AI sharing the checkout — can move HEAD while the dialog is open, and
  // the copy would then describe a commit on the *previous* branch. Rather than
  // re-target silently, the dialog closes: the user re-opens it on current state.
  // Publish already scopes itself this way.
  const opScope = `${snapshot.root}\u0000${snapshot.branch ?? ''}\u0000${snapshot.head ?? ''}`
  const currentOpScope = (): string => `${snapRef.current.root}\u0000${snapRef.current.branch ?? ''}\u0000${snapRef.current.head ?? ''}`
  // A direct write has no dialog to hold its failure, so it lands in the status
  // bar's error slot. The slot is scoped to the checkout the write started in:
  // a late reply must not paint an error on a repository the user has since
  // moved to. A null clear is unconditional — the op is starting here and now.
  const statusReporter = (): ((message: string | null) => void) => {
    const scope = opScope
    return (message) => {
      if (message === null) setSyncError(null)
      else if (currentOpScope() === scope) setSyncError(message)
    }
  }
  const opScopeRef = useRef<string | null>(null)
  const opDialogOpen = resetTarget !== null || revertTarget !== null || switchTarget !== null || checkoutTarget !== null || branchToDelete !== null || remoteBranchToDelete !== null || branchMergeTarget !== null || pickTarget !== null || flowDialog !== null
  const opInFlight = opBusy || switchBusy || mergeSyncBusy || flowBusy
  // The runs the menu offers, closing over this render's state (the owner reads
  // the published object at resolve time, so a fresh one each render is enough).
  const overviewMenuCommands: OverviewMenuCommands = {
    switchBranch: (value) => {
      const option = switchOptions.get(`${value.isRemote ? 'remote' : 'local'}:${value.name}`)
      if (option !== undefined) openSwitch(option)
    },
    filterRef: (ref) => setRef(ref),
    openTagCreate: (value) => { setOpError(null); setTagForm({ hash: value.hash, shortHash: value.shortHash }) },
    pushTag: tagPush.pushTag,
    openBranchDelete: (value) => { setOpError(null); setDeleteNeedsForce(false); setBranchToDelete(value.name) },
    openRemoteBranchDelete: (value) => {
      if (value.ref === undefined) return
      setOpError(null); setRemoteBranchToDelete({ ref: value.ref, label: value.name })
    },
    openRevert: (value) => { setOpError(null); setRevertTarget({ hash: value.hash, shortHash: value.shortHash, subject: value.subject }) },
    openReset: (value) => { setOpError(null); setResetTarget({ hash: value.hash, shortHash: value.shortHash, subject: value.subject }) },
    openCheckout: (value) => { setOpError(null); setCheckoutTarget({ hash: value.hash, shortHash: value.shortHash, subject: value.subject }) },
    openBranchCreate: (target) => { setOpError(null); setBranchCreateTarget(target) },
    openBranchMerge: (target) => { setOpError(null); setBranchMergeTarget(target) },
    openFlowStart: (flow, base) => { setOpError(null); openFlow({ type: 'start', flow, ...(base !== undefined ? { base } : {}) }) },
    openFlowFinish: (flow, branch) => { setOpError(null); openFlow({ type: 'finish', flow, branch }) },
    openFlowIntegrate: () => { setOpError(null); openFlow({ type: 'integrate' }) },
    openCherryPick: (value) => { setOpError(null); setPickTarget({ hash: value.hash, shortHash: value.shortHash, subject: value.subject }) },
    quote: onQuote ?? (() => {}),
  }
  // Publish the overview's runs and busy flag for the menu owner. A fresh object
  // each render is the contract: the owner reads the published one at resolve
  // time, so whatever this render built is what the menu runs.
  if (menuCommandsRef !== undefined) menuCommandsRef.current = overviewMenuCommands
  if (menuFactsRef !== undefined) {
    // Host capabilities travel with the facts: the owner gates the checkout and
    // branch-delete entries on them, and a host without the action must not be
    // offered an entry whose run it would reject.
    menuFactsRef.current = {
      busy: opInFlight || tagPush.busy,
      head: snapshot.head,
      commitCheckout: snapshot.capabilities?.commitCheckout === true,
      branchDelete: snapshot.capabilities?.branchDelete === true,
      remoteBranchDelete: snapshot.capabilities?.remoteBranchDelete === true,
      branchCreate: snapshot.capabilities?.branchCreate === true,
      branchMerge: snapshot.capabilities?.branchMerge === true,
      cherryPick: snapshot.capabilities?.cherryPick === true,
      currentBranch: snapshot.branch,
      flow: flowSupported,
      flowDevelop: flowBasesInfo.develop,
      flowMains,
    }
  }
  useEffect(() => {
    if (!opDialogOpen) { opScopeRef.current = null; return }
    // An in-flight write keeps its dialog: the failure text renders only inside
    // the dialog, so closing it here would swallow the reason the op failed.
    if (opInFlight) return
    if (opScopeRef.current === null) { opScopeRef.current = opScope; return }
    if (opScopeRef.current === opScope) return
    // The scope moved under an open dialog. A success already closed it, so the
    // survivor of a mid-flight move is a failure with its message showing: keep
    // it readable and adopt the new scope (which stops this from looping).
    if (opError !== null) { opScopeRef.current = opScope; return }
    opScopeRef.current = null
    setResetTarget(null)
    setRevertTarget(null)
    setSwitchTarget(null)
    setBranchToDelete(null)
    setDeleteNeedsForce(false)
    setRemoteBranchToDelete(null)
    setBranchMergeTarget(null)
    setPickTarget(null)
    setFlowDialog(null)
    setOpError(null)
  }, [opScope, opDialogOpen, opInFlight, opError])

  // Switching repositories keeps the page (the panes are not rebuilt), but a
  // ref filter belongs to the checkout it was picked in: in an unrelated nested
  // repository that name usually does not exist, so the history would ask for a
  // ref the branch/tag list cannot even offer to clear. Carry the filter over
  // only when the new tree still lists it; the selection goes with it, since it
  // was a row of the filtered page.
  useEffect(() => {
    if (tree === null || filter.ref === null) return
    if (refFilterAvailable(tree, filter.ref)) return
    setFilter((prev) => ({ ...prev, ref: null }))
    detail.clearSelection()
    // `detail.clearSelection` is stable for the life of the hook.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree, filter.ref])

  // One debounce publishes the scope and text together, so the request never
  // combines a previous message filter with the new path filter.
  useEffect(() => {
    const timer = setTimeout(() => {
      const search = searchScope === 'message' ? searchInput : ''
      const pathSearch = searchScope === 'path' ? searchInput : ''
      // Nothing new to publish: the first tick after a mount lands here, and it
      // must not take a file-history chip down with it (see history-filter.ts).
      const next = searchPublish(filterRef.current, search, pathSearch)
      if (next === null) return
      if (next.dropsChip) clearChip()
      setFilter((current) => ({
        ...current, ...(current.exactPath === undefined ? {} : { exactPath: undefined }), search: next.search, pathSearch: next.pathSearch,
      }))
    }, 300)
    return () => clearTimeout(timer)
  }, [searchInput, searchScope, clearChip])

  // A commit sent from elsewhere (the file browser's blame card) is looked up
  // the way any commit is: as the search text, which a hash turns into a jump.
  // Like the file-history chip this is one request per sequence number.
  const appliedFocusSeq = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (commitFocus === undefined || commitFocusSeq === undefined || appliedFocusSeq.current === commitFocusSeq) return
    appliedFocusSeq.current = commitFocusSeq
    // The hash replaces the other filters: with one of them left in place, the
    // commit could be outside what the list is allowed to show.
    if (filterRef.current.exactPath !== undefined) clearChip()
    setFilter((prev) => ({ ...prev, exactPath: undefined, ref: null, author: '', since: '' }))
    setSearchScope('message')
    setSearchInput(commitFocus.commit)
  }, [commitFocus, commitFocusSeq, clearChip])
  // Once the list carries the commit, it is selected — and the file's change
  // opened, when one was asked for — and the request is handed back.
  const focused = commitFocus !== undefined && appliedFilter.search === commitFocus.commit
    ? commits.find((commit) => commit.hash === commitFocus.commit) ?? null
    : null
  useEffect(() => {
    if (focused === null || commitFocus === undefined) return
    void detail.select(focused)
    if (compact) setPane('detail')
    if (commitFocus.path !== undefined) detail.openFileDiff(commitFocus.path, focused.hash, focused.shortHash)
    onClearCommitFocus?.()
    // The request is consumed by its sequence; the handlers are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focused, commitFocus, commitFocusSeq])

  // The published topology signals projection mode. An older host may omit it;
  // use the shared query predicate as a conservative fallback for those rows.
  // Pending controls must not reinterpret the last successful history page.
  const filtered = topology !== undefined || isHistoryFiltered(appliedFilter)
  const rows: GraphRow[] = useMemo(() => filtered
    ? layoutFilteredGraph(commits, topology ?? [], snapshot.graphStyle)
    : layoutGraph(commits, snapshot.graphStyle), [commits, topology, filtered, snapshot.graphStyle])
  // Keep the real lane count for the SVG: the column width is a budget decided
  // from the measured row (commitColumns), not a cap on what the graph can draw.
  const laneCount = useMemo(() => graphWidth(rows), [rows])
  const graphW = Math.max(GRAPH_LANE_W, laneCount * GRAPH_LANE_W)
  const rowH = compact ? ROW_H_COMPACT : stacked ? ROW_H_STACKED : ROW_H
  // Wide: graph | subject | hash | author | date. Compact and stacked: graph |
  // stacked text — the stacked top band's history column is too narrow for the
  // five-column grid, but its rows are pointer targets, not touch ones.
  // The date track is measured from the active locale's labels: CJK dates are
  // barely half as wide as Russian ones, so a fixed 96px wasted a band on some
  // languages and was the tightest fit for others (see time-column.ts).
  // The list element as state, not only as a ref: the time column re-measures
  // from its font, and a compact pane swap unmounts the list while the locale can
  // still change (a poll re-renders the panel). A ref would keep the stale width.
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null)
  const timeW = useTimeColumnWidth(t, listEl)
  // The five columns have a minimum width the history column does not always
  // meet; the set is chosen from the list's own width so the grid stays inside
  // the row. Overflowing is what put the date column past the row's right edge,
  // outside the selection fill, once the list could scroll sideways.
  const { setEl: trackWidth, width: listWidth } = useElementWidth()
  const columns = commitColumns(listWidth, graphW, timeW)
  const gridTpl = compact || stacked ? `${compactGraphWidth(listWidth, graphW)}px minmax(0,1fr)` : columns.template

  // Stable identity: it is handed to memoized rows as their click handler.
  const selectCommit = useCallback((commit: GraphCommit): void => {
    void detail.select(commit)
    if (compact) setPane('detail')
    // `detail.select` is a stable useCallback; depending on `detail` itself would
    // recreate this on every detail update and defeat the row memo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.select, compact])

  // Relative-time baseline: `commits` (a fresh array per history query) and
  // `querySignal.sampledAt` are deliberate triggers — neither is read in the
  // body — so every poll re-stamps `now` and the displayed relative times
  // never drift behind the row refresh that follows the same query.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => Date.now(), [commits, querySignal.sampledAt])
  const fileTree = useMemo(() => (detail.detail === null ? [] : buildFileTree(detail.detail.stats.map((s) => ({ path: s.path, meta: s.status })))), [detail.detail])
  const selected = detail.selected

  // Changed-file tree folders collapse on click. The collapsed set is stamped
  // with the commit hash it belongs to and derived during render, so switching
  // commits paints fully expanded on the first frame (even for an LRU-cached
  // commit that shares a folder path) without a post-paint reset.
  const selectedHash = selected?.hash ?? null
  const [collapseState, setCollapseState] = useState<{ hash: string | null; dirs: ReadonlySet<string> }>({ hash: null, dirs: EMPTY_DIRS })
  const collapsedDirs = collapseState.hash === selectedHash ? collapseState.dirs : EMPTY_DIRS
  const toggleDir = useCallback((path: string): void => {
    setCollapseState((prev) => {
      const base = prev.hash === selectedHash ? prev.dirs : EMPTY_DIRS
      const next = new Set(base)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return { hash: selectedHash, dirs: next }
    })
  }, [selectedHash])

  // Keep the selected row's `refs` fresh: a tag create/delete reloads `commits`
  // (via opBump), but `selected` still points at the pre-reload object, so its
  // tag chips would go stale. When the matching hash reappears with different
  // refs, swap in the fresh row (no detail refetch).
  useEffect(() => {
    if (selected === null) return
    const fresh = commits.find((c) => c.hash === selected.hash)
    if (fresh !== undefined && fresh !== selected && !refsEqual(fresh.refs, selected.refs)) {
      detail.resyncSelected(fresh)
    }
    // `detail` is the stable hook face: listing it would re-run this on every
    // render, and the only inputs that change are the commit list and the
    // selection (refresh keys stay structured, not object identity — ADR-0010).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commits, selected])

  // Left branch column + right detail column are drag-resizable; the middle
  // history column takes the remaining space. Widths persist per column.
  const leftCol = useResizableColumn({ storageKey: 'gp.overview.left', initial: 200, min: 130, reserve: 360, edge: 'end', resetTitle: t('resizer.resetWidth') })
  const rightCol = useResizableColumn({ storageKey: 'gp.overview.right', initial: 340, min: 190, reserve: 360, edge: 'start', resetTitle: t('resizer.resetWidth') })
  // Stacked only reads it here (hooks run unconditionally); the wide layout
  // ignores the value. The split is shared across the three stacked surfaces.
  const split = useStackedSplit(t('resizer.resetHeight'))

  const setRef = (ref: string | null): void => writeFilter({ ref })

  // Tag write ops go straight through `run` (the work tree is untouched, so no
  // snapshot is needed); afterRefOp reloads the history graph + branch/tag list.
  const runTagCreate = (name: string, message: string): Promise<void> => {
    if (tagForm === null) return Promise.resolve()
    return runRemoteAction(
      { busy: opBusy, setBusy: setOpBusy, setError: setOpError },
      remote, sessionId,
      { kind: 'tag-create', name, commit: tagForm.hash, ...(message.trim() !== '' ? { message } : {}) },
      () => { setTagForm(null); afterRefOp() },
      (code, msg) => opErrorText(code, msg, t),
      t('error.generic'),
    )
  }
  const runTagDelete = (name: string): Promise<void> =>
    runRemoteAction(
      { busy: opBusy, setBusy: setOpBusy, setError: setOpError },
      remote, sessionId,
      { kind: 'tag-delete', name },
      () => { setTagToDelete(null); afterRefOp() },
      (code, msg) => opErrorText(code, msg, t),
      t('error.generic'),
    )

  // Branch delete (issue #112). The ref set is the only thing that changes, so
  // it goes straight through `run` like the tag ops; the branch tree reloads
  // through `opBump`. The first press runs git's safe `-d`; when git refuses
  // because the branch is not fully merged, the dialog switches to its forced
  // step instead of printing an error — the acknowledgement there is the only
  // way `-D` is ever sent.
  const runBranchDelete = (name: string, force: boolean): Promise<void> =>
    runRemoteAction(
      { busy: opBusy, setBusy: setOpBusy, setError: setOpError },
      remote, sessionId,
      { kind: 'branch-delete', name, ...(force ? { force: true as const } : {}) },
      () => { setBranchToDelete(null); setDeleteNeedsForce(false); afterRefOp() },
      (code, msg) => {
        if (code === 'branch-unmerged') { setDeleteNeedsForce(true); return null }
        return opErrorText(code, msg, t)
      },
      t('error.generic'),
    )

  // Remote delete (issue #112 follow-up). A network write with no safe mode:
  // the dialog's acknowledgement is the only gate, and the row's full tracking
  // ref lets the host resolve the exact remote instead of splitting its short
  // name at a slash. The local branch and its commits are untouched.
  const runRemoteBranchDelete = (): Promise<void> => {
    if (remoteBranchToDelete === null) return Promise.resolve()
    const target = remoteBranchToDelete
    return runRemoteAction(
      { busy: opBusy, setBusy: setOpBusy, setError: setOpError },
      remote, sessionId,
      { kind: 'branch-delete-remote', ref: target.ref },
      () => { setRemoteBranchToDelete(null); afterRefOp() },
      (code, msg) => opErrorText(code, msg, t),
      t('error.generic'),
    )
  }

  // Branch create (issue #118): a ref-only write like the tag ops — the work
  // tree is untouched, so it goes straight through `run` and the branch list
  // reloads through `opBump`.
  const runBranchCreate = (name: string): Promise<void> => {
    if (branchCreateTarget === null) return Promise.resolve()
    return runRemoteAction(
      { busy: opBusy, setBusy: setOpBusy, setError: setOpError },
      remote, sessionId,
      { kind: 'branch-create', name, start: branchCreateTarget.start },
      () => { setBranchCreateTarget(null); afterRefOp() },
      (code, msg) => opErrorText(code, msg, t),
      t('error.generic'),
    )
  }

  // Merge (issue #118): HEAD and the work tree move, so it goes through
  // `onAction` — the fresh snapshot feeds the controller and every cache
  // reloads. A conflict is aborted host-side (`merge-conflict` / `merge-stuck`),
  // so the dialog only ever shows a finished or fully-restored state.
  const runBranchMerge = (): Promise<void> => {
    if (branchMergeTarget === null) return Promise.resolve()
    return runSnapshotAction(
      { busy: opBusy, setBusy: setOpBusy, setError: setOpError },
      onAction,
      { kind: 'branch-merge', name: branchMergeTarget.start },
      () => setBranchMergeTarget(null),
      t('error.generic'),
    )
  }

  // Cherry-pick (issue #118): the same shape as merge — one commit applied
  // onto the current branch, conflicts and empty results aborted host-side.
  const runCherryPick = (): Promise<void> => {
    if (pickTarget === null) return Promise.resolve()
    return runSnapshotAction(
      { busy: opBusy, setBusy: setOpBusy, setError: setOpError },
      onAction,
      { kind: 'cherry-pick', commit: pickTarget.hash },
      () => setPickTarget(null),
      t('error.generic'),
    )
  }

  // Revert / reset move HEAD or the work tree, so they go through `onAction`
  // (controller accepts the fresh snapshot → query signal advances → history
  // reloads).
  const runRevert = (): Promise<void> => {
    if (revertTarget === null) return Promise.resolve()
    return runSnapshotAction(
      { busy: opBusy, setBusy: setOpBusy, setError: setOpError },
      onAction,
      { kind: 'revert', commit: revertTarget.hash },
      () => setRevertTarget(null),
      t('error.generic'),
    )
  }
  const runCheckout = (): Promise<void> => {
    if (checkoutTarget === null) return Promise.resolve()
    return runSnapshotAction(
      { busy: opBusy, setBusy: setOpBusy, setError: setOpError },
      onAction,
      { kind: 'commit-checkout', commit: checkoutTarget.hash },
      () => setCheckoutTarget(null),
      t('error.generic'),
    )
  }
  const runReset = (mode: ResetMode): Promise<void> => {
    if (resetTarget === null) return Promise.resolve()
    return runSnapshotAction(
      { busy: opBusy, setBusy: setOpBusy, setError: setOpError },
      onAction,
      { kind: 'reset', commit: resetTarget.hash, mode },
      () => setResetTarget(null),
      t('error.generic'),
    )
  }

  // Branch switch. It moves HEAD *and* the whole work tree, so it goes through
  // `onAction` (the fresh snapshot feeds the controller → query signal advances →
  // history, branch list, changes and Files caches all reload). `stash` is the
  // user's explicit choice in the confirm dialog for a dirty work tree; a clean
  // work tree calls this directly from the row button.
  // The new branch tracks a different upstream, and the ahead/behind counts are
  // only as fresh as the last fetch: check the remote state right away so the
  // status bar cannot keep claiming "up to date" from stale remote-tracking refs
  // (silent — the switch itself must not surface a network failure).
  const runBranchSwitch = (target: BranchOption, stash: boolean): Promise<void> => {
    // A dialog-owned switch (dirty work tree) reports into the still-open
    // dialog; a direct one has no dialog and uses the scoped status slot.
    const inDialog = target === switchTarget
    const status = statusReporter()
    return runSnapshotAction(
      {
        busy: switchBusy, setBusy: setSwitchBusy, inFlight: switchInFlight,
        setError: (message) => { if (inDialog) setOpError(message); else status(message) },
      },
      onAction,
      {
        kind: 'branch-checkout',
        name: target.name,
        ...(target.createFrom === undefined ? {} : { createFrom: target.createFrom }),
        ...(stash ? { stashMessage: t('switch.stashMessage', { branch: target.name }) } : {}),
      },
      () => { setSwitchTarget(null); void runCheckSync(true) },
      t('error.generic'),
    )
  }

  // Sync check = `git fetch` routed through onAction so the fresh snapshot
  // (updated ahead/behind) feeds straight back into the panel; the branch/tag
  // list reloads too. Pull = `git pull --ff-only`, also through onAction.
  // `silent` (the automatic check after a branch switch) leaves the status bar's
  // error slot alone: a background check that fails must not put an alert in
  // front of the user, and the last known state stays valid.
  const runCheckSync = (silent = false): Promise<void> => {
    if (snapshot.remote === null) return Promise.resolve()
    // A silent check owns no error slot: its failure disappears into the last
    // known state instead of putting an alert in front of the user.
    const status = silent ? (): void => {} : statusReporter()
    return runSnapshotAction(
      { busy: syncBusy, setBusy: setSyncBusy, inFlight: syncInFlight, setError: status },
      onAction,
      { kind: 'fetch' },
      () => {
        setSyncError(null)
        // Fetch can move a ref between already loaded older commits without
        // changing HEAD, the first page or the total.
        if (!silent && hasOlderPages) afterRefOp()
      },
      t('error.generic'),
    )
  }
  // Pull = `git pull --ff-only`, straight from the status-bar button: the host
  // side refuses anything but a clean fast-forward, so there is nothing the
  // user could lose. Push is the mirror image (`push` with no force, offered
  // only while strictly ahead). Both report failures into the status bar's
  // error slot — no dialog exists to hold them anymore, so the slot is guarded
  // by the checkout the write started in (a late reply must not paint an error
  // on a repository the user has since switched to). The shared envelope
  // (`runSnapshotAction`) owns the same-task ref guard and the busy lifecycle.
  const runPullFf = (): Promise<void> =>
    runSnapshotAction(
      { busy: pullBusy, setBusy: setPullBusy, inFlight: pullInFlight, setError: statusReporter() },
      onAction,
      { kind: 'pull-ff' },
      () => {},
      t('error.generic'),
    )
  const runPushDirect = (): Promise<void> => {
    // Offered only while strictly ahead: a snapshot that moved between render
    // and press must not send a push the host would refuse.
    if (!canPush(snapshot)) return Promise.resolve()
    return runSnapshotAction(
      { busy: pushBusy, setBusy: setPushBusy, inFlight: pushInFlight, setError: statusReporter() },
      onAction,
      { kind: 'push' },
      () => {},
      t('error.generic'),
    )
  }
  // Diverged sync: one click on the shared confirmation, which owns the
  // two-step chain and its own checkout scope. This wrapper only opens it and
  // gives the chain the status-bar slots (busy label / error).
  const openSync = (): void => {
    if (!canSync(snapshot)) return
    setSyncError(null)
    setSyncConfirmOpen(true)
  }
  // Set-upstream is config-only but always asks which remote to attach, even
  // with one candidate. The modal re-checks the snapshot and owns the busy lock.
  const openSetUpstream = (): void => {
    if (canSetUpstream(snapshot)) setSetUpstreamOpen(true)
  }
  // One status-bar callback set, shared by the wide and compact placements.
  const statusCbs = {
    syncBusy, syncError, pullBusy, mergeSyncBusy, pushBusy, publishBusy, setUpstreamBusy, switchBusy,
    onCheck: () => void runCheckSync(),
    onPull: () => void runPullFf(),
    onSync: openSync,
    onPush: () => void runPushDirect(),
    onSetUpstream: openSetUpstream,
    onPublish: () => { setSyncError(null); setOpError(null); setPublishConfirm(true) },
    t,
    // Narrow panels drop the repo link: the compact footer and the tight
    // drawer spend the row on the sync state. The status bar additionally drops
    // it by its own measured width (panel-fit.ts STATUSBAR_REPO_BP), so the
    // 145–215px band no longer squeezes the state glyph to an ellipsis.
    hideRepo: compact || tight,
  }

  // The modal header path doubles as its copy control (the changes toolbar
  // works the same way): click writes the relative path; the confirmation
  // shows in place as a check mark + tint — the visible text never swaps to
  // the phrase, it rides aria-label / feedback-period title / live region.
  const pathCopy = useCopyFeedback(detail.fileDiff === null ? null : detail.fileDiff.path)
  // The file view and the copy action consume the same version read. `rev`
  // never reaches the host: a revision comparison's new side is the work tree.
  const fileVersionTarget = useMemo<FileVersionTarget | null>(() => {
    const target = detail.fileDiff
    if (target === null) return null
    return 'hash' in target
      ? { path: target.path, base: 'commit', commit: target.hash }
      : { path: target.path, base: 'worktree' }
  }, [detail.fileDiff])
  const versionKey = fileVersionKey(fileVersionTarget)
  // A new file/commit starts on the diff; the view is a per-open choice, not a
  // sticky preference that would hide the change the dialog exists to show.
  // Stored with the key it belongs to and derived on render, so switching the
  // open file cannot paint the previous body's view for a frame.
  const [viewSlot, setViewSlot] = useState<{ readonly key: string | null; readonly view: 'diff' | 'file' }>({ key: null, view: 'diff' })
  const fileDiffView: 'diff' | 'file' = viewSlot.key === versionKey ? viewSlot.view : 'diff'
  // Closing the dialog forgets the entry, so reopening the same file starts on
  // the diff again: the view is a choice made inside one open, not a remembered
  // preference. (Deriving the view above is what keeps a target switch from
  // painting the previous file's body for a frame; this effect only clears.)
  useEffect(() => { if (versionKey === null) setViewSlot({ key: null, view: 'diff' }) }, [versionKey])
  const setFileDiffView = (view: 'diff' | 'file'): void => setViewSlot({ key: versionKey, view })
  const fileVersion = useFileVersion(remote, sessionId, fileVersionTarget, fileDiffView === 'file')
  // The dialog only ever holds one commit's file; the review object follows the
  // commit, not every render (the DiffView inside is memoized).
  const reviewCommit = detail.fileDiff !== null && 'hash' in detail.fileDiff ? detail.fileDiff.hash : null
  const commitReview = useMemo(
    () => diffReviewOf(review, reviewCommit === null ? null : { kind: 'commit', hash: reviewCommit }),
    [review, reviewCommit],
  )
  const fileDiffModal = renderFileDiffModal(detail.fileDiff, {
    ...(commitReview === undefined ? {} : { review: commitReview }),
    visible: queryVisible,
    data: detail.fileDiffData,
    error: detail.fileDiffError,
    mode: detail.fileDiffMode,
    onMode: detail.setFileDiffMode,
    expanded: detail.fileDiffExpanded,
    dataExpanded: detail.fileDiffDataExpanded,
    onExpand: (expand) => {
      const target = detail.fileDiff
      // The overview's own dialog only ever holds a commit; the revision shape
      // belongs to compare-host, which renders this modal itself.
      if (target === null || !('hash' in target)) return
      detail.openFileDiff(target.path, target.hash, target.shortHash, expand, true)
    },
    onClose: detail.closeFileDiff,
    pathFeedback: pathCopy.feedback,
    onCopyPath: pathCopy.copy,
    remote,
    sessionId,
    compact,
    version: {
      view: fileDiffView,
      onView: setFileDiffView,
      ...fileVersion,
    },
    t,
  })

  // Tag create modal + delete confirm, plus commit-undo dialogs (revert confirm
  // and the reset mode dialog), portaled; included in both layouts.
  // `git reset --hard` discards tracked changes only (untracked files survive),
  // so the hard-reset "will be discarded" list must exclude untracked entries
  // and de-dup the staged/modified split of a path (MM/AM yields two entries).
  const lostTracked = useMemo(
    () => [...new Set(snapshot.changes.filter((c) => c.status !== 'untracked').map((c) => c.path))],
    [snapshot.changes],
  )
  const opModals: (JSX.Element | null)[] = [
    tagForm !== null ? renderTagCreateModal(tagForm, { onClose: () => setTagForm(null), onCreate: runTagCreate, error: opError, compact, pushHint: tagMenuAvailable && (tagPushRemotes(snapshot)?.length ?? 0) > 0, t }) : null,
    tagPush.dialog !== null ? h(TagPushModal, { key: 'tag-push', ...tagPush.dialog, t }) : null,
    tagToDelete !== null ? renderConfirmModal({
      title: t('tag.deleteTitle'),
      body: t('tag.deleteConfirm', { name: tagToDelete }),
      confirmLabel: t('tag.deleteTitle'),
      danger: true,
      error: opError,
      confirmBusy: opBusy,
      onConfirm: () => void runTagDelete(tagToDelete),
      onClose: () => setTagToDelete(null),
      t,
    }) : null,
    branchToDelete !== null ? renderBranchDeleteConfirm({ name: branchToDelete }, {
      needsForce: deleteNeedsForce,
      busy: opBusy,
      error: opError,
      onConfirm: (force) => void runBranchDelete(branchToDelete, force),
      onClose: () => { setBranchToDelete(null); setDeleteNeedsForce(false) },
      t,
    }) : null,
    remoteBranchToDelete !== null ? renderRemoteBranchDeleteConfirm({ label: remoteBranchToDelete.label }, {
      busy: opBusy,
      error: opError,
      onConfirm: () => void runRemoteBranchDelete(),
      onClose: () => setRemoteBranchToDelete(null),
      t,
    }) : null,
    branchCreateTarget !== null ? renderBranchCreateModal({ label: branchCreateTarget.label }, {
      busy: opBusy,
      error: opError,
      onCreate: runBranchCreate,
      onClose: () => setBranchCreateTarget(null),
      t,
    }) : null,
    syncConfirmOpen ? h(SyncConfirmModal, {
      key: 'sync-confirm',
      snapshot,
      onAction,
      onClose: () => setSyncConfirmOpen(false),
      onBusyChange: setMergeSyncBusy,
      // The dialog verifies the post-merge HEAD before reporting push results.
      onError: setSyncError,
      t,
    }) : null,
    branchMergeTarget !== null ? renderConfirmModal({
      title: t('merge.title'),
      // The body names both sides; a dirty tree can still make git refuse (or
      // carry the changes into the merge), so the note rides along like revert's.
      body: t('merge.body', { name: branchMergeTarget.label, current: snapshot.branch ?? t('switch.detached') })
        + (snapshot.dirty ? `\n\n${t('ops.dirtyWarn')}` : ''),
      confirmLabel: t('merge.confirm'),
      danger: false,
      error: opError,
      confirmBusy: opBusy,
      busyLabel: t('merge.busy'),
      onConfirm: () => void runBranchMerge(),
      onClose: () => setBranchMergeTarget(null),
      t,
    }) : null,
    pickTarget !== null ? renderConfirmModal({
      title: t('pick.title'),
      body: t('pick.body', { current: snapshot.branch ?? t('switch.detached') })
        + `\n\n${pickTarget.shortHash} ${pickTarget.subject}`
        + (snapshot.dirty ? `\n\n${t('ops.dirtyWarn')}` : ''),
      confirmLabel: t('pick.confirm'),
      danger: false,
      error: opError,
      confirmBusy: opBusy,
      busyLabel: t('pick.busy'),
      onConfirm: () => void runCherryPick(),
      onClose: () => setPickTarget(null),
      t,
    }) : null,
    revertTarget !== null ? renderConfirmModal({
      title: t('revert.title'),
      // Revert keeps the work tree, but a dirty tree can make it conflict/refuse;
      // the dirty note (if any) rides in the body so the pre-wrap text shows it.
      body: t('revert.body', { ref: `${revertTarget.shortHash} ${revertTarget.subject}` })
        + (snapshot.dirty ? `\n\n${t('ops.dirtyWarn')}` : ''),
      confirmLabel: t('revert.confirm'),
      danger: false,
      error: opError,
      confirmBusy: opBusy,
      onConfirm: () => void runRevert(),
      onClose: () => setRevertTarget(null),
      t,
    }) : null,
    checkoutTarget !== null ? renderConfirmModal({
      title: t('checkout.title'),
      // HEAD moves, the work tree does not: say so, because "detached" is the
      // part a user is least likely to expect.
      body: t('checkout.body') + `\n\n${checkoutTarget.shortHash} ${checkoutTarget.subject}`,
      confirmLabel: t('checkout.confirm'),
      danger: false,
      error: opError,
      confirmBusy: opBusy,
      onConfirm: () => void runCheckout(),
      onClose: () => setCheckoutTarget(null),
      t,
    }) : null,
    resetTarget !== null ? renderResetModal(resetTarget, {
      from: snapshot.head ?? resetTarget.shortHash,
      dirty: snapshot.dirty,
      lostFiles: lostTracked,
      lostTotal: lostTracked.length,
      lostTruncated: snapshot.truncated || snapshot.stats.partial === true,
      // Counts stay complete when the list is clipped, so they — not the list —
      // decide whether the acknowledgement warns about losing work.
      lostAny: snapshot.stats.staged + snapshot.stats.modified > 0,
      busy: opBusy,
      error: opError,
      onReset: runReset,
      onClose: () => setResetTarget(null),
      t,
    }) : null,
    publishConfirm ? h(PublishModal, {
      key: 'publish',
      snapshot,
      onAction,
      onClose: () => setPublishConfirm(false),
      onReport: statusReporter(),
      onBusyChange: setPublishBusy,
      t,
    }) : null,
    setUpstreamOpen ? h(SetUpstreamModal, {
      key: 'set-upstream',
      snapshot,
      onAction,
      onClose: () => setSetUpstreamOpen(false),
      onBusyChange: setSetUpstreamBusy,
      t,
    }) : null,
    switchTarget !== null ? renderBranchSwitchConfirm(switchTarget, {
      from: snapshot.branch,
      // The stash choice only makes sense when there is something to stash; the
      // file count matches the changes page's own header.
      dirty: snapshot.dirty ? Math.max(1, snapshot.stats.fileCount) : 0,
      busy: switchBusy,
      error: opError,
      onConfirm: (stash) => void runBranchSwitch(switchTarget, stash),
      onClose: () => setSwitchTarget(null),
      t,
    }) : null,
  ]

  // Git Flow dialogs: built from the shared dialog state and rendered next to
  // the other overlays in every layout. The panel root confines them to the
  // panel (panel-root.ts); a release / hotfix start prefills the next version
  // read off the tags.
  const flowDialogs: (JSX.Element | null)[] = []
  if (flowDialog?.type === 'start') {
    const base = flowDialog.base ?? startBase(flowDialog.flow, flowBasesInfo)
    const initialName = flowDialog.flow === 'feature'
      ? ''
      : nextFlowVersion(flowDialog.flow, (tree?.tags ?? []).map((tag) => tag.name)) ?? ''
    flowDialogs.push(base === null ? null : renderFlowStartModal({
      flow: flowDialog.flow,
      branches: flowLocalNames,
      defaultBase: base,
      existing: flowLocalNames,
      initialName,
      remoteName,
      worktreeSupported: snapshot.capabilities?.flowWorktree === true,
      ...(flowRepo !== undefined ? { repoName: flowRepo.name, worktreeBase: flowRepo.poolBase } : {}),
      remoteBranches: flowRemoteNames,
      busy: flowBusy,
      error: opError,
      onSubmit: (request) => runFlow(request),
      onClose: closeFlow,
      ...(panelRoot !== null ? { container: panelRoot } : {}),
      t,
    }))
  } else if (flowDialog?.type === 'finish') {
    const targets = finishTargets(flowDialog.flow, flowBasesInfo, flowMains)
    flowDialogs.push(targets === null ? null : renderFlowFinishModal({
      flow: flowDialog.flow,
      branch: flowDialog.branch,
      targets,
      // Branch query data carries the configured upstream for every local row.
      // Only remote-tracking upstreams are eligible for deletion.
      hasUpstream: (() => {
        const ref = (tree?.local ?? []).find((item) => item.name === flowDialog.branch)?.upstream ?? null
        return ref?.startsWith('refs/remotes/') === true
      })(),
      upstreamRef: (() => {
        const ref = (tree?.local ?? []).find((item) => item.name === flowDialog.branch)?.upstream ?? null
        return ref?.startsWith('refs/remotes/') === true ? ref : null
      })(),
      remote: { name: remoteName, branches: flowRemoteNames },
      existing: flowLocalNames,
      releaseInitialName: nextFlowVersion('release', (tree?.tags ?? []).map((tag) => tag.name)) ?? '',
      busy: flowBusy,
      error: opError,
      onSubmit: (request) => runFlow(request),
      onClose: closeFlow,
      ...(panelRoot !== null ? { container: panelRoot } : {}),
      t,
    }))
  } else if (flowDialog?.type === 'integrate') {
    const develop = flowBasesInfo.develop
    flowDialogs.push(develop === null ? null : renderFlowIntegrateModal({
      develop,
      current: snapshot.branch,
      dirty: snapshot.dirty,
      busy: flowBusy,
      error: opError,
      onSubmit: () => runFlow({ kind: 'flow-integrate', develop }),
      onClose: closeFlow,
      ...(panelRoot !== null ? { container: panelRoot } : {}),
      t,
    }))
  } else if (flowDialog?.type === 'about') {
    // The guide is reference material, not a panel-scoped write: it portals to
    // the body and centres on the viewport, so a narrow sidebar does not shrink
    // it into the panel's corner.
    flowDialogs.push(renderFlowAboutModal({
      onClose: closeFlow,
      ...(onDisableFlow !== undefined ? { onDisableFlow } : {}),
      t,
    }))
  }

  // The history middle column: a toolbar (search / author / since / fetch, plus
  // a filter trigger in compact) over the scrolling commit list.
  // The two filters use the local Menu (`ui/menu.tsx`) — the same dropdown surface the shell
  // uses for its own selectors (trigger via select-trigger.js) — instead of a
  // native <select>. Menu never closes itself, so onSelect closes.
  const authorItems: readonly MenuItem[] = [
    { id: '', label: t('overview.allUsers') },
    ...authors.map((a) => ({ id: a, label: a })),
  ]
  const sinceItems: readonly MenuItem[] = SINCE_OPTIONS.map(([value, key]) => ({ id: value, label: t(key) }))
  const sinceLabel = t(SINCE_OPTIONS.find(([value]) => value === filter.since)?.[1] ?? 'overview.allTime')
  const authorLabel = filter.author === '' ? t('overview.allUsers') : filter.author

  // The refresh action leaves the compact first row with everything else that
  // is not needed for the common "pick a branch, search" flow.
  const moreToggle = compact ? h('button', {
    key: 'more', type: 'button',
    className: `gp-btn gp-toolbar__more-toggle${filter.author !== '' || filter.since !== '' ? ' gp-btn--primary' : ''}`,
    title: t('overview.moreFilters'), 'aria-label': t('overview.moreFilters'),
    'aria-expanded': moreOpen,
    // Only name the panel while it exists: a dangling IDREF is an ARIA error.
    ...(moreOpen ? { 'aria-controls': moreId } : {}),
    onClick: () => setMoreOpen((v) => !v),
  }, h('span', {
    key: 'c', className: `gp-toolbar__chev${moreOpen ? ' gp-toolbar__chev--up' : ''}`,
  }, h(ChevronIcon, { size: 14, open: true }))) : null
  const refreshLabel = t(snapshot.remote === null ? 'changes.refresh' : 'overview.fetch')
  const fetchButton = h('button', {
    key: 'fetch', type: 'button', className: 'gp-icon-btn',
    title: refreshLabel, 'aria-label': refreshLabel, disabled: syncBusy,
    // Keep keyboard focus on the action while polling; the ref blocks activation.
    'aria-busy': refreshing, 'aria-disabled': refreshing || undefined,
    onClick: () => {
      if (refreshInFlight.current === refreshScope) return
      // A snapshot tick re-reads the first page; only an explicit retry can
      // resume an append that failed on the same history.
      if (snapshot.remote !== null) {
        if (pageError === 'append') void retry()
        void runCheckSync()
        return
      }
      refreshInFlight.current = refreshScope
      setRefreshingScope(refreshScope)
      // Snapshot and pagination already surface their own failures. Busy here
      // belongs to this click, not to the background history refresh footer.
      void Promise.allSettled([pageError === 'append' ? retry() : undefined, onRefresh()]).then(() => {
        if (refreshInFlight.current !== refreshScope) return
        refreshInFlight.current = null
        setRefreshingScope(null)
      })
    },
  }, refreshing ? h('span', { 'aria-hidden': true }, h(StateDot, { state: 'ongoing', size: 14 })) : h(RefreshIcon, { size: 14 }))
  const authorMenu = h(Menu, {
    key: 'author',
    open: authorOpen,
    onClose: () => setAuthorOpen(false),
    items: authorItems,
    selectedId: filter.author,
    onSelect: (id: string) => {
      setAuthorOpen(false)
      writeFilter({ author: id })
    },
    align: 'start',
    portal: true,
    className: 'gp-filter',
    anchor: selectTrigger(authorOpen, authorLabel, () => setAuthorOpen((v) => !v)),
  })
  const sinceMenu = h(Menu, {
    key: 'since',
    open: sinceOpen,
    onClose: () => setSinceOpen(false),
    items: sinceItems,
    selectedId: filter.since,
    onSelect: (id: string) => {
      setSinceOpen(false)
      writeFilter({ since: id })
    },
    align: 'start',
    portal: true,
    className: 'gp-filter',
    anchor: selectTrigger(sinceOpen, sinceLabel, () => setSinceOpen((v) => !v)),
  })
  const changeScope = useCallback((next: HistorySearchScope): void => {
    setSearchScope(next)
    // The message field has no host length cap, the path field does: truncate a
    // carried-over value so switching scopes cannot send an invalid request.
    if (next === 'path') setSearchInput((value) => value.slice(0, HISTORY_PATH_SEARCH_MAX_LENGTH))
  }, [])
  const searchInputEl = h(HistorySearch, {
    key: 'search', value: searchInput, scope: searchScope, support: pathSearchSupport,
    narrow: searchNarrow || compact,
    labelNarrow: searchNarrow || compact || (!stacked && scopeLabelNarrow),
    onChange: setSearchInput, onScopeChange: changeScope, t,
  })
  // The file-history chip: the filter takes over the page (see the effect that
  // writes `exactPath`), so it is stated above the list and dismissed with one
  // click rather than left to look like an empty repository.
  const exactPathEl = filter.exactPath === undefined || filter.exactPath === ''
    ? null
    : h('button', {
      key: 'filepath', type: 'button', className: 'gp-chip gp-chip--filter',
      title: `${t('menu.clearFileHistory')} · ${t('menu.noRenameNote')}`,
      'aria-label': `${t('menu.fileHistory')} ${filter.exactPath} · ${t('menu.clearFileHistory')} · ${t('menu.noRenameNote')}`,
      onClick: () => { clearChip(); setFilter((prev) => ({ ...prev, exactPath: undefined })); detail.clearSelection() },
    }, [
      h('span', { key: 'k', className: 'gp-chip__key' }, t('menu.fileHistory')),
      h('span', { key: 'v', className: 'gp-chip__value' }, filter.exactPath),
      h('span', { key: 'x', className: 'gp-chip__x', 'aria-hidden': 'true' }, '×'),
    ])
  const secondaryFilters: JSX.Element[] = [authorMenu, sinceMenu, fetchButton]
  // Tight stacked: the left column does not occupy the band, so its only entry
  // is the toolbar's leftmost button — the drawer slides out over the history.
  const drawerToggle = tight
    ? h('button', {
      key: 'branches', type: 'button', ref: drawerToggleRef,
      className: 'gp-icon-btn gp-toolbar__branches',
      title: t('overview.filterBranch'), 'aria-label': t('overview.filterBranch'),
      'aria-expanded': drawerOpen, 'aria-controls': drawerId,
      onClick: () => setDrawerOpen((v) => !v),
    }, h(FilterIcon, { size: 14 }))
    : null
  // Compact hides the secondary filters behind the more chevron so the first
  // row fits the branch trigger + search; wide and stacked show everything —
  // stacked wraps it into two clean rows (search full width over the filters)
  // via its toolbar class rather than hiding anything.
  //
  // Tight stacked keeps the drawer toggle and the search on one row. They share
  // a nowrap row instead of relying on a `calc(100% - 34px)` budget: the touch
  // media query grows icon buttons to 34px, so any arithmetic that assumes the
  // desktop 28px + gap strands the search on a row of its own.
  const toolbarChildren: JSX.Element[] = compact
    ? [
      h('button', {
        key: 'filter', type: 'button', ref: branchDrawer ? drawerToggleRef : null,
        className: `gp-btn${filter.ref !== null ? ' gp-btn--primary' : ''}`,
        title: t('overview.filterBranch'),
        // A phone opens the left drawer; a squeezed desktop column pops the
        // bottom sheet. Same button, same label, different surface.
        ...(branchDrawer
          ? { 'aria-expanded': drawerOpen, 'aria-controls': drawerId, onClick: () => setDrawerOpen((v) => !v) }
          : { onClick: () => setSheetOpen(true) }),
      }, [h(FilterIcon, { key: 'ic', size: 13 }), h('span', { key: 'l', className: 'gp-btn__label' }, filter.ref ?? t('overview.filterBranch'))]),
      searchInputEl,
      ...(moreToggle === null ? [] : [moreToggle]),
      ...(moreOpen
        ? [h('div', { key: 'more', id: moreId, className: 'gp-toolbar__more' }, secondaryFilters)]
        : []),
    ]
    : [
      ...(drawerToggle === null
        ? [searchInputEl]
        : [h('div', { key: 'row', className: 'gp-toolbar__row' }, [drawerToggle, searchInputEl])]),
      ...secondaryFilters,
    ]

  // The history list shares its scroller with paging, so the fill borrows the
  // ref the list already owns instead of nesting another node (see row-slider.tsx).
  // Only the rows near the viewport mount: the history grows by a page per
  // scroll, and each row carries a commit-graph SVG, so a long session would
  // otherwise hold every lane path of every commit in the DOM. Paging and the
  // row-slider fill measure against the same scroll box.
  const { setEl: trackList, viewport } = useViewportTracker()
  // (the chip sits directly above the history scroller — see historyBody)
  const attachList = useCallback((el: HTMLDivElement | null): void => {
    listRef.current = el
    trackList(el)
    trackWidth(el)
    setListEl((prev) => (prev === el ? prev : el))
  }, [listRef, trackList, trackWidth])
  const { tops, totalH } = useMemo(() => {
    const heights = rows.map(() => rowH)
    const all = buildTops(heights)
    return { tops: all, totalH: all[rows.length]! }
  }, [rows, rowH])
  const historyWindow = windowRange(tops, viewport.top, viewport.height > 0 ? viewport.height : VIEWPORT_FALLBACK, rowH * VOVERSCAN)
  useEffect(() => {
    if (!queryVisible || !canLoadMore || pageError !== null || listEl === null) return
    // Recheck after a scroll, a resize or a completed read. Measure the end
    // of the rows, not the footer: its controls must not delay early paging.
    const height = listEl.clientHeight
    if (height > 0 && listEl.scrollTop + height >= totalH - 240) loadMore()
  }, [queryVisible, canLoadMore, pageError, listEl, viewport, totalH, loadMore])

  const commitSlider = useRowSlider({
    activeSelector: '.gp-commit-row--active',
    // The mounted window is part of the inputs: the fill's anchor row can enter
    // or leave the DOM as the window slides, and its offset must be re-measured.
    deps: [selected?.hash ?? null, commits, compact, stacked, historyWindow.first, historyWindow.last],
    host: listRef,
  })
  const historyPageState = !pathSearchUnsupported && (showLoading || pageError !== null || hasMore)
    ? h('div', { key: 'page-state', className: commits.length === 0 ? 'gp-empty' : 'gp-history__footer' }, [
      h('span', { key: 'message', role: 'status', className: 'gp-history__page-status' }, showLoading
        ? [h('span', { key: 'dot', 'aria-hidden': 'true' }, h(StateDot, { state: 'ongoing', size: 12 })), t('common.loading')]
        : pageError !== null ? t('overview.loadFailed') : null),
      showLoading ? null : h('button', {
        key: 'action', type: 'button', className: 'gp-btn',
        disabled: pageError === null ? !canLoadMore : !queryVisible,
        onClick: pageError === null ? loadMore : () => void retry(),
      }, t(pageError === null ? 'common.loadMore' : 'common.retry')),
    ])
    : null
  const historyCol = h('div', { key: 'mid', className: 'gp-col gp-col--mid gp-history' }, [
    // Tight stacked only: the left column — repo list plus branch tree — names
    // the checkout whenever it stays in the band, so the bar would only repeat
    // it; the tier that moves the column behind the drawer needs this line.
    stacked && tight ? h(RepoBar, { key: 'repobar', snapshot, t }) : null,
    h('div', { key: 'tb', className: `gp-toolbar${stacked ? ' gp-toolbar--stacked' : ''}${tight ? ' gp-toolbar--drawer' : ''}`, ref: setSearchEl }, toolbarChildren),
    pathSearchUnsupported && !dismissedNotices.isDismissed('path-search-unsupported') ? h(NoticeBar, {
      key: 'path-unsupported', text: t('overview.searchPathUnsupported'), closeLabel: t('common.close'), status: true,
      onClose: () => dismissedNotices.dismiss('path-search-unsupported'),
    }) : null,
    exactPathEl,
    h('div', { key: 'list', className: 'gp-history__list', ref: attachList }, [
      commits.length === 0
        ? historyPageState === null && !pathSearchUnsupported ? h('div', { key: 'empty', className: 'gp-empty' }, t('overview.noResults')) : null
        : h('div', { key: 'vlist', className: 'gp-history__vlist', style: { height: totalH } }, [
          commitSlider.slider,
          ...rows.slice(historyWindow.first, historyWindow.last).map((row, k) => h('div', {
            key: row.commit.hash,
            className: 'gp-history__vrow',
            style: { top: tops[historyWindow.first + k], height: rowH },
          }, h(CommitRow, {
            row,
            selected: selected?.hash === row.commit.hash,
            // snapshot.head is Git's unique abbreviation; history uses full hashes.
            current: !snapshot.unborn && snapshot.head !== null && snapshot.head !== '' && row.commit.hash.startsWith(snapshot.head),
            gridTpl, laneCount, now, compact, stacked, rowH,
            showHash: columns.showHash, showAuthor: columns.showAuthor,
            // Keyed by hash, not closed over the row: a fresh closure per row would
            // defeat the memo and rebuild every row's graph on any hover.
            onSelect: selectCommit,
            onHoverEnter: detail.onHoverEnter, onHoverLeave: detail.onHoverLeave,
            menu: commitMenu,
            t,
          }))),
        ]),
      historyPageState,
    ]),
  ])

  // Changed-file summary (file count + colored +/- counts). Wide puts it above
  // the changed-file tree inside the detail column; compact has no room for a
  // second header row, so it rides the drill-in back bar instead — the caller
  // picks the class and the node is absent until the commit detail lands.
  const renderDetailSummary = (className: string): JSX.Element | null =>
    detail.detail !== null && detail.detail.stats.length > 0
      ? h('div', { className }, [
        h('span', { key: 'f' }, t('overview.changeSummary', { files: detail.detail.stats.length })),
        h('span', { key: 'sep', className: 'gp-detail__summary-sep' }, '·'),
        h('span', { key: 'a', className: 'gp-stats__add' }, `+${detail.detail.insertions}`),
        h('span', { key: 'd', className: 'gp-stats__del' }, `\u2212${detail.detail.deletions}`),
      ])
      : null

  // The right detail column body (changed files + message, or a placeholder) as
  // a keyed child array. Shared by the wide right column and the compact detail
  // pane. The container (.gp-detail) is supplied by each caller.
  // The changed-file rows travel between files like the other lists (see
  // row-slider.tsx); folding a directory moves them, so the tree is a dep.
  const detailSlider = useRowSlider({
    activeSelector: '.gp-tree-row--active',
    deps: [detail.fileDiff, fileTree],
  })
  // A truncated read must say so above the (incomplete) file list; dismissal is
  // per commit, so the next truncated commit announces itself again.
  const showTruncatedText = t('overview.showTruncated')
  const showTruncatedKey = `${selected?.hash ?? ''}\u0000${showTruncatedText}`
  const showTruncatedNotice = detail.detail !== null && detail.detail.truncated === true
    && !dismissedNotices.isDismissed(showTruncatedKey)
    ? h(NoticeBar, { key: 'show-truncated', text: showTruncatedText, closeLabel: t('common.close'), onClose: () => dismissedNotices.dismiss(showTruncatedKey) })
    : null
  const detailBody: JSX.Element[] = selected === null
    ? [h('div', { key: 'empty', className: 'gp-empty' }, [h(CommitIcon, { key: 'i', size: 20 }), t('overview.selectCommit')])]
    : [
      h('div', { key: 'files', className: 'gp-detail__files', ref: detailSlider.ref }, [
        detailSlider.slider,
        showTruncatedNotice,
        detail.detail === null
          ? h('div', { key: 'empty', className: 'gp-empty' }, detail.detailError ? t('overview.detailFailed') : t('common.loading'))
          : [
            compact ? null : renderDetailSummary('gp-detail__summary'),
            renderFileTree(fileTree, {
              activePath: detail.fileDiff?.path ?? null,
              openTitle: t('overview.openFileDiff'),
              onOpen: (path) => { if (selected !== null) void detail.openFileDiff(path, selected.hash, selected.shortHash) },
              collapsed: collapsedDirs,
              onToggleDir: toggleDir,
              expandLabel: t('overview.expandDir'),
              collapseLabel: t('overview.collapseDir'),
            }),
          ],
      ]),
      h('div', { key: 'msg', className: 'gp-detail__msg' }, [
        h('div', { key: 'subj', className: 'gp-detail__subject' }, selected.subject),
        h('div', { key: 'meta', className: 'gp-detail__meta' }, [
          h('span', { key: 'h', className: 'gp-commit-hash' }, selected.shortHash),
          h('span', { key: 'a' }, selected.author),
          h('span', { key: 't' }, absoluteDateTime(selected.dateIso)),
        ]),
        // Commit action area (low-frequency ops; shown only with a selection).
        // Tags get their own wrapping row of deletable chips, rendered only when
        // the commit carries any; the revert / reset / create-tag buttons sit on
        // a separate row below so many or long tags never crowd the actions.
        h('div', { key: 'ops', className: 'gp-detail__ops' }, (() => {
          const tagRefs = selected.refs.filter((r) => r.kind === 'tag')
          return [
            tagRefs.length > 0 ? h('div', { key: 'tags', className: 'gp-detail__tags' }, tagRefs.map((r) => h('span', { key: `tag-${r.name}`, className: 'gp-ref-chip gp-ref-chip--tag gp-ref-chip--del', title: r.name }, [
              h(TagIcon, { key: 'i', size: 11 }),
              h('span', { key: 'n', className: 'gp-detail__tagname' }, r.name),
              h('button', { key: 'x', type: 'button', className: 'gp-ref-chip__x', title: t('tag.deleteOne', { name: r.name }), onClick: () => { setOpError(null); setTagToDelete(r.name) } }, h(CloseIcon, { size: 11 })),
            ]))) : null,
            h('div', { key: 'actions', className: 'gp-detail__actions' }, [
              h('button', { key: 'revert', type: 'button', className: 'gp-btn gp-btn--sm', title: t('overview.revert'), onClick: () => { setOpError(null); setRevertTarget({ hash: selected.hash, shortHash: selected.shortHash, subject: selected.subject }) } }, [h(RevertIcon, { key: 'i', size: 12 }), t('overview.revert')]),
              h('button', { key: 'reset', type: 'button', className: 'gp-btn gp-btn--sm', title: t('overview.reset'), onClick: () => { setOpError(null); onResync(); setResetTarget({ hash: selected.hash, shortHash: selected.shortHash, subject: selected.subject }) } }, [h(ResetIcon, { key: 'i', size: 12 }), t('overview.reset')]),
              h('button', { key: 'addtag', type: 'button', className: 'gp-btn gp-btn--sm', title: t('overview.createTag'), onClick: () => { setOpError(null); setTagForm({ hash: selected.hash, shortHash: selected.shortHash }) } }, [h(TagIcon, { key: 'i', size: 12 }), t('overview.createTag')]),
            ]),
          ]
        })()),
        detail.detail !== null && detail.detail.body !== '' ? h('pre', { key: 'body', className: 'gp-detail__body' }, detail.detail.body) : h('div', { key: 'nb', className: 'gp-empty' }, t('overview.noMessage')),
      ]),
    ]

  // Stacked: a tall narrow sidebar spends its height instead of drilling. The
  // top band keeps the wide layout's first two columns — the complete branch
  // list (filter + switch + browse) beside the history — and the commit detail
  // spans the full width below. Selecting a row updates the detail in place.
  // Tight (≤ STACKED_TIGHT_BP): the branch column leaves the flex flow for a
  // drawer over the history — collapsed by default, so the history gets the
  // whole band until the toggle, the backdrop or Escape brings the column back.
  // The repository list leads whichever surface carries the branch tree — the
  // wide left column, the stacked band (or its drawer), the compact drawer or
  // sheet — so every layout switches checkouts from the same place.
  const reposBlock = repositories === undefined
    ? null
    : h(ReposSection, { key: 'repos', choices: repositories.choices, current: repositories.current, snapshot, onChoose: repositories.onChoose, collapsed: repositories.collapsed ?? false, onToggleCollapse: repositories.onToggleCollapse, rowMenu: repositories.rowMenu, workspaceHint: repositories.workspaceHint, worktreesFailed: repositories.worktreesFailed, onEnableWorkspace: repositories.onEnableWorkspace, workspaceEnabling: repositories.workspaceEnabling, workspaceFailed: repositories.workspaceFailed, onRetryWorkspace: repositories.onRetryWorkspace, workspaceWorking: repositories.workspaceWorking, query: repositories.query ?? '', onQueryChange: repositories.onQueryChange, truncated: repositories.truncated ?? false, t })

  if (stacked) {
    const branchList = h(BranchScroll, { key: 'scroll', tree, treeError, activeRef: filter.ref, closed: closedSections, cbs: {
      onFilter: (ref) => setRef(ref),
      switchOptions,
      switchBusy,
      busy: opInFlight,
      flowSupported,
      openFlow,
      onSwitch: openSwitch,
      onToggle: toggleSection,
      onRetry: reloadTree,
      menu: branchMenu,
            t,
    }, trees: branchTrees })
    const status = renderStatusBar(snapshot, statusCbs)
    const leftChildren: JSX.Element[] = [
      reposBlock,
      branchList,
      status,
    ].filter((node): node is JSX.Element => node !== null)
    const topChildren: JSX.Element[] = tight
      ? [
        // Backdrop first (click the blank band to dismiss), then the drawer
        // above it, then the history it covers — z-index lives in stacked.ts.
        ...renderBranchDrawer({
          open: drawerOpen, id: drawerId, className: 'gp-col gp-col--left gp-drawer',
          rootRef: drawerRootRef, closeRef: drawerCloseRef, toggleRef: drawerToggleRef,
          onClose: () => setDrawerOpen(false), children: leftChildren, t,
        }),
        historyCol,
      ]
      : [h('div', { key: 'left', className: 'gp-col gp-col--left' }, leftChildren), historyCol]
    return h('div', { className: 'gp-overview gp-overview--stacked' }, [
      fileDiffModal,
      ...opModals,
      ...flowDialogs,
      h('div', { key: 'top', className: 'gp-overview__top', style: { flex: `0 0 ${split.pct}%` } }, topChildren),
      h('div', {
        key: 'split', className: 'gp-resizer gp-resizer--row', role: 'separator',
        'aria-orientation': 'horizontal',
        ...split.dividerProps,
      }),
      h('div', { key: 'detail', className: 'gp-col gp-col--mid gp-detail' }, detailBody),
    ])
  }

  // Compact: a single column that drills from the history list into the commit
  // detail; the branch filter is a bottom sheet on a desktop-sized screen and
  // the left drawer on a phone (branchDrawer). No hover card (tap drills in).
  // The header spends its row on the back button + the change summary: the
  // short hash it used to carry is already in the commit-row meta and in the
  // message meta below, so repeating it here only cost the second row.
  if (compact) {
    // The phone's drawer overlays the whole tab: the compact root is its
    // containing block, so it covers the status-bar footer too. Picking a ref or
    // a switch target closes it and returns to the filtered history at once.
    const drawerChildren: JSX.Element[] = branchDrawer
      ? renderBranchDrawer({
        open: drawerOpen, id: drawerId, className: 'gp-col gp-drawer',
        rootRef: drawerRootRef, closeRef: drawerCloseRef, toggleRef: drawerToggleRef,
        onClose: () => setDrawerOpen(false),
        children: [
          ...(reposBlock === null ? [] : [reposBlock]),
          h(BranchScroll, { key: 'scroll', tree, treeError, activeRef: filter.ref, closed: closedSections, cbs: {
            onFilter: (ref) => { setRef(ref); setDrawerOpen(false) },
            switchOptions,
            switchBusy,
            busy: opInFlight,
            flowSupported,
            openFlow,
            onSwitch: (option) => { setDrawerOpen(false); openSwitch(option) },
            onToggle: toggleSection,
            onRetry: reloadTree,
            menu: branchMenu,
                  t,
          }, trees: branchTrees }),
        ],
        t,
      })
      : []
    return h('div', { className: 'gp-overview gp-overview--compact' }, [
      fileDiffModal,
      ...opModals,
      ...flowDialogs,
      pane === 'detail'
        ? h('div', { key: 'detail', className: 'gp-col gp-col--mid gp-detail' }, [
          h('div', { key: 'back', className: 'gp-subhead' }, [
            h('button', { key: 'b', type: 'button', className: 'gp-subhead__back', onClick: () => setPane('list') }, [h(ArrowLeftIcon, { key: 'i', size: 14 }), t('overview.backToList')]),
            renderDetailSummary('gp-detail__summary gp-detail__summary--inline'),
          ]),
          ...detailBody,
        ])
        : historyCol,
      renderStatusBar(snapshot, statusCbs),
      ...drawerChildren,
      sheetOpen ? renderBranchSheet(tree, treeError, filter.ref, closedSections, {
        onFilter: (ref) => { setRef(ref); setSheetOpen(false) },
        switchOptions,
        switchBusy,
        busy: opInFlight,
        flowSupported,
        openFlow,
        onSwitch: (option) => { setSheetOpen(false); openSwitch(option) },
        onToggle: toggleSection,
        onRetry: reloadTree,
        onClose: () => setSheetOpen(false),
        menu: branchMenu,
              t,
      }, branchTrees, reposBlock) : null,
    ])
  }

  return h('div', { className: 'gp-overview' }, [
    // file-diff modal (click a changed file in the right column)
    fileDiffModal,
    ...opModals,
    ...flowDialogs,
    // left: branches (scroll) + a fixed status bar footer (repo link + sync)
    h('div', { key: 'left', className: 'gp-col gp-col--left', style: { flex: `0 0 ${leftCol.width}px` } }, [
      reposBlock,
      h(BranchScroll, { key: 'scroll', tree, treeError, activeRef: filter.ref, closed: closedSections, cbs: {
        onFilter: (ref) => setRef(ref),
        switchOptions,
        switchBusy,
        busy: opInFlight,
        flowSupported,
        openFlow,
        onSwitch: openSwitch,
        onToggle: toggleSection,
        onRetry: reloadTree,
        menu: branchMenu,
              t,
      }, trees: branchTrees }),
      renderStatusBar(snapshot, statusCbs),
    ]),
    leftCol.divider,
    // middle: history
    historyCol,
    rightCol.divider,
    // right: detail
    h('div', { key: 'right', className: 'gp-col gp-col--right gp-detail', style: { flex: `0 0 ${rightCol.width}px` } }, detailBody),
    // read-only preview of the hovered commit's message (the detail pane owns
    // the complete text)
    tipSuppressed ? null : renderCommitPreview(detail.hover, detail.hoverBody, detail.hoverError, t, detail.onHoverLeave),
  ])
}
