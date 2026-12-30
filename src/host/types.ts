/**
 * dsh-git-panel host wire data model — the authoritative type source.
 * The client half (src/client/rpc.ts) reuses these types directly, so the
 * wire contract has a single definition and cannot drift.
 */

// ── endpoints ────────────────────────────────────────────────────────────

/**
 * The `@Remote` methods of the host service, in declaration order.
 *
 * The wire endpoint is `<SERVICE_KEY>/<method>`, dispatched by typert's SRC
 * reflection: the Gateway reads each host method's parameter list from its
 * source text, so the parameter NAMES are the wire argument keys. The client
 * therefore sends every request as `{ args: { request } }`, and this list is
 * what keeps the two halves naming the same seven endpoints — a client method
 * outside it fails typecheck, and `test/unit/plugin-contract.test.mjs` pins
 * one host method (with a `request` first parameter) per entry.
 */
export const REMOTE_METHODS = [
  'snapshot', 'run', 'query', 'suggest', 'version', 'openFile', 'writeFile',
] as const

/** One endpoint name from {@link REMOTE_METHODS}. */
export type RemoteMethod = (typeof REMOTE_METHODS)[number]

// ── snapshot ─────────────────────────────────────────────────────────────

/** Diff layout: `unified` = single inline column, `split` = side-by-side. */
export type DiffViewMode = 'unified' | 'split'

/** Changes-list presentation: `flat` = one row per file, `tree` = rows nested
 * under directory nodes. */
export type ChangesViewMode = 'flat' | 'tree'

/** Commit-graph line style: `compact` = converge a shared ancestor into one
 * lane (git log --graph); `parallel` = keep each merge's first parent in its
 * own lane, converging only at the ancestor (VSCode / GUI tools). */
export type GraphStyle = 'compact' | 'parallel'

/** Panel font-size step: -1 smaller, 0 default, +1 larger (CSS zoom on .gp-panel). */
export type FontDelta = -1 | 0 | 1

/**
 * Where the Git panel is mounted: the conversation's view tab (`tab`), the
 * right sidebar's page type (`sidebar`), or both (`all`). The client half
 * resolves the effective mount from this preference and what the running
 * harness actually offers (ADR-0022).
 */
export type GitPanelPlacement = 'all' | 'tab' | 'sidebar'

/** Every appearance, in the settings form's order. The single value list for
 * both halves: the union below, the schema factory, the wire decoders and the
 * form all derive from it, so a new appearance cannot be added to one and
 * forgotten in another. */
export const MARKER_STYLES = ['off', 'pill', 'color', 'plain'] as const

/**
 * Input-bar marker appearance (issue #165): `off` hides it (the Git tab keeps
 * its status dot), `pill` is the bordered capsule, `color` drops the capsule
 * chrome but keeps the repo/branch colours, `plain` drops the colours too.
 * In the inline marker only `color` / `plain` render the leading context icon;
 * the above-composer row always shows it.
 */
export type MarkerStyle = (typeof MARKER_STYLES)[number]

/** Narrow an arbitrary wire/profile value to a known appearance. */
const MARKER_STYLE_SET: ReadonlySet<unknown> = new Set<unknown>(MARKER_STYLES)
export function isMarkerStyle(value: unknown): value is MarkerStyle {
  return MARKER_STYLE_SET.has(value)
}

/**
 * Where the input marker renders: inside the composer toolbar (`inline`, the
 * original position) or on its own quiet row above the composer card
 * (`above`). The value list is shared by both halves so the schema, the
 * settings form and the wire-free client store cannot drift apart.
 */
export const MARKER_POSITIONS = ['inline', 'above'] as const
export type MarkerPosition = (typeof MARKER_POSITIONS)[number]

const MARKER_POSITION_SET: ReadonlySet<unknown> = new Set<unknown>(MARKER_POSITIONS)
export function isMarkerPosition(value: unknown): value is MarkerPosition {
  return MARKER_POSITION_SET.has(value)
}

/**
 * What the marker names: both halves (`full`, the original `<repo> (<branch>)`
 * reading), only the branch (`branch`), or only the checkout directory
 * (`repo`). A linked worktree already names the checkout by its branch, so its
 * `(worktree)` kind suffix stays in the full and branch modes.
 */
export const MARKER_CONTENTS = ['full', 'branch', 'repo'] as const
export type MarkerContent = (typeof MARKER_CONTENTS)[number]

const MARKER_CONTENT_SET: ReadonlySet<unknown> = new Set<unknown>(MARKER_CONTENTS)
export function isMarkerContent(value: unknown): value is MarkerContent {
  return MARKER_CONTENT_SET.has(value)
}

/**
 * Diff context (-U) values shared by both halves. `DEFAULT` matches git's own
 * default and is what the host applies when a request omits `context`.
 * `MAX` is the host's clamp ceiling. `EXPAND` is what the "expand all" button
 * asks for: deliberately bounded, because a -U window wide enough to cover a
 * huge file makes the host emit that whole file as one hunk — megabytes of
 * text, and past the runner's stdout cap a silently truncated diff. Whatever
 * the window does not reach stays a collapsed gap the view reveals on demand.
 */
export const DIFF_CONTEXT_DEFAULT = 3
export const DIFF_CONTEXT_MAX = 100000
export const DIFF_EXPAND_CONTEXT = 2000

/**
 * Lines one `file-lines` request may return. A collapsed gap asks for a range
 * keyed by its own line count, and the count comes from the file: without a cap
 * a single "expand all" read a whole 30 MB file into one RPC reply. The client
 * asks again with the next start while `eof` is false, so the pane still fills.
 */
export const FILE_LINES_MAX_LINES = 5000

/**
 * Ceiling for the working-file read behind `file-lines` (the on-demand
 * expansion). Expansion has to read the file to slice lines out of it, so this
 * is deliberately above the count-read ceiling; a file past it reports no lines
 * rather than pulling gigabytes through the host. The reply itself is bounded
 * by `FILE_LINES_MAX_LINES` and the config byte cap.
 */
export const FILE_LINES_READ_MAX = 32 * 1024 * 1024

/** The optional file-browser gutter is bounded independently of the preview. */
export const FILE_LINE_CHANGES_MAX_BYTES = 1024 * 1024
export const FILE_LINE_CHANGES_MAX_LINES = 10_000

/**
 * Lines one `blame` request may cover. The command walks the file's whole
 * history and prints a header per run of lines, so its cost grows with both:
 * the largest file this still allows (about ten thousand lines, ~1,200
 * commits) answers in about 1.5 s, which is the most a hover may cost. A
 * longer file reports no blame instead of a multi-second wait on every hover.
 */
export const BLAME_MAX_LINES = 10_000

/**
 * Ceiling for the working-file read taken only to count the diff's new-side
 * lines. That count decides whether hidden context follows the last hunk, so it
 * is read on every diff query — including the changes tab's poll while a diff is
 * open — where a full read would be wasted work; `file-lines` reads up to
 * FILE_LINES_READ_MAX instead. Above this size the count reports 0 (unknown)
 * and no trailing control is offered.
 */
export const DIFF_COUNT_READ_MAX = 8 * 1024 * 1024

/** Hard ceiling for a `fullChanges` snapshot (the client's "expand all"):
 * well above the default `maxChanges` (1000) so a big-but-sane change set
 * expands completely, while an absurd one stays bounded on the wire. */
export const FULL_CHANGES_MAX = 10_000

/** Wire request: the browser sends only session identity, never a path.
 * `fullChanges` asks the host to skip the `maxChanges` slice (still bounded
 * by `FULL_CHANGES_MAX`) so the client can expand a truncated list once. */
export interface GitSnapshotRequest {
  readonly sessionId: string
  readonly fullChanges?: boolean
  /** Which repository to sample (GitRepoEntry.path); absent = the default one,
   * i.e. what the cwd's own `git rev-parse` resolves. */
  readonly repo?: string
}

export type GitSnapshotResult =
  | { readonly ok: true; readonly value: GitSnapshot }
  // `markerStyle` rides the failure (not every member of GitFailure) so the
  // degraded marker can pick its appearance without a snapshot. Absent on older
  // hosts → the client keeps the pill look. It never hides anything: the off
  // preference still travels as `showInputPill` on the not-a-git-repo member.
  | { readonly ok: false; readonly error: GitFailure; readonly markerStyle?: MarkerStyle }

export type GitFailure =
  | { readonly code: 'cwd-unavailable'; readonly sessionId: string }
  | { readonly code: 'not-a-git-repo'; readonly cwd?: string; readonly showInputPill?: boolean }
  // A repository selector (GitRepoEntry.path) that no longer resolves: outside
  // the cwd, deleted, not a work-tree top, or bare. The client re-lists the
  // repositories and falls back to the workspace one. `unverified` marks a
  // refusal a door that could have admitted the selector never answered (the
  // worktree records could not be read, or the `.code-workspace` allow-list
  // could not be built), so the selector may still exist: the client falls
  // back for now but keeps the remembered pick. A selector that resolves to no
  // directory outside the cwd is always definitive. Absent = a definitive
  // refusal (and on older hosts).
  | { readonly code: 'invalid-repo'; readonly cwd?: string; readonly unverified?: true }
  // git not installed / not on PATH: the spawn itself failed, so neither the
  // work-tree root nor repo membership can be learned from git. `cwd` carries
  // the session directory (so the browser can still file-browse it); `isGitRepo`
  // is a filesystem-only probe (`.git` found walking up) telling the client
  // whether to surface the "git not installed" notice (inside a repo) or
  // degrade silently to the file browser (outside one).
  | { readonly code: 'git-unavailable'; readonly detail: string; readonly cwd?: string; readonly isGitRepo?: boolean }
  // A probe that ran but did not produce a trustworthy repository state
  // (spawned git returned a failure instead of a definite answer).
  | { readonly code: 'git-error'; readonly message?: string }
  | { readonly code: 'timeout' }
  | { readonly code: 'cancelled' }

/** Host classification for a remote URL (drives the status-bar icon). */
export type RemoteHostKind = 'github' | 'gitlab' | 'gitee' | 'bitbucket' | 'other'

/** The repository's primary remote (origin, else the first remote). */
export interface GitRemote {
  /** Remote name (`origin`, or the first configured remote). */
  readonly name: string
  /** The configured fetch URL, verbatim (ssh/scp/https/git form). */
  readonly url: string
  /** A browsable https URL for the repo page; null when unparseable. */
  readonly webUrl: string | null
  /** The remote hostname (e.g. `github.com`); null when unparseable. */
  readonly host: string | null
  /** Known-host classification, for the status-bar icon. */
  readonly hostKind: RemoteHostKind
}

/** Why the change list is incomplete: capped at `maxChanges`, or the status
 * stream itself was clipped (a lossy read drops the head). */
export type TruncationReason = 'cap' | 'lossy'

/** Immutable snapshot of one repository's status at `checkedAt`. */
export interface GitSnapshot {
  /** Realpath of the repository root (work tree top). */
  readonly root: string
  /** Which checkout this root is: a repository's primary work tree (`main`) or
   * one of its linked worktrees (`linked`). Absent on hosts that predate the
   * field and whenever git cannot answer → the client treats it as `main`.
   * Same vocabulary as the repository rows' `role` (`GitRepoEntry.role`), which
   * classifies each row of the list; these two are named apart because one is
   * the checkout a snapshot is about and the other a list item. The pill names
   * a primary checkout by its directory and a linked worktree by its branch, so
   * it must not infer this from the path. */
  readonly checkoutRole?: 'main' | 'linked'
  /** Current branch name; null when detached. */
  readonly branch: string | null
  /** Short HEAD hash; null when the repository has no commits (unborn). */
  readonly head: string | null
  /** True when the repository has no commits yet. */
  readonly unborn: boolean
  /** staged + modified + untracked > 0. */
  readonly dirty: boolean
  readonly staged: number
  readonly modified: number
  readonly untracked: number
  readonly ahead: number
  readonly behind: number
  /** True when the current branch tracks an upstream (@{upstream} resolves). */
  readonly hasUpstream: boolean
  /** Every remote whose same-named branch points at HEAD, in `git remote -v`
   * order; empty otherwise. Local refs only (no network). Absent on hosts that
   * predate the `set-upstream` action → read as empty, so the client keeps
   * offering `publish`. The client opens one chooser for this list (origin
   * preselected) and sends the chosen name as the `set-upstream` action's
   * `remote`. */
  readonly remoteCandidates?: readonly GitRemote[]
  /** The repository's primary remote; null when none is configured. */
  readonly remote: GitRemote | null
  /** Configured push destinations, names only. Absent when the local probe
   * could not supply the list or the host predates single-tag push. */
  readonly pushRemotes?: readonly string[]
  readonly lastCommit: GitCommit | null
  readonly changes: readonly GitChange[]
  /** Bounded, host-verified alternate spellings for Files status decoration,
   * including directory prefixes. Both paths are relative to `root`. Not an
   * action path or proof of authorization; absent means exact matching only. */
  readonly worktreePathAliases?: readonly { readonly gitPath: string; readonly worktreePath: string }[]
  /** Working-tree statistics for the changes-page header (single source). */
  readonly stats: WorktreeStats
  /** True when the change list is incomplete (capped or clipped). */
  readonly truncated: boolean
  /** Which limit produced `truncated`; absent on older hosts. */
  readonly truncatedReason?: TruncationReason
  /** True when untracked files fell back to git's collapsed `?? dir/` entries
   * because expanding them would overflow `maxChanges` (or the status stream).
   * Older hosts never set it. */
  readonly untrackedCollapsed?: boolean
  /** Polling interval the client should use after this snapshot (0 = off). */
  readonly refreshIntervalMs: number
  /** Whether the input-bar git marker pill should render (user preference). */
  readonly showInputPill: boolean
  /** Marker appearance preference; absent on older hosts → the client reads
   * `showInputPill` alone and keeps the pill look. */
  readonly markerStyle?: MarkerStyle
  /** Whether the Git Flow entries render at all (user preference). Absent on
   * older hosts, which had no such switch: the client keeps them visible and
   * still requires `capabilities.flow`. */
  readonly flowEnabled?: boolean
  /** Default diff layout the views open with (user preference). */
  readonly defaultDiffView: DiffViewMode
  /** Changes-list presentation (user preference); absent on older hosts →
   * flat, the behaviour they shipped with. */
  readonly changesView?: ChangesViewMode
  /** Commit-graph line style (user preference). */
  readonly graphStyle: GraphStyle
  /** Panel font-size step (user preference). */
  readonly fontDelta: FontDelta
  /** Whether the commit box shows the AI-suggest button (user preference). */
  readonly suggestEnabled: boolean
  /** Whether the repository list probes worktrees and nested repositories
   * (user preference). Absent on older hosts. */
  readonly detectCheckouts?: boolean
  /** Whether the panel follows the session's live working directory into
   * another checkout of its own repository (user preference). Absent on older
   * hosts → off, the manual switching those hosts shipped with. */
  readonly followSessionCheckout?: boolean
  /** Ceiling for the repository list (user preference, REPO_LIMITS). Business
   * state like `detectCheckouts`: the client re-answers the list when it
   * changes. Absent on older hosts → the client keeps the last list. */
  readonly repoLimit?: number
  /** Whether the file browser follows repository switches (user preference);
   * absent on older hosts → off, the browser stays at the project root. */
  readonly filesFollowRepo?: boolean
  /** Whether picking a repository folds the repository list (user preference);
   * absent on older hosts → off, the list stays open. */
  readonly collapseReposOnPick?: boolean
  /** Whether allow-listed files may be edited in the file browser (user
   * preference). Absent on older hosts, which have no write endpoint either:
   * the client then offers no edit button (`file-content.edit` is absent too). */
  readonly allowFileEdit?: boolean
  /** Whether the file browser folds Java/Kotlin package paths (user
   * preference). Absent on older hosts, which always show the physical tree. */
  readonly compactPackages?: boolean
  /** Whether the file browser offers Git blame (user preference). Absent on
   * older hosts, which have no blame query either. */
  readonly filesBlame?: boolean
  /**
   * Query features this host implements. Absent on hosts that predate them
   * (older than the compare/history feature): the client hides the menu entries
   * instead of asking, because an old host reads an unknown `base` as a
   * work-tree diff and would answer with the wrong content rather than fail.
   */
  readonly capabilities?: {
    readonly revDiff?: true
    readonly pathHistory?: true
    /** `commit-checkout` runs here. An older host has no such action, so the
     * client does not offer the entry rather than sending it and failing. */
    readonly commitCheckout?: true
    /** `branch-delete` runs here (same reasoning as `commitCheckout`). */
    readonly branchDelete?: true
    /** `branch-delete-remote` runs here. Kept separate from `branchDelete`:
     * deleting on a server is a network write and the client gates it alone. */
    readonly remoteBranchDelete?: true
    /** Supports single-tag push and follows annotated tags on push/publish. */
    readonly tagPush?: true
    /** `branch-create` runs here (same reasoning as `commitCheckout`). */
    readonly branchCreate?: true
    /** `branch-merge` runs here. */
    readonly branchMerge?: true
    /** `cherry-pick` runs here. */
    readonly cherryPick?: true
    /** `pull-merge` runs here: fetch the upstream and merge it into HEAD (the
     * merge half of a diverged sync). An older host has no such action, so the
     * client keeps the diverged state without an upload control instead of
     * sending an action the host would reject. */
    readonly syncMerge?: true
    /** The `flow-start` / `flow-finish` / `flow-integrate` actions run here.
     * An older host has no such actions, so the client hides the Git Flow
     * entries rather than sending a value it would reject. */
    readonly flow?: true
    /** `flow-start` honours `worktree`: the branch is created as a linked
     * worktree under `.agents/worktrees/` instead of being checked out here.
     * An older host would read the field as absent and switch this checkout,
     * which is the opposite of what the dialog promised, so the client hides
     * the option instead of offering it silently. */
    readonly flowWorktree?: true
    /** The `blame` query runs here. An older host has no such query, so the
     * client offers no blame instead of sending a kind it would reject. */
    readonly blame?: true
  }
  /** SHA-256 of the final business snapshot, excluding checkedAt and itself.
   * Optional for compatibility with hosts that do not provide fingerprints. */
  readonly stateFingerprint?: string
  /** Epoch millis of the snapshot. */
  readonly checkedAt: number
}

export interface GitCommit {
  readonly hash: string
  readonly shortHash: string
  readonly subject: string
  readonly author: string
  readonly dateIso: string
}

/** One node of the commit graph's raw ancestry: a full hash and its raw parent
 * hashes. `parents` is empty for a true root — and equally for a shallow
 * boundary, which git cannot tell apart from a root. */
export interface GitGraphNode {
  readonly hash: string
  readonly parents: readonly string[]
}

/** A commit with parent links and ref decorations (graph rendering). */
export interface GraphCommit extends GitCommit, GitGraphNode {
  readonly refs: readonly GitRef[]
}

export interface GitRef {
  readonly kind: 'branch' | 'remote' | 'tag'
  readonly name: string
  /** True for the `HEAD -> name` current branch. */
  readonly head: boolean
}

export type GitChangeStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'conflicted'
  | 'typechange'

/**
 * One changed-file entry. A mixed porcelain XY (e.g. MM/AM) is split into two
 * entries: a `staged: true` side (X column) and a `staged: false` side (Y
 * column), so the UI can list "Staged" vs "Changes" IDE-style.
 */
export interface GitChange {
  readonly path: string
  readonly status: GitChangeStatus
  readonly staged: boolean
  readonly isDirectory: boolean
  /**
   * Path the entry was renamed / copied from, on the side that carries the
   * rename. Git only reports it for the index: an unstaged move arrives as a
   * deletion plus an untracked file. Older hosts never set it.
   */
  readonly oldPath?: string
}

// ── actions (run endpoint) ────────────────────────────────────────────────

/** The three short-lived Git Flow branches (branch-name convention). */
export type FlowKind = 'feature' | 'hotfix' | 'release'
export const FLOW_KINDS: readonly FlowKind[] = ['feature', 'hotfix', 'release']

/** How a finished flow is integrated into its target branch. */
export type FlowStrategy = 'merge' | 'squash' | 'rebase'

/**
 * Where a `flow-start` with `worktree` puts the checkout, relative to the
 * repository's primary work tree: the directory dsh's own worktree service
 * configures by default, so a flow branch created here is one `enter_worktree`
 * away and the dialog can name the directory before it exists. Both halves read
 * this constant; the host still re-validates the branch as a relative path.
 */
export const FLOW_WORKTREE_POOL = '.agents/worktrees'

export type GitAction =
  | { readonly kind: 'stage'; readonly paths: readonly string[] }
  | { readonly kind: 'stage-all' }
  | { readonly kind: 'unstage'; readonly paths: readonly string[] }
  | { readonly kind: 'unstage-all' }
  | { readonly kind: 'discard'; readonly paths: readonly string[] }
  // Discard every working-tree change in one action, with no path list on the
  // wire: the host re-runs status itself and refuses when the status stream was
  // lossy (it cannot honestly claim "all" over an incomplete read). The
  // confirmation UI shows the counts the snapshot already carries.
  | { readonly kind: 'discard-all' }
  | {
    readonly kind: 'commit'
    readonly message: string
    /** Commit only these paths; absent/empty commits everything staged. */
    readonly paths?: readonly string[]
    /**
     * A subset of `paths` committed from the index rather than the work tree.
     * The changes list selects a side: only a `:s` pick means "what is staged",
     * and re-staging the path would fold unstaged hunks in (undoing a partial
     * `git add -p`). Absent → every path is staged from the work tree, which is
     * the behaviour of older clients.
     */
    readonly indexOnly?: readonly string[]
    /** True → git commit --amend (replace the previous commit). */
    readonly amend?: boolean
  }
  // Switch the work tree to `name`. `createFrom` (a remote-tracking ref such as
  // `origin/x`) means the local branch does not exist yet: it is created from
  // that ref and set to track it (`git checkout -b x --track origin/x`) instead
  // of detaching HEAD on the remote ref. `stashMessage` is the dirty-work-tree
  // path: the local changes are stashed first (labelled with that message) so
  // the switch can proceed — the UI only offers it on explicit user choice.
  | {
    readonly kind: 'branch-checkout'
    readonly name: string
    readonly createFrom?: string
    readonly stashMessage?: string
  }
  | { readonly kind: 'fetch' }
  // Fast-forward-only pull of the current branch from its upstream. `--ff-only`
  // refuses when local and remote diverged, so it can only ever advance the
  // branch to the remote tip (never a merge/rebase) — the safe "catch up to
  // remote" the UI offers when the branch is strictly behind.
  | { readonly kind: 'pull-ff' }
  // Fetch the current branch's upstream and merge it into HEAD (the merge half
  // of a diverged sync; the client follows a successful reply with `push`).
  // A merge is additive: it creates a merge commit and never rewrites either
  // side. The host resolves `@{upstream}` itself (no ref crosses the wire),
  // refuses when a merge/rebase/cherry-pick is already in progress, and aborts
  // a conflict back to the pre-merge state (`merge-conflict` / `merge-stuck`).
  | { readonly kind: 'pull-merge' }
  // Normal `git push --follow-tags` (never --force).
  // The UI offers it only when the branch is strictly ahead (ahead>0, behind=0),
  // so the push can only fast-forward the remote; a diverged branch is refused
  // by the remote and never offered.
  | { readonly kind: 'push' }
  // `git push --follow-tags -u <remote> HEAD` publishes the new
  // remote branch (named after the current one) and sets it as upstream. The
  // remote name comes from the primary-remote the client already holds; the host
  // revalidates it. Offered only when the branch has no upstream yet.
  | { readonly kind: 'publish'; readonly remote: string }
  // Attach the current branch to the same-named branch that already exists on
  // one of the candidate remotes: `git branch --set-upstream-to
  // refs/remotes/<remote>/<name>`. No push and no network — offered when at
  // least one remote's same-named branch points at HEAD and only the local
  // tracking config is missing. The client chooses among the candidates (origin
  // preselected); the branch is resolved from HEAD on the host and only the
  // chosen remote name crosses the wire.
  | { readonly kind: 'set-upstream'; readonly remote: string }
  // Tag write operations (issue #12). `message` non-empty → annotated tag (-a).
  | { readonly kind: 'tag-create'; readonly name: string; readonly commit: string; readonly message?: string }
  | { readonly kind: 'tag-delete'; readonly name: string }
  /** Push exactly one local tag to a named, configured remote, without force. */
  | { readonly kind: 'tag-push'; readonly name: string; readonly remote: string; readonly expectedRoot: string }
  // Delete one *local* branch. `force` (git's `-D`) is only ever sent after the
  // user acknowledged that the branch has unmerged commits; the first attempt is
  // always the safe `-d`, which git refuses for a branch not fully merged. The
  // remote side is never touched.
  | { readonly kind: 'branch-delete'; readonly name: string; readonly force?: boolean }
  // Delete one remote branch: `git push --delete <remote> refs/heads/<branch>`.
  // The wire names the *full remote-tracking ref* (`refs/remotes/origin/x`); the
  // host resolves remote + branch against the configured remotes instead of
  // splitting at a slash, because a remote name may itself contain one. Nothing
  // local is deleted: the local branch (if any) and its commits stay.
  | { readonly kind: 'branch-delete-remote'; readonly ref: string }
  // Create one local branch at `start` **without switching to it** (issue #118):
  // a pure ref write like `tag-create`, so it goes through the ref-op path.
  // `start` is the full ref when the row carries one (`refs/heads/x`,
  // `refs/remotes/o/x`), a full commit hash from a commit row — never a bare
  // short name, which git could resolve to a same-named tag.
  | { readonly kind: 'branch-create'; readonly name: string; readonly start: string }
  // Merge `name` into the current branch (`git merge <name>`; fast-forward when
  // possible, a merge commit otherwise — never --no-ff/--rebase/--force). The
  // wire carries the full ref when the row has one, keeping a same-named tag or
  // branch out of the ambiguity. On conflict the host aborts the merge (the
  // panel has no conflict UI) and reports `merge-conflict` / `merge-stuck`.
  | { readonly kind: 'branch-merge'; readonly name: string }
  // Apply one commit's change onto the current branch as a new commit
  // (`git cherry-pick <commit>`). Same conflict contract as `branch-merge`.
  | { readonly kind: 'cherry-pick'; readonly commit: string }
  // Stash operations (issue #12). `index` is the stash stack position (0 = top);
  // `sha` is the stash commit the client saw, so the host can reject a stale
  // index (the stack may have shifted under a shared worktree) before acting.
  | { readonly kind: 'stash-push'; readonly message?: string }
  | { readonly kind: 'stash-apply'; readonly index: number; readonly sha: string }
  | { readonly kind: 'stash-pop'; readonly index: number; readonly sha: string }
  | { readonly kind: 'stash-drop'; readonly index: number; readonly sha: string }
  // Commit undo operations (issue #12 P2). `revert` appends a reverse commit
  // (keeps the work tree); `reset` moves the current branch HEAD to `commit`.
  // `hard` additionally discards every uncommitted change — the one mode that
  // can wipe in-flight work (incl. the dsh AI's), so the UI gates it hardest.
  | { readonly kind: 'revert'; readonly commit: string }
  | { readonly kind: 'reset'; readonly commit: string; readonly mode: ResetMode }
  // Detach HEAD at one commit (`git checkout <commit> --`). Nothing in the work
  // tree is discarded; the branch simply stops being checked out, and the status
  // bar says so.
  | { readonly kind: 'commit-checkout'; readonly commit: string }
  // ── Git Flow (branch-name convention, no `git flow` CLI) ────────────────
  // Start `feature/…`, `hotfix/…` or `release/…` from `base` and switch to it.
  // The first feature start creates `develop` from `base` when the checkout has
  // none. The host re-checks the prefix against `flow`, refuses a taken name,
  // and resolves `base` as a local branch (never a tag of the same name).
  | {
    readonly kind: 'flow-start'
    readonly flow: FlowKind
    readonly branch: string
    readonly base: string
    /** Publish the newly created branch to this configured remote and set it as
     * its upstream. A failed publish rolls the new branch (and a `develop` this
     * start created) back, so the dialog can retry. */
    readonly pushRemote?: string
    /** Create the branch as a linked worktree under the repository's primary
     * checkout (`.agents/worktrees/<branch>`, the path dsh's own worktree
     * service uses) and leave this checkout on its current branch. Absent or
     * false keeps the original behaviour: check the new branch out here. Only
     * sent when the host declared `capabilities.flowWorktree`. */
    readonly worktree?: boolean
  }
  // Finish a flow branch: integrate it into `target` with `strategy`, then run
  // the flow's extra steps (release / hotfix tag the main line, then merge it
  // back into develop), and finally the requested cleanup (remote delete, local
  // delete, push). A conflict in the first integration aborts and restores the
  // pre-op checkout; a failure after it reports `flow-partial` because the
  // target branch already moved.
  | {
    readonly kind: 'flow-finish'
    readonly flow: FlowKind
    readonly branch: string
    readonly target: string
    readonly strategy: FlowStrategy
    readonly message: string
    readonly deleteBranch?: boolean
    /** Delete the branch's configured upstream after the integration. The host
     * rechecks the remote ref before deleting it. */
    readonly deleteRemote?: boolean
    /** Push every long-lived branch the finish moved (feature: `develop`;
     * release / hotfix: the main line and `develop`) and the release / hotfix
     * tag to this configured remote. */
    readonly pushRemote?: string
    /** Release / hotfix only: required annotated tag created on the main line. */
    readonly tag?: string
    /** A feature finish can chain a release start: create this `release/…`
     * branch from the updated `develop` after the integration and check it out.
     * The name is the full branch, revalidated by the host. */
    readonly startRelease?: string
    /** Publish the chained release branch to this configured remote and set it
     * as its upstream. Only valid together with `startRelease`; the release
     * push is a separate choice from `pushRemote`. */
    readonly releasePushRemote?: string
    /** Squash integration rewrites the branch out of the target's ancestry, so
     * deleting it needs git's forced `-D`; only sent after the dialog's own
     * acknowledgement. */
    readonly forceDelete?: boolean
  }
  // `整合开发`: merge `develop` into the checked-out feature branch. The host
  // verifies HEAD is a feature branch and aborts a conflict (no conflict UI).
  | { readonly kind: 'flow-integrate'; readonly develop: string }

/** `git reset` modes, from least to most destructive. Single source so the
 * client dialog and the command builder cannot drift. */
export type ResetMode = 'soft' | 'mixed' | 'hard'

export type GitErrorCode =
  | 'cwd-unavailable'
  | 'not-a-git-repo'
  | 'git-unavailable'
  | 'invalid-path'
  | 'invalid-name'
  | 'invalid-index'
  | 'git-error'
  | 'timeout'
  | 'cancelled'
  | 'empty-message'
  // `commit` found nothing to record: nothing staged, and no selected path with
  // a change. git writes this refusal to stdout (exit 1), not stderr.
  | 'nothing-to-commit'
  | 'local-changes-block'
  // A fast-forward-only pull could not fast-forward (local/remote diverged).
  | 'not-ff'
  // A generic rejection in operations that do not classify a porcelain push report.
  | 'push-rejected'
  // The porcelain report proves that the remote branch destination advanced.
  | 'push-non-fast-forward'
  // At least one remote ref changed, but the push did not complete successfully.
  | 'push-partial'
  // The push was rejected only for tag refs, with no known remote ref changes.
  | 'push-tag-rejected'
  // A dedicated tag push refused to replace a different remote tag object.
  | 'tag-exists-remote'
  // The expected upstream ref changed between the probe and the destructive
  // remote deletion (the lease/CAS recheck). The finish has already integrated
  // and pushed, so the result is `flow-partial`.
  | 'upstream-changed'
  // A flow finish found the remote upstream holding commits the local flow
  // branch does not contain (ahead or diverged): deleting it would drop them,
  // so the finish refuses before writing anything.
  | 'upstream-ahead'
  // A network git command failed on authentication (no usable credentials;
  // GIT_TERMINAL_PROMPT=0 makes an interactive prompt fail fast instead).
  | 'auth-failed'
  // Stash apply/pop left the work tree with merge conflicts (stash kept).
  | 'conflict'
  // A revert hit a content conflict and was auto-aborted (work tree restored).
  | 'revert-conflict'
  // A revert conflicted AND the auto-abort failed: the repo is still mid-revert.
  | 'revert-stuck'
  // Reverting a merge commit needs a mainline parent the panel can't choose.
  | 'revert-merge'
  // A named tag / stash entry does not exist.
  | 'not-found'
  // The requested working-tree file (or its directory) is gone: deleted or
  // moved between the directory listing and the read.
  | 'file-not-found'
  // The repo selector named a directory this session may not use: outside the
  // cwd, not a work-tree top (a plain subdirectory of a repository), a bare
  // repository, or gone between the repository listing and the request. The
  // client re-lists repositories and falls back to the default one.
  | 'invalid-repo'
  // `pull-merge` found no upstream to merge: the branch has no tracking config,
  // or the resolved upstream is not a local/remote branch ref.
  | 'no-upstream'
  // A merge, rebase, cherry-pick or revert is already in progress. Starting a
  // merge on top would either fail or leave the shared worktree in a state the
  // panel cannot finish; nothing was changed.
  | 'operation-in-progress'
  // The target branch is checked out in another worktree of the same repo, so
  // git refuses to switch to it here.
  | 'branch-in-use'
  // A Git Flow finish refused before writing: another checkout of the same
  // repository already holds a branch the sequence must switch to (the landing
  // branch, or `develop` for the release / hotfix back-merge). git would only
  // refuse at that step — for a release / hotfix after the main line had
  // already moved — so the host proves it first. Nothing was changed; the
  // message names the branch and the checkout holding it.
  | 'flow-checkout-conflict'
  /** `flow-start` with `worktree` refused: the repository's primary checkout is
   * outside every repository this session reaches, so its pool could not be
   * listed again. Nothing was written. */
  | 'flow-worktree-unreachable'
  // Deleting a branch git still considers checked out: the current branch, or
  // one checked out in another worktree of the same repository. Deleting it
  // there would leave that worktree without its HEAD, so git refuses.
  | 'branch-checked-out'
  // `git branch -d` refused because the branch holds commits that are not merged
  // into its upstream (or HEAD when it has none). Nothing was deleted; the
  // client offers a forced `-D` only after an explicit acknowledgement.
  | 'branch-unmerged'
  // `git branch` refused because the name is taken. Nothing was created.
  | 'branch-exists'
  // A Git Flow release / hotfix would create a tag whose name is already taken.
  // The finish checks it before writing anything, so the checkout is untouched.
  | 'tag-exists'
  // A merge conflicted and was auto-aborted: the work tree is back to the
  // pre-merge state (the panel offers no conflict resolution).
  | 'merge-conflict'
  // A merge conflicted AND the auto-abort failed: the repo is still mid-merge.
  | 'merge-stuck'
  // A cherry-pick conflicted and was auto-aborted (work tree restored).
  | 'pick-conflict'
  // A cherry-pick conflicted AND the auto-abort failed: the repo is still
  // mid-cherry-pick.
  | 'pick-stuck'
  // A cherry-pick would produce an empty commit (its change is already in the
  // current branch) and was auto-cancelled; the sequencer state is cleared.
  | 'pick-empty'
  // Cherry-picking a merge commit: a mainline parent is required, which the
  // panel cannot choose (the same refusal as reverting one).
  | 'pick-merge'
  // A Git Flow finish integrated the flow branch and then a later step failed
  // (the second merge, the tag, a push or a delete). The target branch already
  // moved, so this is not a plain failure: the message names the failed step and
  // the client tells the user to re-check the branch state.
  | 'flow-partial'
  // A stash-then-switch checkout stashed the local changes but the switch still
  // failed: the work tree changed, and the stash is kept (recoverable).
  | 'stash-switch-failed'
  // Another git process holds the index lock (.git/index.lock).
  | 'index-busy'
  // Discarding a work-tree path that is itself a repository (a nested repo or a
  // submodule): a recursive delete would take the whole inner repository with
  // it, so the action is refused before anything is removed.
  | 'nested-repo'
  // Same refusal, but raised inside the remove loop: the repository appeared
  // after the batch pre-flight and paths earlier in the batch were already
  // deleted, so the copy must say so instead of implying nothing happened.
  | 'nested-repo-partial'
  // `discard-all` re-runs status itself; a lossy read (the status stream was
  // clipped) means "every change" cannot be proven, so the action is refused
  // instead of silently discarding a prefix.
  | 'status-lossy'
  // A publish / set-upstream was requested but HEAD names no branch to create
  // on the remote or attach to: a detached HEAD, or a repository with no commits
  // yet (unborn).
  | 'no-branch'
  // set-upstream found a tracking configuration that appeared after the client's
  // snapshot (another terminal, another panel). The button was rendered for a
  // branch without one; replacing a deliberate upstream silently would lose it.
  | 'has-upstream'
  // A remote ref the action needs no longer exists: the same-named
  // remote-tracking branch behind set-upstream disappeared. Nothing was
  // changed.
  | 'upstream-missing'
  // A flow finish resolved the branch's configured upstream, but that branch
  // is not on the server any more. The local branch still tracks it, so the
  // finish refuses instead of guessing; nothing was changed.
  | 'flow-upstream-missing'
  // AI commit-message suggestion endpoint.
  | 'empty-diff'
  | 'llm-unavailable'
  | 'llm-error'
  | 'llm-output'
  | 'suggest-disabled'
  | 'suggest-prompt-invalid'
  // File-browser edit endpoint. `file-changed`: the bytes on disk no longer
  // match the version the edit started from (someone else wrote the file), so
  // nothing was written. `not-editable`: the file fails the edit rules (type
  // outside the allow-list, not a regular file, or a `FileEditBlock` carried
  // as `reason`). `edit-disabled`: the user turned editing off in the plugin
  // config. `write-denied`: the OS refused the write (EACCES / EPERM /
  // EROFS). `write-failed`: any other write error; `message` is the errno
  // code only, never a path.
  | 'file-changed'
  | 'not-editable'
  | 'edit-disabled'
  | 'write-denied'
  | 'write-failed'
  // File-browser blame query. `blame-disabled`: the user turned blame off in
  // the plugin config. `not-tracked`: the path has no history in HEAD (an
  // untracked file, or a repository without commits). `blame-stale`: the file
  // on disk no longer matches the text the browser is showing, so the line
  // numbers would not line up; the client re-reads the file and asks once
  // more. `blame-too-large`: past BLAME_MAX_LINES or the output cap.
  // `blame-unavailable`: the text cannot be blamed as displayed (a binary, or
  // content Git would transform before comparing).
  | 'blame-disabled'
  | 'not-tracked'
  | 'blame-stale'
  | 'blame-too-large'
  | 'blame-unavailable'

/** A checkout an action just created, so the client can select it without
 * re-deriving where the host put it (a flow worktree lands under the
 * repository's primary checkout, which the client cannot see when the selected
 * row is a linked worktree, and outside the cwd for an external repository). */
export interface GitCreatedCheckout {
  /** cwd-relative selector for the new checkout; absent when `relative` cannot
   * express it (another Windows drive), in which case the client only refreshes
   * the list. */
  readonly selector?: string
  /** Absolute realpath of the new checkout. */
  readonly root: string
  readonly branch: string
}

export type GitActionResult =
  | {
    readonly ok: true
    readonly kind?: undefined
    readonly snapshot: GitSnapshot
    readonly output?: string
    /** Set by `flow-start` with `worktree`: the checkout this request created. */
    readonly createdCheckout?: GitCreatedCheckout
  }
  | { readonly ok: true; readonly kind: 'tag-pushed'; readonly output?: string }
  | { readonly ok: false; readonly error: { readonly code: GitErrorCode; readonly message?: string } }

export interface GitActionRequest {
  readonly sessionId: string
  readonly action: GitAction
  /** Repository the action runs in (GitRepoEntry.path); absent = the default. */
  readonly repo?: string
}

// ── queries (read-only endpoint) ──────────────────────────────────────────

/** Maximum history path-search length in JavaScript string code units. */
export const HISTORY_PATH_SEARCH_MAX_LENGTH = 1024

/**
 * True when a history `search` is a commit-hash prefix jump rather than a
 * message regex: 7–64 hex chars after trimming (a SHA-256 name is 64).
 */
export function isHistoryHashSearch(search: string): boolean {
  return /^[0-9a-fA-F]{7,64}$/.test(search.trim())
}

/** Whether Git's effective content filters hide commits; hash jumps ignore them.
 * Shared with clients receiving history from a host that omits topology. */
export function isHistoryFiltered(query: Pick<Extract<GitQuery, { kind: 'history' }>, 'search' | 'author' | 'since' | 'pathSearch' | 'exactPath'>): boolean {
  const search = query.search?.trim() ?? ''
  const pathSearch = query.pathSearch?.trim() ?? ''
  if (query.exactPath !== undefined && query.exactPath !== '') return true
  return pathSearch !== '' || (!isHistoryHashSearch(search) && (search !== '' || (query.author ?? '') !== '' || (query.since ?? '') !== ''))
}

/**
 * One repository a session's cwd offers.
 *
 * The wire addresses a repository by 'path', a path *relative to the session
 * cwd* (POSIX separators, '' = the repository the cwd itself belongs to) —
 * never an absolute path: the cwd is the only directory the browser may reach,
 * so a relative path plus the host's containment check is the whole trust
 * boundary (issue #83).
 */
export interface GitRepoEntry {
  /** cwd-relative path; '' when the cwd belongs to a repository. */
  readonly path: string
  /** Absolute realpath of the work-tree top (display only). */
  readonly root: string
  /** Display name: the work-tree top's basename. */
  readonly name: string
  /** 'workspace' = the cwd's own (or enclosing) repository; 'nested' = a
   * repository found inside the cwd; 'external' = a repository the session's
   * `.code-workspace` file names outside the cwd (ADR-0030); 'environment' = a
   * work-tree top the session's DSH workspace environment lists (ADR-0049).
   * The last value is absent on hosts that predate the environment source. */
  readonly kind: 'workspace' | 'nested' | 'external' | 'environment'
  /** Display override from the workspace file's `folders[].name`; absent when
   * the file has none (or the host predates the field). */
  readonly label?: string
  /** Which checkout this row is inside a repository family: `main` = the
   * primary work tree, `linked` = a worktree of a repository, `repo` = a
   * repository of its own. Absent on hosts that predate the field. */
  readonly role?: 'main' | 'linked' | 'repo'
  /** HEAD branch of this checkout from `git worktree list`; null = detached.
   * Absent = unknown (an older host, or a repository with no worktree data). */
  readonly branch?: string | null
  /** Why the row cannot be chosen: `outside` = the checkout sits outside the
   * session cwd and no relative selector reaches it (only a checkout on another
   * Windows drive), `uncertified` = this repository does not own it (the record
   * is a copy or a leftover, or it falls past the certified ceiling, ADR-0035),
   * `stale` = its directory is gone. Absent = selectable. */
  readonly disabled?: 'outside' | 'uncertified' | 'stale'
  /** git's `locked` flag on this worktree (display only). */
  readonly locked?: boolean
  /** Selector of the repository this row is a checkout of: '' for the cwd's own
   * repository, otherwise that repository's row path. A worktree row repeats it
   * so the client can name the repository a Git Flow start will run in without
   * parsing the checkout's own path. Absent on older hosts, and on rows that
   * are repositories of their own (their family is their own). */
  readonly anchorPath?: string
  /** Absolute realpath of the primary work tree of the repository this row
   * belongs to, when the host could name it: the row is that primary, or git
   * could resolve the repository's common git dir. A Git Flow start with
   * `worktree` creates its checkout under the primary's pool, so the dialog
   * names that directory instead of guessing from the selected row. Absent on
   * older hosts, and on a linked checkout whose primary could not be resolved —
   * the dialog then omits that line rather than name the checkout's directory. */
  readonly primaryRoot?: string
}

/** Why a configured `.code-workspace` file is unusable (`state: 'invalid'`).
 * Each value is one failed check with its own repair:
 *
 *  - `name`     the plugin setting is not a single `*.code-workspace` filename
 *  - `link`     the file resolves outside the cwd (a symlink pointing out)
 *  - `not-file` something that is not a regular file sits at the path
 *  - `size`     the file is past `CODE_WORKSPACE_MAX_BYTES`
 *  - `read`     the file exists but could not be read
 *  - `parse`    the content is not a workspace file (JSON, folders, entry path)
 */
export type WorkspaceInvalidReason = 'name' | 'link' | 'not-file' | 'size' | 'read' | 'parse'

/** Repositories a session's cwd offers, ordered for the switcher. */
export interface GitRepoList {
  readonly cwd: string
  /** The workspace repository first (when the cwd is inside one), then nested
   * ones by path, then the roots a `.code-workspace` file certifies, then the
   * work-tree tops the session's DSH workspace environment lists. Empty
   * outside any repository with nothing to scan or certify.
   *
   * The list has two independent ceilings, one per kind of row: `repoLimit`
   * (default 50, user configurable 10–100) bounds the repository rows — the
   * cwd's own repository and the repositories the filesystem scan finds — and
   * 128 worktree rows are listed under them in total. A checkout is not a
   * repository, so a repository with many of them does not use up the scan's
   * slots. The workspace file adds at most `CODE_WORKSPACE_MAX_ROOTS` (50)
   * certified roots on top of that: they are not probed by that scan, so they
   * are not counted against its cap. The session's DSH workspace environment
   * adds its certified work-tree tops the same way (ADR-0049). */
  readonly repos: readonly GitRepoEntry[]
  /** Whether the worktree probe answered. `failed` = git could not list or
   * certify **one of the listed repositories'** checkouts, or could not resolve
   * the workspace repository itself (timeout, cancelled, git missing), so a
   * checkout missing from `repos` (or marked `uncertified`) may still exist and
   * must not be read as gone. `ok` also covers a probe that did not run: the
   * setting turned it off, the cwd belongs to no repository, or a repository had
   * no pool to probe. Rows the total ceiling could not carry are reported by
   * `worktreesTruncated` instead. Absent on older hosts. */
  readonly worktrees?: 'ok' | 'failed'
  /** The list stopped at the worktree row ceiling (`REPO_WORKTREE_ROWS_MAX`,
   * 128) and there are more rows than it carries. Unlike `worktrees: 'failed'`
   * this is not a failed probe — git answered and the rows are authoritative as
   * far as they go — so a remembered pick still must not be pruned on it, while
   * follow and the first-mount auto-pick keep working. Absent on older hosts and
   * when the list fit. */
  readonly worktreesTruncated?: boolean
  /**
   * Recognition state of the DSH workspace environment the session follows
   * (dsh >= 0.4, ADR-0049). Absent when the host has no workspace registry or
   * the session has no environment record. It is present with `roots: 0` when
   * the environment exists but lists no usable work-tree top (for example no
   * `dir` resource, only non-repository directories, or every directory is
   * unresolved). The environment's directories are another explicit source of
   * repository rows, alongside the cwd scan and the `.code-workspace` file;
   * they do not move the session and are not a follow target.
   *
   * `roots` is how many of the environment's directories were certified as
   * work-tree tops. A directory that exists but is not one contributes no
   * row and is not an error.
   *
   * `partial` marks at least one listed directory whose certification could
   * not be answered (a git probe failed, or the directory could not be
   * inspected). The rows the list does carry stay usable, but absence is not
   * evidence a remembered pick is gone. An older host sends nothing; an older
   * client ignores the field.
   */
  readonly workspaceEnvironment?: {
    readonly roots: number
    readonly partial?: true
  }
  /**
   * Recognition state of the session's `.code-workspace` file (ADR-0030,
   * ADR-0035). Absent when the setting is `off` and the cwd holds no candidate
   * file, or `auto` found none: those are "not configured", not failures.
   * `applied` means the file was parsed and its folders probed — the list may
   * still be empty if none is a checkout; `partial` marks unanswered probes.
   * `available` means the setting is
   * `off` but the cwd holds workspace files: the switcher offers to turn the
   * feature on, and nothing is enabled by the state itself. `file` is the
   * absolute path when one can be named (for `ambiguous` and for several
   * `available` candidates there is no single file); `count` is set for
   * `available`; `roots` is set for `applied`. Older clients ignore the unknown
   * state and fields; an older host simply sends nothing.
   */
  readonly codeWorkspace?: {
    readonly state: 'applied' | 'missing' | 'invalid' | 'ambiguous' | 'available'
    readonly file?: string
    /** `invalid` only: which check refused the file. Each cause has its own
     * repair, so one message for all of them only tells the user that something
     * is wrong. Absent on an older host, and the client then falls back to the
     * generic message. */
    readonly reason?: WorkspaceInvalidReason
    /** `available` only: how many workspace files the cwd holds. */
    readonly count?: number
    /** `applied` only: how many repositories the file produced. Not derivable
     * from `repos`: a root this list already carries (a worktree of the session's
     * own repository) merges into that row instead of adding an `external` one,
     * so "no external row" does not mean "the file yielded nothing". */
    readonly roots?: number
    /** `applied` only: at least one folder probe could not answer. The roots
     * that did certify remain usable, but absence is not evidence against a
     * remembered selection. Absent on older hosts and complete scans. */
    readonly partial?: true
  }
}

export type GitQuery =
  | {
    readonly kind: 'history'
    readonly limit: number
    readonly skip: number
    /** Optional ref filter (branch/remote/tag); absent = --all. */
    readonly ref?: string
    /** Text search: 7+ hex chars = hash prefix jump; else message regex (-i -E). */
    readonly search?: string
    /** Historical Git path substring search, matched case-insensitively. */
    readonly pathSearch?: string
    /** One exact repository path (no wildcards, no substring): the file-history
     * filter. Mutually exclusive with `pathSearch`; no `--follow`, so a rename
     * before the current name is not traced. */
    readonly exactPath?: string
    /** Author filter (--author). */
    readonly author?: string
    /** Date lower bound (--since). */
    readonly since?: string
  }
  // Unified-diff context (-U) when the caller does not ask for a specific
  // window; `DiffView` renders the trailing gap from the reported new-side line
  // count, so this only controls how much git shows, not what the view decides.
  | { readonly kind: 'diff'; readonly path: string; readonly base: 'worktree' | 'staged'; readonly context?: number }
  | { readonly kind: 'diff'; readonly path: string; readonly base: 'commit'; readonly commit: string; readonly context?: number }
  // Compare one revision against the work tree (what "compare with a revision"
  // means): the old side is `<rev>`, the new side is the file on disk, staged
  // and unstaged changes included.
  | { readonly kind: 'diff'; readonly path: string; readonly base: 'rev'; readonly rev: string; readonly context?: number }
  // On-demand hidden-context expansion: a slice of the post-change file, by
  // 1-based new-side line numbers. `base`/`commit` mirror the diff request so
  // the revealed lines come from the exact version the diff compared against.
  | { readonly kind: 'file-lines'; readonly path: string; readonly base: 'worktree' | 'staged'; readonly start: number; readonly end: number }
  | { readonly kind: 'file-lines'; readonly path: string; readonly base: 'commit'; readonly commit: string; readonly start: number; readonly end: number }
  // The complete post-change text of a diff, read from the same version the
  // diff's new side compares against. The file browser's `file-content` only
  // reads the working tree, so a commit view/copy cannot reuse it; this
  // query is the one source for "show/copy the full new side". `rev` never
  // reaches the host: a revision comparison's new side is the work tree.
  | { readonly kind: 'file-version'; readonly path: string; readonly base: 'worktree' | 'staged' }
  | { readonly kind: 'file-version'; readonly path: string; readonly base: 'commit'; readonly commit: string }
  | { readonly kind: 'image-diff'; readonly path: string; readonly base: 'worktree' | 'staged' }
  | { readonly kind: 'image-diff'; readonly path: string; readonly base: 'commit'; readonly commit: string }
  | { readonly kind: 'image-diff'; readonly path: string; readonly base: 'rev'; readonly rev: string }
  // File browser: list one working-tree directory (lazy, one level down), and
  // read one working-tree file (text slice / image data URL / binary marker).
  // Both take an in-tree relative path; `''` is the repository root.
  // `packages` asks for the Java/Kotlin projection (folded package chains and
  // source-root rows); an older host ignores the unknown flag and answers with
  // the physical tree, which is exactly the fallback the client wants.
  | { readonly kind: 'dir-list'; readonly path: string; readonly packages?: true }
  | { readonly kind: 'file-content'; readonly path: string; readonly expectedRoot?: string; readonly includeLineChanges?: true }
  // Who last changed each line of one working-tree file. The browser sends the
  // hash of the text it is showing (`file-content.contentSha256`); the host
  // answers only for that exact text, so its line numbers are the preview's.
  | { readonly kind: 'blame'; readonly path: string; readonly expectedSha256: string; readonly expectedRoot?: string }
  | { readonly kind: 'show'; readonly ref: string }
  | { readonly kind: 'branches' }
  | { readonly kind: 'tags' }
  | { readonly kind: 'stash-list' }
  | { readonly kind: 'authors' }
  | { readonly kind: 'last-commit-message' }
  | { readonly kind: 'worktree-stats' }
  // Scope of the incoming fast-forward: diffstat between HEAD and its upstream
  // (commits / files / +- lines). Local-only (objects already fetched when
  // behind > 0), so it previews what a pull would bring in.
  | { readonly kind: 'pull-preview' }
  // Scope of the outgoing push: diffstat between the upstream and HEAD
  // (commits / files / +- lines). Local-only, so it previews what a push would
  // publish. No upstream → hasUpstream:false and zeroed counts.
  | { readonly kind: 'push-preview' }
  // Model catalog for the config form. No workspace required — reads ctx.llm only.
  | { readonly kind: 'model-catalog' }
  // Prompt instructions only: no session, repository data, or model call.
  | { readonly kind: 'suggest-prompt'; readonly view?: GitSuggestPromptView }
  // Nested-repository discovery for the panel's repository switcher. Does not
  // take a repo (it is what populates the selector), and works outside a
  // repository too: a workspace that holds several projects is the whole point.
  | { readonly kind: 'repo-list' }

/** One entry in a `dir-list` result. */
export interface DirEntry {
  readonly name: string
  readonly dir: boolean
  /** File byte size; absent for directories. */
  readonly size?: number
  /** True when Git excludes an untracked item; absent outside a repository. */
  readonly ignored?: boolean
  /**
   * A folded run of single-child package directories below this entry:
   * `name` is still the first segment, while `path` is the real repository-
   * relative path of the deepest directory and `label` its dotted package
   * name. Present only when the listing sits inside a conventional source
   * root and the `packages` request flag is on.
   */
  readonly chain?: { readonly path: string; readonly label: string }
  /**
   * This row was projected out of the `src` layout (`src/main/java`); `name`
   * carries the full relative path so the client composes the same target.
   */
  readonly sourceRoot?: true
}

/** One commit's changed-file line (from --name-status). */
export interface GitFileStat {
  readonly path: string
  readonly status: GitChangeStatus
}

export interface GitBranch {
  readonly name: string
  readonly shortHash: string | null
  readonly ahead?: number
  readonly behind?: number
  /**
   * Full ref name (`refs/heads/x`, `refs/remotes/o/x`, `refs/tags/x`). Absent
   * on hosts that predate it. The short name is ambiguous once a branch and a
   * tag share it (git spells those `heads/foo` / `tags/foo`), and a
   * remote-tracking HEAD spells as its remote, so anything that needs to name
   * the ref again reads this field.
   */
  readonly ref?: string
  /** Full configured upstream ref for a local branch, when one exists. */
  readonly upstream?: string
}

/** One entry in the stash stack (`git stash list`). */
export interface StashEntry {
  /** Stack position (0 = most recent). */
  readonly index: number
  /** The stash commit SHA — a stable id the index position is not (see run). */
  readonly sha: string
  /** The stash message (custom `-m` text, or the auto "WIP on …" subject). */
  readonly message: string
  /** Branch the stash was taken on; null when it could not be parsed. */
  readonly branch: string | null
  /** Human relative time (e.g. "2 hours ago"). */
  readonly relTime: string
}

/** Selectable reasoning effort for one exact model route (ids go straight
 * into `GenerateOptions.reasoningEffort`). */
export interface ModelCatalogEffort {
  readonly id: string
  readonly name: string
}

/** One model inside a provider group of the host-level catalog. */
export interface ModelCatalogModel {
  readonly id: string
  readonly name: string
  /** Adapter-advertised efforts; absent when the model exposes none. */
  readonly reasoning?: {
    readonly efforts: readonly ModelCatalogEffort[]
  }
}

/** One provider and its successfully listed models. */
export interface ModelCatalogGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly ModelCatalogModel[]
}

/** One provider / model whose catalog lookup failed in isolation. */
export interface ModelCatalogFailure {
  readonly id: string
  readonly name: string
  readonly message: string
}

/** Working-tree statistics for the changes page header. */
export interface WorktreeStats {
  /** Distinct changed-file paths (staged ∪ modified ∪ untracked). */
  readonly fileCount: number
  readonly staged: number
  readonly modified: number
  readonly untracked: number
  /** Summed added lines across worktree + index diff (binary skipped). */
  readonly insertions: number
  /** Summed deleted lines. */
  readonly deletions: number
  /** Max mtime (epoch ms) among changed files; null when none/unavailable. */
  readonly lastChangeAt: number | null
  /** HEAD commit time ISO; null when unborn. */
  readonly headCommittedAt: string | null
  /**
   * True when the per-file fan-outs were skipped because the change set was too
   * large (issue #16): `insertions` then omits untracked lines and
   * `lastChangeAt` is null. Counts (fileCount/staged/modified/untracked) and
   * tracked insertions/deletions stay exact.
   */
  readonly partial: boolean
}

/** Source coordinates are 1-based. `after: 0` anchors a deletion before line 1. */
export type FileLineChange =
  | { readonly kind: 'added' | 'modified'; readonly start: number; readonly count: number }
  | { readonly kind: 'deleted'; readonly after: number; readonly count: number }

export type GitQueryResult =
  | {
    readonly kind: 'history'
    readonly commits: readonly GraphCommit[]
    readonly total: number
    /** This host implements the history path substring filter. */
    readonly pathSearchSupported?: true
    /** Raw ancestry for a filtered page: the page's commits plus the ancestors
     * an effective search/pathSearch/author/since filter hid from the page itself. Absent
     * when no effective filter is active (or on a hash jump); `[]` means the
     * bounded auxiliary walk failed, so the graph is incomplete. */
    readonly topology?: readonly GitGraphNode[]
  }
  /**
   * Unified diff text plus the new-side line count. The count is the fact the
   * view needs to decide whether hidden context can follow the LAST hunk: git
   * caps trailing context at -U, so a full trailing run is ambiguous from the
   * text alone (it may be mid-file, or the file may end exactly there), while
   * `newLines` makes it provable.
   *
   * 0 means "no trailing control is possible, or the count is not trustworthy":
   * the side does not exist (a deleted file), the read failed or was truncated,
   * the diff has no hunk at all, or the working file is above
   * DIFF_COUNT_READ_MAX. The view treats all of those the same way — no
   * trailing gap rather than a speculative one.
   *
   * `truncated` marks the one case where the text itself is incomplete: the
   * runner dropped output at its collect/spill ceiling, which discards the
   * *head* of the stream, so `text` is a tail that still parses like a real
   * diff — the surviving hunks carry git's own line numbers — while the header
   * and opening hunks are gone and the +/- counts under-report. It is flagged
   * rather than refused (the partial hunks stay readable), but the view must say
   * so: it would otherwise present the lost opening as ordinary folded context,
   * as if the diff were whole.
   */
  | { readonly kind: 'diff'; readonly path: string; readonly text: string; readonly newLines: number; readonly truncated?: true }
  // A slice of a file's post-change content for on-demand context expansion:
  // `lines` are 1-based new-side numbers `start..end` (clamped to the file);
  // `eof` marks that `end` reached the last line (no more to reveal below).
  | { readonly kind: 'file-lines'; readonly path: string; readonly start: number; readonly lines: readonly string[]; readonly eof: boolean }
  // The post-change file as one text body, for the commit dialog's read-only
  // file view and its "copy post-change content" action. This is deliberately
  // separate from `file-content`: the browser preview reads the working tree,
  // while this query reads whichever version the diff's new side compares
  // against. Exactly one variant applies; `content` is the only source of the
  // body (callers never rebuild it from the diff or the file browser).
  | {
    readonly kind: 'file-version'
    readonly path: string
    readonly variant: 'text' | 'tooLarge' | 'binary' | 'absent'
    /** text: the complete body, read from the requested base. */
    readonly content?: string
    /**
     * Bytes of the version, carried when it is known: the body length for
     * text (the CRLF-normalized length on the working-tree side), the blob
     * size for a git-backed `binary`, and the size that tripped the envelope
     * for `tooLarge`.
     */
    readonly size?: number
  }
  | {
    /**
     * Old/new images for a binary image diff, as data URLs. The sides mirror
     * what the text diff compares: worktree rows read index vs working file,
     * staged rows read HEAD vs index, commit rows read parent vs commit.
     */
    readonly kind: 'image-diff'
    readonly path: string
    /** null → the extension is not a browser-renderable image. */
    readonly mime: string | null
    /** Pre-change image; absent when that side does not exist (added/untracked/root). */
    readonly old?: string
    /** Post-change image; absent when that side does not exist (deleted). */
    readonly new?: string
    /** A side exceeded the byte cap, so no URLs are returned. */
    readonly tooLarge?: true
  }
  | {
    readonly kind: 'show'
    readonly ref: string
    readonly commit: GitCommit | null
    /** Full commit body (without the subject line); right-pane comment. */
    readonly body: string
    readonly stats: readonly GitFileStat[]
    /**
     * Aggregate line counts for this commit (`git show --numstat` summed).
     * Binary files contribute 0 lines (numstat emits `-`), matching the
     * sync-preview convention. Bound to the name-status file list: an empty
     * list (e.g. a clean merge, whose combined diff lists no files) forces
     * 0/0, so the summary stays consistent with the file tree.
     */
    readonly insertions: number
    readonly deletions: number
    /**
     * The diff output exceeded the runner's ceiling, so the file list and the
     * +/- totals describe only part of the commit (or, when the file list was
     * cut mid-record, nothing at all — `stats` is then empty). Absent means the
     * numbers are complete.
     */
    readonly truncated?: true
  }
  | { readonly kind: 'branches'; readonly current: string | null; readonly defaultBranch: string | null; readonly local: readonly GitBranch[]; readonly remote: readonly GitBranch[] }
  | { readonly kind: 'tags'; readonly tags: readonly GitBranch[] }
  | { readonly kind: 'stash-list'; readonly entries: readonly StashEntry[] }
  | { readonly kind: 'authors'; readonly authors: readonly string[] }
  | { readonly kind: 'last-commit-message'; readonly message: string }
  | { readonly kind: 'worktree-stats'; readonly stats: WorktreeStats }
  // Incoming fast-forward scope (HEAD..@{upstream}). `hasUpstream` false when
  // the branch tracks nothing (then the counts are all 0).
  | { readonly kind: 'pull-preview'; readonly hasUpstream: boolean; readonly commits: number; readonly files: number; readonly insertions: number; readonly deletions: number }
  | { readonly kind: 'push-preview'; readonly hasUpstream: boolean; readonly commits: number; readonly files: number; readonly insertions: number; readonly deletions: number }
  // Model catalog. `groups` only carries providers that yielded at least one
  // model; isolated per-provider / per-model failures land in `failures`.
  | {
    readonly kind: 'model-catalog'
    readonly groups: readonly ModelCatalogGroup[]
    readonly failures: readonly ModelCatalogFailure[]
  }
  | GitSuggestPromptPreview
  // Repository discovery (see GitRepoList).
  | ({ readonly kind: 'repo-list'; readonly cwd: string; readonly repos: readonly GitRepoEntry[] } & Pick<GitRepoList, 'codeWorkspace' | 'worktrees'>)
  // File-browser directory listing (one level). `truncated` is set when the
  // entry count was capped. `root` is the host-resolved browse root, not the
  // selector or a client hint; absent on older hosts.
  | { readonly kind: 'dir-list'; readonly path: string; readonly root?: string; readonly entries: readonly DirEntry[]; readonly truncated: boolean }
  // File-browser file content. Exactly one shape applies:
  //   text  → a UTF-8 text file (`content` is the whole file, `lines` its count)
  //   image → a browser-renderable image (`dataUrl` is a data: URL); an SVG also
  //           carries `content`/`lines`, because an SVG is a picture and markup
  //           and the preview offers both faces from this one read
  //   binary→ neither (no preview); tooLarge → over the byte cap.
  // An image past the byte cap is `tooLarge`, except an SVG: its markup is still
  // readable, so it arrives as the text shape instead of failing the preview.
  | {
    readonly kind: 'file-content'
    readonly path: string
    /** Actual browse root; older hosts omit it. */
    readonly root?: string
    readonly variant: 'text' | 'image' | 'binary'
    /** text variant (including an SVG above the image cap, served as source
     * rather than as a picture), and the image variant of a smaller SVG: the
     * full UTF-8 content. */
    readonly content?: string
    /** text variant (same SVG case) and the image variant of an SVG: total line
     * count. */
    readonly lines?: number
    /** text variant: absolute path of this file — the rendered-Markdown
     * image resolver needs the document's own location to resolve relative
     * destinations onto the authenticated `api/file` route. Absent on older
     * hosts; the client then keeps the alt-text fallback. */
    readonly absolutePath?: string
    /** Optional net changes between HEAD and these exact source bytes. Missing
     * means no reliable comparison; an empty array is a verified clean file. */
    readonly lineChanges?: readonly FileLineChange[]
    /** Full OID of the HEAD used for lineChanges; null on an unborn HEAD.
     * Compare on the actual browse root; snapshot.head is abbreviated. */
    readonly lineChangesHead?: string | null
    /** This host attempted an opted-in comparison but could not verify it.
     * Absent on older hosts and when no comparison was requested or attempted. */
    readonly lineChangesUnavailable?: true
    /** image variant: a `data:<mime>;base64,…` URL. */
    readonly dataUrl?: string
    /** The file exceeded the byte cap, so no content is returned. */
    readonly tooLarge?: true
    /** Byte size from the stat the read already performs (all variants). */
    readonly size?: number
    /** Modification time (epoch ms) from the same stat (all variants). */
    readonly mtimeMs?: number
    /** sha256 (hex) of the exact bytes read: the base version a save compares
     * against. Present with `edit` whenever the bytes were read (not on a
     * `tooLarge` result). */
    readonly sha256?: string
    /** sha256 (hex) of `content` encoded as UTF-8: the identity of the text
     * the browser is showing, which a `blame` request sends back as
     * `expectedSha256`. Present whenever `content` is; absent on older hosts,
     * which have no blame query either. */
    readonly contentSha256?: string
    /** Present only for allow-listed types (request path and realpath) while
     * editing is enabled: whether this file can be edited, and the encoding
     * facts a save reproduces. Absent = this file has no edit feature. */
    readonly edit?: FileEditInfo
  }
  | {
    readonly kind: 'blame'
    readonly path: string
    /** Equals the request's `expectedSha256`: this answer describes exactly
     * the text the browser hashed. */
    readonly contentSha256: string
    /** Number of blamed lines: the file's line count under the preview's
     * convention (one trailing newline does not start a new line). */
    readonly lines: number
    /** Consecutive lines last changed by the same commit, in line order. */
    readonly ranges: readonly FileBlameRange[]
    /** Every commit named by `ranges`, once, in first-appearance order. */
    readonly commits: readonly FileBlameCommit[]
  }

/** One run of consecutive lines that the same commit last changed. */
export interface FileBlameRange {
  /** First line of the run, 1-based. */
  readonly start: number
  readonly count: number
  /** The commit that last changed these lines; null for lines changed in the
   * working tree and not committed yet. */
  readonly commit: string | null
  /** The file's path in that commit: the current `path`, or its earlier name
   * when a rename moved it since. The current `path` for uncommitted lines. */
  readonly origPath: string
}

/** One commit a blame answer names. The author's mail address never leaves
 * the host: the browser shows the name only. */
export interface FileBlameCommit {
  /** Full object name (40 or 64 hex characters). */
  readonly hash: string
  /** Author name exactly as Git reports it. */
  readonly author: string
  /** Author time, epoch seconds. */
  readonly time: number
  /** First line of the commit message. */
  readonly subject: string
}

/**
 * Whether one allow-listed file can be edited. `eol` and `bom` describe the
 * bytes on disk; the editor works on LF text without a BOM and the host puts
 * both back when it saves.
 */
export type FileEditInfo =
  | { readonly ok: true; readonly eol: 'lf' | 'crlf'; readonly bom: boolean }
  | { readonly ok: false; readonly reason: FileEditBlock }

/** Why an allow-listed file cannot be edited: over EDIT_MAX_BYTES, bytes that
 * are not text (a NUL byte, or no clean UTF-8 decode/encode round trip), a mix
 * of line endings (or a lone CR) that LF-normalized editing cannot restore, or
 * a file this process may not write (the save's `rename` would replace it
 * anyway, since that only needs the directory to be writable). */
export type FileEditBlock = 'too-large' | 'encoding' | 'mixed-eol' | 'read-only'

/** Byte ceiling for an editable file, enforced on read and on write. */
export const EDIT_MAX_BYTES = 2 * 1024 * 1024

/** Extensions (lower case, no dot) of the config and document files the file
 * browser may edit. `code-workspace` is the suffix of VS Code's multi-root
 * workspace file (`lab.code-workspace`); the editor opens it as JSON. */
export const EDITABLE_EXTENSIONS: readonly string[] = [
  'json', 'code-workspace', 'yaml', 'yml', 'xml', 'properties', 'md', 'markdown', 'txt', 'toml', 'conf', 'ini', 'cfg',
]

/** Whole file names (lower case) that are editable in any directory. */
export const EDITABLE_FILENAMES: readonly string[] = ['.gitignore', '.gitattributes', '.editorconfig', '.env']

/**
 * Whether a path's file name is on the edit allow-list (case-insensitive).
 * `.env` matches as a whole name; `.env.*` variants (`.env.local`,
 * `.env.json`, …) match on that prefix regardless of their extension.
 */
export function isEditablePath(path: string): boolean {
  const name = (path.split(/[\\/]/).pop() ?? '').toLowerCase()
  if (name === '') return false
  if (EDITABLE_FILENAMES.includes(name)) return true
  if (name.startsWith('.env.')) return true
  const dot = name.lastIndexOf('.')
  // A leading dot alone is a hidden name, not an extension (`.json` is not a
  // JSON file named "").
  if (dot <= 0) return false
  return EDITABLE_EXTENSIONS.includes(name.slice(dot + 1))
}

/**
 * Byte envelope of a complete text body: the file browser's "copy file
 * content" action, and the commit dialog's read-only file view / "copy
 * post-change content" action. A text document is copyable strictly below
 * this size. Shared by both halves — the host floors its text read here (so
 * every copyable document can actually load) and the client hides the copy
 * button at/above it, keeping one boundary for load and copy. An SVG is a
 * copyable document too: the host floors its read here and serves it as
 * source once it passes the image cap.
 */
export const FILE_COPY_MAX_BYTES = 10 * 1024 * 1024

/**
 * Range of the repository-list ceiling — how many repositories one `repo-list`
 * may return (each certified worktree row takes a slot; the nested scan fills
 * the rest, and `.code-workspace` roots sit beyond it). The default keeps a
 * large workspace cheap; the ceiling exists because every row is rendered and
 * polled, and hundreds of repositories make the picker sluggish rather than
 * useful. Shared by both halves: the host clamps every read into [min, max],
 * and the detail-page form derives its input bounds from the same numbers.
 */
export const REPO_LIMITS = { min: 10, max: 100, default: 50 } as const

/**
 * Range of the profile's `maxBytes` — the per-command stdout cap, which also
 * caps each image-diff side and each image preview. Below the floor nearly every
 * command's output turns lossy (the runner marks it, so the views degrade to
 * empty), and above the ceiling one command could collect that much into the
 * host. Out-of-range values clamp into the range: a typo must not be able to
 * disable the panel or exhaust memory.
 */
export const MAX_BYTES_LIMITS = { min: 64 * 1024, max: 64 * 1024 * 1024, default: 4 * 1024 * 1024 } as const

export type GitQueryResponse =
  | { readonly ok: true; readonly value: GitQueryResult }
  | { readonly ok: false; readonly error: { readonly code: GitErrorCode; readonly message?: string } }

export interface GitQueryRequest {
  readonly sessionId: string
  readonly query: GitQuery
  /** Repository the query reads (GitRepoEntry.path); absent = the default.
   * Ignored by `repo-list`, which discovers repositories instead. */
  readonly repo?: string
}

// ── AI commit-message suggestion ─────────────────────────────────────────

/** Independent UTF-8 ceiling for user-owned writing rules, outside the diff budget. */
export const SUGGEST_PROMPT_MAX_BYTES = 16 * 1024

/** Reserved UTF-8 budget for the fixed task/language instructions; builder tests guard it. */
export const SUGGEST_PROMPT_WRAPPER_MAX_BYTES = 4 * 1024

/** One complete preview instruction string, excluding dynamic repository data. */
export const SUGGEST_PROMPT_PREVIEW_MAX_BYTES = SUGGEST_PROMPT_MAX_BYTES + SUGGEST_PROMPT_WRAPPER_MAX_BYTES

export type GitSuggestPromptView = 'default' | 'effective'

/** The exact instruction strings used in one model request; repository data is separate. */
export interface GitSuggestPromptInstructions {
  readonly system: string
  readonly userReminder: string
}

export interface GitSuggestPromptPreview {
  readonly kind: 'suggest-prompt'
  readonly view: GitSuggestPromptView
  readonly source: 'default' | 'custom'
  readonly languageSetting: SuggestLanguage
  /** The saved writing rules used to compose this preview (empty for the default view).
   * Together with languageSetting this identifies the configuration read by the host. */
  readonly configuredPrompt: string
  readonly variants: {
    readonly zh: GitSuggestPromptInstructions
    readonly en: GitSuggestPromptInstructions
  }
}

/**
 * Suggest-limit ranges and defaults, in host storage units (bytes / tokens /
 * ms) — the single source shared by both plugin halves (the client bundle
 * imports this value, like imageMimeFor below): the host's DEFAULT_CONFIG and
 * normalizeConfig clamp every read into [min, max], and the detail-page form
 * derives its display units from it (the /1024 and /1000 divisions are exact
 * and guarded by test).
 */
export const SUGGEST_LIMITS = {
  maxBytes: { min: 16 * 1024, max: 512 * 1024, default: 200 * 1024 },
  maxOutputTokens: { min: 256, max: 16384, default: 4096 },
  timeoutMs: { min: 5000, max: 120000, default: 15000 },
} as const

/**
 * Selectable commit-message languages. `auto` infers the language from the
 * repository's own commit history (see resolveSuggestLanguage); `zh` / `en`
 * pin it. Shared by both halves like SUGGEST_LIMITS — the detail-page form
 * renders one segment per entry.
 */
export const SUGGEST_LANGUAGES = ['auto', 'zh', 'en'] as const

export type SuggestLanguage = (typeof SUGGEST_LANGUAGES)[number]

/** Default is `auto`: follow the style the repository is already written in. */
export const SUGGEST_LANGUAGE_DEFAULT: SuggestLanguage = 'auto'

/** A language a suggestion is actually written in — `auto` is always resolved. */
export type ResolvedLanguage = Exclude<SuggestLanguage, 'auto'>

/**
 * Wire request for the suggest endpoint: ask the configured model to write a
 * commit message from the repository's uncommitted changes. `paths` restricts
 * the diff to the user's selection (bare repo-relative paths); absent means
 * all uncommitted changes.
 */
export interface GitSuggestRequest {
  readonly sessionId: string
  readonly paths?: readonly string[]
  /** Repository whose uncommitted changes feed the model (GitRepoEntry.path). */
  readonly repo?: string
}

export type GitSuggestResult =
  | { readonly ok: true; readonly value: {
      /** The generated message, ready for the user to edit and commit. */
      readonly message: string
      /** Actual provider/model route used (display only). */
      readonly provider?: string
      readonly model?: string
      /** Effort actually sent; absent when the request omitted it. */
      readonly reasoningEffort?: string
      /** The diff reached the model truncated: over the input cap, or cut
       * by the per-command runner stdout cap before it. */
      readonly truncated?: boolean
    } }
  | { readonly ok: false; readonly error: { readonly code: GitErrorCode; readonly message?: string } }

/** MIME of an SVG: the one served image whose bytes are also text. */
export const SVG_MIME = 'image/svg+xml'

/**
 * Extensions the image-diff query serves, mapped to MIME types. Part of the
 * query's contract, so both halves gate on this one list and cannot drift.
 */
export const IMAGE_MIME: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', svg: SVG_MIME,
  ico: 'image/x-icon', tif: 'image/tiff', tiff: 'image/tiff',
}

/** MIME for a path's extension; null when it is not a served image type. */
export function imageMimeFor(path: string): string | null {
  const dot = path.lastIndexOf('.')
  if (dot < 0) return null
  return IMAGE_MIME[path.slice(dot + 1).toLowerCase()] ?? null
}

// ── open in the OS default application ────────────────────────────────────

/**
 * Hand one browsable file to the operating system so it opens outside the
 * panel. The path is validated and confirmed inside the browse root before the
 * OS sees it; `sessionId` picks that root.
 */
export interface GitOpenFileRequest {
  readonly sessionId: string
  /** Browse-root-relative path of the file to open. */
  readonly path: string
  /** Repository whose browse root contains the file (GitRepoEntry.path). */
  readonly repo?: string
}

export type GitOpenFileResult =
  | { readonly ok: true; readonly absolutePath: string }
  | { readonly ok: false; readonly error: { readonly code: GitErrorCode; readonly message?: string } }

// ── write one allow-listed file (file-browser edit) ──────────────────────

/**
 * Save the editor buffer over one existing allow-listed file. The write is a
 * compare-and-swap: it only happens when the bytes on disk still hash to
 * `baseSha256`.
 */
export interface GitWriteFileRequest {
  readonly sessionId: string
  /** Repository whose browse root contains the file (same tag as file-content). */
  readonly repo?: string
  /** The root the draft was read from. A precondition, never a selector. */
  readonly expectedRoot?: string
  /** Browse-root-relative path (untrusted). */
  readonly path: string
  /** LF-normalized text without a BOM; the host restores the file's own
   * line endings and BOM. */
  readonly content: string
  /** sha256 of the disk bytes the edit started from (file-content.sha256). */
  readonly baseSha256: string
}

export type GitWriteFileResult =
  | { readonly ok: true; readonly value: Extract<GitQueryResult, { kind: 'file-content' }> }
  | { readonly ok: false; readonly error: {
      readonly code: GitErrorCode
      readonly message?: string
      /** `file-changed` only: fingerprint of the bytes now on disk, so an
       * explicit "overwrite" is still a compare-and-swap against them. */
      readonly currentSha256?: string
      /** `not-editable` only, when an edit rule on the bytes or the file
       * blocked the save. */
      readonly reason?: FileEditBlock
    } }

// ── version (update check) ────────────────────────────────────────────────

export interface GitVersionRequest {
  /** True → query the GitHub releases API; false/absent → local view only. */
  readonly check?: boolean
}

export interface GitVersionInfo {
  readonly current: string
  readonly repositoryUrl?: string
  readonly latest?: string
  readonly updateAvailable: boolean
  readonly releaseUrl?: string
  readonly checkedRemote: boolean
  readonly error?: string
}
