/**
 * Workspace resolution + snapshot orchestration (framework-neutral).
 */
import { sep } from 'node:path'
import type { GitRunResult, GitRunner } from './git.js'
import type { AgentDefaultModelFace, LlmFace, SessionModelSelection } from './llm-face.js'
import { commitFromFields, parseStatus, sumNumstat } from './parser.js'
import { parseRemote } from './remote.js'
import { snapshotFingerprint } from './snapshot-fingerprint.js'
import { resolveWorktreePathAliases } from './worktree-path-aliases.js'
import { isSafeBranchName, isSafePath, isSafeRemoteName } from './validate.js'
import { isMissingPathError, isOutwardSelector, isWithin, repoDirCertified, repoDirEnvironment, repoDirExternal, repoDirFor, scanRepos, samePath, type RepoFs } from './repos.js'
import {
  basenameWorkspacePath as basename,
  dirnameWorkspacePath as dirname,
  gitReportedPath,
  isAbsoluteWorkspacePath as isAbsolute,
  joinWorkspacePath as join,
  relativeWorkspacePath as relative,
  resolveWorkspacePath as resolve,
  workspacePathKey,
} from './workspace-paths.js'
import { listWorkspaceFiles, scanCodeWorkspace } from './code-workspace.js'
import type { CodeWorkspaceCacheEntry, CodeWorkspaceScan } from './code-workspace.js'
import type { WorkspaceEnvironmentInfo } from './environment.js'
import { checkoutGitDir, isOwnCheckout, parseWorktreePorcelain, worktreeCheckouts } from './worktrees.js'
import type { WorktreeCheckout, WorktreeInfo } from './worktrees.js'
import { FLOW_WORKTREE_POOL, MAX_BYTES_LIMITS, REPO_LIMITS, SUGGEST_LANGUAGE_DEFAULT, SUGGEST_LANGUAGES, SUGGEST_LIMITS, SUGGEST_PROMPT_MAX_BYTES, FULL_CHANGES_MAX } from './types.js'
import type { ChangesViewMode, DiffViewMode, FontDelta, GraphStyle, GitChange, GitCommit, GitErrorCode, GitPanelPlacement, GitRemote, GitRepoEntry, GitRepoList, GitSnapshot, GitSnapshotResult, MarkerContent, MarkerPosition, MarkerStyle, SuggestLanguage, TruncationReason, WorktreeStats } from './types.js'
import { isMarkerContent, isMarkerPosition, isMarkerStyle } from './types.js'

export interface GitPanelConfig {
  readonly timeoutMs: number
  /** Per-command stdout cap; also the per-side image-diff and image-preview
   * payload cap. Range 64 KiB – 64 MiB. */
  readonly maxBytes: number
  readonly maxChanges: number
  readonly refreshIntervalMs: number
  /** Probe worktrees and nested repositories for the repository list. Off →
   * the list is the cwd's own repository alone (none when the cwd is not one). */
  readonly detectCheckouts: boolean
  /** Follow the session's live working directory into another checkout of its
   * own repository. Off → the panel stays on the manual switch path (the
   * behavior before ADR-0041). */
  readonly followSessionCheckout: boolean
  /** Ceiling for one repository list. Each certified worktree row takes a
   * slot and the nested scan fills the rest; `.code-workspace` roots and the
   * session's DSH workspace environment roots are explicit rather than
   * detected and sit beyond it (ADR-0030, ADR-0049). Range 10–100. */
  readonly repoLimit: number
  /** The file browser follows repository switches; off → it stays at the
   * project root (the workspace the cwd belongs to). */
  readonly filesFollowRepo: boolean
  /** Picking a repository folds the repository list; off → the list stays open
   * until its head line is clicked. */
  readonly collapseReposOnPick: boolean
  /** The file browser may edit allow-listed config / document files. */
  readonly allowFileEdit: boolean
  /** Fold Java/Kotlin package paths in the file browser: a run of single-child
   * package directories becomes one dotted row, and the `src` skeleton is
   * projected into `src/main/java`-style source roots. */
  readonly compactPackages: boolean
  /** The file browser offers Git blame: hover a source line to see the commit
   * that last changed it, or keep the blame column beside the line numbers.
   * Off → the `blame` query refuses and the client shows neither. */
  readonly filesBlame: boolean
  /** Which `.code-workspace` file may certify repositories outside the cwd:
   * `off` (default), `auto` (discover one in the cwd), or an explicit file
   * name in the cwd. See ADR-0030. */
  readonly codeWorkspace: string
  /** Appearance of the input-bar git marker (issue #165). */
  readonly markerStyle: MarkerStyle
  /** Where the marker renders: in the composer toolbar or on its own row
   * above the composer card. Client presentation only (the client reads it
   * from the settings mirror); the host keeps the default and validation. */
  readonly markerPosition: MarkerPosition
  /** What the marker names: the repository and branch, only the branch, or
   * only the checkout directory. Client presentation only, same path as
   * `markerPosition`. */
  readonly markerContent: MarkerContent
  /** Whether the Git Flow entries show in the branch list. The actions stay
   * available to the host either way; this only hides the entry (see the About
   * dialog's switch-off, which reports how to turn it back on). */
  readonly flowEnabled: boolean
  /** Where the panel is mounted: the view tab, the right sidebar, or both. */
  readonly placement: GitPanelPlacement
  /** Hide the platform composer while the conversation Git tab is open
   * (issue #171). Client presentation only: the client reads it from the
   * settings mirror, so it never rides a session snapshot. */
  readonly hideComposer: boolean
  /** Default diff layout the views open with (user can switch per-diff). */
  readonly defaultDiffView: DiffViewMode
  /** Changes-list presentation: flat rows or a directory tree. */
  readonly changesView: ChangesViewMode
  /** Commit-graph line style (parallel = VSCode-like, compact = git log). */
  readonly graphStyle: GraphStyle
  /** Panel font-size step: -1 / 0 / +1. */
  readonly fontDelta: FontDelta
  /** Whether the "AI suggest" button shows in the commit box. */
  readonly suggestEnabled: boolean
  /** Language the generated message is written in; `auto` follows repo history. */
  readonly suggestLanguage: SuggestLanguage
  /** Custom writing rules; empty selects the built-in instructions. */
  readonly suggestPrompt: string
  /** Invalid custom configuration blocks suggest only, not other Git queries. */
  readonly suggestPromptInvalid?: true
  /** Max diff bytes sent to the model; beyond this the diff is truncated. Range 16–512 KiB. */
  readonly suggestMaxBytes: number
  /** Model output token budget (reasoning tokens count against it on thinking models). Range 256–16384. */
  readonly suggestMaxOutputTokens: number
  /** Timeout for one suggest call. Range 5–120 s. */
  readonly suggestTimeoutMs: number
  /** Optional provider/model route override; absent → the agent default. */
  readonly suggestProvider?: string
  readonly suggestModel?: string
  /** Adapter-owned effort for the fixed route; absent → omit from the request
   * (the model / adapter default applies). Ignored when the route is not fixed. */
  readonly suggestReasoningEffort?: string
}

export const DEFAULT_CONFIG: GitPanelConfig = {
  timeoutMs: 8000,
  maxBytes: MAX_BYTES_LIMITS.default,
  maxChanges: 1000,
  refreshIntervalMs: 30000,
  detectCheckouts: true,
  followSessionCheckout: true,
  repoLimit: REPO_LIMITS.default,
  filesFollowRepo: false,
  collapseReposOnPick: false,
  allowFileEdit: true,
  compactPackages: true,
  filesBlame: true,
  codeWorkspace: 'off',
  markerStyle: 'pill',
  markerPosition: 'inline',
  markerContent: 'full',
  flowEnabled: true,
  placement: 'all',
  hideComposer: false,
  defaultDiffView: 'unified',
  changesView: 'flat',
  graphStyle: 'parallel',
  fontDelta: 0,
  suggestEnabled: true,
  suggestLanguage: SUGGEST_LANGUAGE_DEFAULT,
  suggestPrompt: '',
  suggestMaxBytes: SUGGEST_LIMITS.maxBytes.default,
  suggestMaxOutputTokens: SUGGEST_LIMITS.maxOutputTokens.default,
  suggestTimeoutMs: SUGGEST_LIMITS.timeoutMs.default,
}

export function normalizeConfig(raw: unknown): GitPanelConfig {
  const c = (raw ?? {}) as Partial<GitPanelConfig>
  // Migration: a profile written before #165 has no `markerStyle` and carries
  // the boolean `showInputPill` instead. The field is declared without a
  // schema default on purpose, so "unset" survives config resolution — that is
  // the only signal distinguishing an old profile from one that chose the
  // capsule explicitly.
  const chosenStyle = unwrapVolatile((c as { markerStyle?: unknown }).markerStyle)
  const legacyShown = readBool((c as { showInputPill?: unknown }).showInputPill, true)
  // Positive integers only: 0 / fractional / non-finite fall back to the
  // default, so a stray `maxChanges: 1.5` can't reach `slice(0, 1.5)`.
  const num = (v: unknown, d: number): number =>
    (typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : d)
  // Suggest limits are volatile, user-configurable fields: unwrap the
  // schemastery `{ get() }` ref first (as readBool does — resolveConfig wraps
  // every .volatile() field in one), then clamp a legal number into range;
  // a silent default fallback would drop a live-edited value, and anything
  // non-numeric falls back.
  const clampLimit = (v: unknown, limit: { readonly min: number; readonly max: number; readonly default: number }): number => {
    const raw = unwrapVolatile(v)
    return typeof raw === 'number' && Number.isFinite(raw) ? Math.min(limit.max, Math.max(limit.min, Math.floor(raw))) : limit.default
  }
  // Provider/model overrides must be supplied together; a lone half is ignored
  // so a mistyped profile degrades to the agent default route. The effort is
  // only meaningful on a fixed route, so an unpaired config drops it too —
  // no half-applied residual can survive a broken pair. All three are volatile:
  // unwrap the `{ get() }` ref before the pair check, or a live-edited route
  // never matches and suggest falls back to the session model.
  const provider = unwrapVolatile(c.suggestProvider)
  const model = unwrapVolatile(c.suggestModel)
  const effort = unwrapVolatile(c.suggestReasoningEffort)
  const route = typeof provider === 'string' && provider !== ''
    && typeof model === 'string' && model !== ''
    ? {
      suggestProvider: provider,
      suggestModel: model,
      ...(typeof effort === 'string' && effort !== '' ? { suggestReasoningEffort: effort } : {}),
    }
    : {}
  return {
    timeoutMs: num(c.timeoutMs, DEFAULT_CONFIG.timeoutMs),
    maxBytes: clampLimit(c.maxBytes, MAX_BYTES_LIMITS),
    maxChanges: num(c.maxChanges, DEFAULT_CONFIG.maxChanges),
    refreshIntervalMs: num(c.refreshIntervalMs, DEFAULT_CONFIG.refreshIntervalMs),
    detectCheckouts: readBool(c.detectCheckouts, DEFAULT_CONFIG.detectCheckouts),
    followSessionCheckout: readBool(c.followSessionCheckout, DEFAULT_CONFIG.followSessionCheckout),
    repoLimit: clampLimit(c.repoLimit, REPO_LIMITS),
    filesFollowRepo: readBool(c.filesFollowRepo, DEFAULT_CONFIG.filesFollowRepo),
    collapseReposOnPick: readBool(c.collapseReposOnPick, DEFAULT_CONFIG.collapseReposOnPick),
    allowFileEdit: readBool(c.allowFileEdit, DEFAULT_CONFIG.allowFileEdit),
    compactPackages: readBool(c.compactPackages, DEFAULT_CONFIG.compactPackages),
    filesBlame: readBool(c.filesBlame, DEFAULT_CONFIG.filesBlame),
    codeWorkspace: readCodeWorkspace(c.codeWorkspace, DEFAULT_CONFIG.codeWorkspace),
    markerStyle: chosenStyle === undefined
      ? (legacyShown ? 'pill' : 'off')
      : readMarkerStyle(chosenStyle, 'pill'),
    markerPosition: readMarkerPosition(c.markerPosition, DEFAULT_CONFIG.markerPosition),
    markerContent: readMarkerContent(c.markerContent, DEFAULT_CONFIG.markerContent),
    flowEnabled: readBool(c.flowEnabled, DEFAULT_CONFIG.flowEnabled),
    placement: readPlacement(c.placement, DEFAULT_CONFIG.placement),
    hideComposer: readBool(c.hideComposer, DEFAULT_CONFIG.hideComposer),
    defaultDiffView: readDiffView(c.defaultDiffView, DEFAULT_CONFIG.defaultDiffView),
    changesView: readChangesView(c.changesView, DEFAULT_CONFIG.changesView),
    graphStyle: readGraphStyle(c.graphStyle, DEFAULT_CONFIG.graphStyle),
    fontDelta: readFontDelta(c.fontDelta),
    suggestEnabled: readBool(c.suggestEnabled, DEFAULT_CONFIG.suggestEnabled),
    suggestLanguage: readSuggestLanguage(c.suggestLanguage, DEFAULT_CONFIG.suggestLanguage),
    ...readSuggestPrompt(c.suggestPrompt),
    suggestMaxBytes: clampLimit(c.suggestMaxBytes, SUGGEST_LIMITS.maxBytes),
    suggestMaxOutputTokens: clampLimit(c.suggestMaxOutputTokens, SUGGEST_LIMITS.maxOutputTokens),
    suggestTimeoutMs: clampLimit(c.suggestTimeoutMs, SUGGEST_LIMITS.timeoutMs),
    ...route,
  }
}

/** Unwrap a schemastery volatile reference (`{ get() }`) to its live value;
 * pass non-volatile values through unchanged. */
function unwrapVolatile(value: unknown): unknown {
  return value !== null && typeof value === 'object' && 'get' in value && typeof (value as { get: unknown }).get === 'function'
    ? (value as { get(): unknown }).get()
    : value
}

/**
 * Read the panel-mount field, unwrapping a schemastery volatile ref. An
 * unknown string (a hand-edited profile, or a value from a newer version)
 * falls back to the default rather than mounting nowhere.
 */
export function readPlacement(value: unknown, fallback: GitPanelPlacement): GitPanelPlacement {
  const raw = unwrapVolatile(value)
  return raw === 'all' || raw === 'tab' || raw === 'sidebar' ? raw : fallback
}

/** Read the marker-appearance field, unwrapping a schemastery volatile ref.
 * The schema rejects an unknown string before this runs, so the fallback only
 * covers a hand-built config (tests) — the caller decides it, because a
 * pre-#165 profile has to fall back to its own legacy switch instead. */
export function readMarkerStyle(value: unknown, fallback: MarkerStyle): MarkerStyle {
  const raw = unwrapVolatile(value)
  return isMarkerStyle(raw) ? raw : fallback
}

/** Read the marker-position field, unwrapping a schemastery volatile ref. */
export function readMarkerPosition(value: unknown, fallback: MarkerPosition): MarkerPosition {
  const raw = unwrapVolatile(value)
  return isMarkerPosition(raw) ? raw : fallback
}

/** Read the marker-content field, unwrapping a schemastery volatile ref. */
export function readMarkerContent(value: unknown, fallback: MarkerContent): MarkerContent {
  const raw = unwrapVolatile(value)
  return isMarkerContent(raw) ? raw : fallback
}

/**
 * Read the default-diff-view field, unwrapping a schemastery volatile ref. */
export function readDiffView(value: unknown, fallback: DiffViewMode): DiffViewMode {
  const raw = unwrapVolatile(value)
  return raw === 'unified' || raw === 'split' ? raw : fallback
}

/** Read the changes-list view field, unwrapping a schemastery volatile ref. */
export function readChangesView(value: unknown, fallback: ChangesViewMode): ChangesViewMode {
  const raw = unwrapVolatile(value)
  return raw === 'flat' || raw === 'tree' ? raw : fallback
}

/** Read the commit-graph style field, unwrapping a schemastery volatile ref. */
export function readGraphStyle(value: unknown, fallback: GraphStyle): GraphStyle {
  const raw = unwrapVolatile(value)
  return raw === 'parallel' || raw === 'compact' ? raw : fallback
}

/** Read the panel font-size step, unwrapping a schemastery volatile ref. */
export function readFontDelta(value: unknown): FontDelta {
  const raw = unwrapVolatile(value)
  return raw === -1 || raw === 1 ? raw : 0
}

/**
 * Read the commit-message language field, unwrapping a schemastery volatile
 * ref. An unknown string (a hand-edited profile, or a value from a newer
 * version) falls back to the default rather than reaching the prompt.
 */
export function readSuggestLanguage(value: unknown, fallback: SuggestLanguage): SuggestLanguage {
  const raw = unwrapVolatile(value)
  return typeof raw === 'string' && (SUGGEST_LANGUAGES as readonly string[]).includes(raw)
    ? raw as SuggestLanguage
    : fallback
}

/** Normalize custom rules without making unrelated endpoints fail on bad config. */
export function readSuggestPrompt(value: unknown): Pick<GitPanelConfig, 'suggestPrompt' | 'suggestPromptInvalid'> {
  try {
    const raw = unwrapVolatile(value)
    if (raw === undefined) return { suggestPrompt: '' }
    if (typeof raw === 'string') {
      if (raw.trim() === '') return { suggestPrompt: '' }
      if (Buffer.byteLength(raw, 'utf8') <= SUGGEST_PROMPT_MAX_BYTES) return { suggestPrompt: raw }
    }
  } catch {
    // A failing volatile getter is invalid only for this optional AI feature.
  }
  return { suggestPrompt: '', suggestPromptInvalid: true }
}

/**
 * Read a boolean config field, unwrapping a schemastery volatile reference
 * (`{ get() }`) so a live-editable toggle reflects the latest value. Absent or
 * unrecognized shapes fall back to the default.
 */
export function readBool(value: unknown, fallback: boolean): boolean {
  const raw = unwrapVolatile(value)
  return typeof raw === 'boolean' ? raw : fallback
}

/**
 * Read the `.code-workspace` setting, unwrapping a schemastery volatile ref.
 *
 * The raw value is preserved (trimmed) rather than coerced to `off` when it
 * looks wrong: a typo in the file name is the most likely user error, and a
 * silent fallback would hide it. Classification happens per session, where the
 * cwd is known and the result can be reported (`GitRepoList.codeWorkspace`) —
 * no filesystem access happens for a shape that can never name a file.
 */
export function readCodeWorkspace(value: unknown, fallback: string): string {
  const raw = unwrapVolatile(value)
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  return trimmed === '' ? 'off' : trimmed
}

/** Host capabilities the snapshot needs, structurally injected. */
export interface SnapshotDeps {
  readonly run: GitRunner
  readonly fs: {
    realpath(path: string): Promise<string>
    /** `isDirectory` / `isFile` report the *resolved* type (symlinks are followed). */
    stat(path: string): Promise<{ mtimeMs: number; size: number; mode: number; isDirectory(): boolean; isFile(): boolean }>
    /** The link itself, never followed: a dangling symlink has no `stat`, so
     * this is the only way to see one. Rejects when nothing exists there. */
    lstat(path: string): Promise<{
      isFile(): boolean
      isDirectory(): boolean
      isSymbolicLink(): boolean
      readonly dev?: number
      readonly ino?: number
      readonly size?: number
      readonly mtimeMs?: number
      readonly ctimeMs?: number
    }>
    /** Raw bytes (no encoding) — image sides for the image-diff query. */
    readFile(path: string): Promise<Buffer>
    /**
     * A symlink's target text, else null. git stores the LINK as the worktree
     * blob (mode 120000), so the diff's new side is the target string, not the
     * file it points at — following the link would describe a different file.
     */
    symlinkTarget(path: string): Promise<string | null>
    /** One directory's entries (name + is-directory) — the file browser. */
    readdir(path: string): Promise<ReadonlyArray<{ name: string; isDirectory: boolean }>>
    /** Recursive remove (force) — untracked discards pass whole directories; temp-blob cleanup passes files. */
    remove(path: string): Promise<void>
    /** Create `path` exclusively (`wx`: fails when anything, including a
     * symlink, already sits there), write `data`, and set the permission bits
     * to exactly `mode` (no umask). The file-edit temp file. */
    writeExclusive(path: string, data: Buffer, mode: number): Promise<void>
    /** Atomically replace `to` with `from` (same directory). */
    rename(from: string, to: string): Promise<void>
    /** Remove one file (not a directory). The file-edit temp-file cleanup. */
    unlink(path: string): Promise<void>
    /** Whether this process may write `path` itself (`access(W_OK)`); false
     * on any error. A `rename` only needs the directory to be writable, so the
     * file-edit path asks this first to honour a read-only file. */
    writable(path: string): Promise<boolean>
  }
  readonly sessions: {
    liveCwd(sessionId: string): string | undefined
    persistedMeta(sessionId: string): Promise<{ cwd?: string } | undefined>
  }
  readonly signal?: AbortSignal
  /**
   * Optional cwd+selector→root cache. Resolving the work-tree root runs a
   * `git rev-parse` + `realpath` on every call; sharing this map across a
   * session's snapshot/query/run calls collapses that to one spawn per distinct
   * (cwd, repository) pair. The key is built by `rootCacheKey`, so the default
   * repository and a nested one under the same cwd never alias.
   */
  readonly rootCache?: Map<string, string>
  /**
   * Optional negative cache (cwd+selector → expiry epoch ms), so a session whose
   * directory is not a git repo does not spawn `rev-parse` on every 30s poll.
   * Short-lived (see NEG_CACHE_MS) so a repo created under the cwd is picked up
   * soon after.
   */
  /**
   * Optional root→checkout-role cache. The role belongs to the checkout, not to
   * this poll: a probe that timed out or answered garbage must not flip the
   * marker (and the business fingerprint) back to the primary-checkout shape
   * for one tick. Only a successful probe writes here; a failed one reuses the
   * last answer for that root.
   */
  readonly checkoutRoles?: Map<string, 'main' | 'linked'>
  readonly rootNegCache?: Map<string, number>
  /**
   * Optional cache for the `.code-workspace` scan, keyed by the realpath'd
   * session cwd plus the file path and its mtime/size stamp. A rescan attempts
   * up to `CODE_WORKSPACE_MAX_ATTEMPTS` folders and spawns `git rev-parse` for
   * each attempt that passes the `.git` probe, at most `CODE_WORKSPACE_MAX_ROOTS`
   * of which become roots; without this cache every 30-second snapshot of an
   * external repository would repeat them. Entries expire (see
   * `CODE_WORKSPACE_CACHE_TTL_MS`), so an edited file misses and a folder that
   * did not resolve yet is probed again; a deleted file simply stops producing
   * roots.
   */
  readonly codeWorkspaceCache?: Map<string, CodeWorkspaceCacheEntry>
  /**
   * Optional cache for the set of checkouts the session's repositories own
   * (ADR-0035, ADR-0030). Every request whose selector leaves the cwd asks that
   * door, and the set only changes when the user runs `git worktree add` /
   * `remove` / `prune`, so one `git worktree list` per repository serves a short
   * window instead of every diff and directory listing. Each entry carries the
   * checkout's own identity (the git dir its `.git` resolves to) and the
   * repository that identity belongs to, and is re-verified on every hit, so a
   * path reused by a different repository is dropped rather than admitted; a
   * read that failed is never cached, and the map is bounded.
   */
  readonly worktreeCache?: Map<string, WorktreeCertCacheEntry>
  /**
   * Optional per-request resolvers for the host model services (see
   * llm-face.ts). Resolved on every suggest call — never frozen at
   * construction — so a provider fiber that activates late or restarts is
   * picked up. Absent in deployments without a model backend; the suggest
   * endpoint then reports `llm-unavailable` instead of failing activation.
   */
  readonly getLlm?: () => LlmFace | undefined
  readonly getAgentDefaultModel?: () => AgentDefaultModelFace | undefined
  /** The session's durable model selection (projection next); undefined when
   * the session has never selected a model. */
  readonly getSessionModel?: (sessionId: string) => SessionModelSelection | undefined
  /**
   * The DSH workspace environment a session follows (dsh >= 0.4, ADR-0049).
   * Resolved per request so a workspace registry that mounts after this plugin
   * (or restarts under it) is picked up. Absent on older hosts and on
   * compositions without a workspace registry, where the source contributes
   * nothing and the cwd scan plus `.code-workspace` are unchanged.
   */
  readonly workspaceEnvironment?: (sessionId: string) => WorkspaceEnvironmentInfo | undefined
  /**
   * Optional cache for the certified roots of one environment. Keyed by
   * environment id + `updatedAt` + the ordered directory list. A fully answered
   * scan is cached for `ENVIRONMENT_CACHE_TTL_MS`; a scan with unanswered
   * directories keeps its `partial` flag and is cached for
   * `ENVIRONMENT_PARTIAL_CACHE_TTL_MS`. A hit re-checks each root's realpath,
   * directory type and `.git` marker; a changed marker re-runs certification,
   * and an unreadable root is withheld as `partial`. A cancelled scan is not
   * cached.
   */
  readonly environmentCache?: Map<string, EnvironmentCacheEntry>
}

/** Non-repo negative-cache lifetime; short so a freshly-created repo is seen. */
const NEG_CACHE_MS = 15_000

/** How long the certified-worktree set may answer requests before git is
 * asked again (ADR-0035). The set changes only through `git worktree add` /
 * `remove` / `prune`; a hit is re-verified against each checkout's own `.git`
 * entry, and a selector the set refuses is retried once against a fresh read,
 * so a window that has just gone stale costs a spawn instead of an error. */
const WORKTREE_CERT_CACHE_MS = 15_000

/** Ceiling on one repository's certified checkouts: a repository with hundreds
 * of them must not turn one selector into hundreds of realpath comparisons. The
 * set spans several repositories now, so this is per repository, not per set.
 * Rows past it are listed as `uncertified` — the list reads its selectability
 * from the same per-repository answer. */
const WORKTREE_CERT_MAX = 64

/** Total worktree rows one repository list may carry across every repository it
 * lists. The cap belongs to the switcher, not to one repository: a workspace of
 * many projects must not turn a single list into thousands of rows. Past it the
 * list reports `worktrees: 'failed'` — "there are more, I did not read them" —
 * so the client keeps remembered picks instead of pruning on a truncated answer
 * (ADR-0038). */
const REPO_WORKTREE_ROWS_MAX = 128

/** Ceiling on cached cwd entries: one per session directory, and a working
 * tree that moves around must not grow the map without end. Matches the
 * `.code-workspace` scan cache. */
const WORKTREE_CERT_CACHE_MAX = 32

/**
 * How long one environment directory scan may answer before it is certified
 * again. The environment record itself is read from the registry on every
 * request (a cheap synchronous read); this TTL covers the filesystem + git
 * certification of its directories. Mirrors the `.code-workspace` scan: an
 * edited environment changes its `updatedAt` and misses immediately.
 */
const ENVIRONMENT_CACHE_TTL_MS = 60_000

/** A scan that could not answer every directory is still cached briefly. A
 * persistent permission/git failure or a timeout must not turn every later
 * repository-list and outward-browse request into another full scan. The
 * partial flag is preserved and the normal window is retried after this. */
const ENVIRONMENT_PARTIAL_CACHE_TTL_MS = 15_000

/** Ceiling on cached environment scans: one per environment identity. */
const ENVIRONMENT_CACHE_MAX = 32

/** Ceiling on environment directories attempted and certified in one scan.
 * The platform stores an unbounded resource list; this keeps one repository
 * list from spawning an unbounded number of git probes. A scan that hits the
 * ceiling reports `partial`, so the client keeps remembered picks. */
const ENVIRONMENT_MAX_ATTEMPTS = 200
const ENVIRONMENT_MAX_ROOTS = 50

/** Bounded fan-out for environment directory probes. */
const ENVIRONMENT_PROBE_CONCURRENCY = 8

/** Total wall-clock budget for one environment scan. A git command that is
 * still running is aborted through the scan's own signal; the request's signal
 * is left alone so the caller can distinguish a budget cutoff from a cancelled
 * request. */
const ENVIRONMENT_SCAN_BUDGET_MS = 10_000

/** Cheap identity of a directory's `.git` marker, used to decide whether a
 * cache hit can trust the old certification or has to ask git again. */
interface EnvironmentRootMarker {
  readonly root: string
  readonly kind: 'dir' | 'file' | 'other'
  readonly dev?: number
  readonly ino?: number
  readonly size?: number
  readonly mtimeMs?: number
  readonly ctimeMs?: number
}

/** One certified environment directory scan. */
export interface EnvironmentCacheEntry {
  readonly at: number
  readonly environmentId: string
  readonly updatedAt: string
  readonly roots: readonly string[]
  /** Markers of the roots above; absent on an entry written by an older
   * in-memory build, which forces one re-certification. */
  readonly markers?: readonly EnvironmentRootMarker[]
  /** The scan had at least one unanswered directory. The entry is kept only
   * for `ENVIRONMENT_PARTIAL_CACHE_TTL_MS`, not the full cache window. */
  readonly partial?: true
}

/** One environment's directories after filesystem + git certification. */
interface EnvironmentScan {
  readonly environmentId: string
  readonly updatedAt: string
  /** Absolute realpaths that are Git work-tree tops. */
  readonly roots: readonly string[]
  /** At least one listed directory could not be inspected or probed. */
  readonly partial: boolean
  /** The request was cancelled while scanning. */
  readonly cancelled?: true
}

/** One certified checkout: its root and the git dir its `.git` resolved to, so
 * a later hit can tell "still this repository's checkout" from "same path, now
 * some other repository". */
export interface WorktreeCertCheckout {
  readonly root: string
  /** Git dir the `.git` entry resolved to; the identity, not the path. */
  readonly gitdir: string
  /** Whether this is the repository's primary work tree. */
  readonly primary: boolean
  /** The repository this checkout belongs to: its common git dir. One session
   * can reach several repositories (the cwd's own, and the roots a
   * `.code-workspace` file certifies), so identity is per checkout rather than
   * per set (ADR-0035). */
  readonly commonDir: string
}

/** One cached certification set, stamped with when it was read. The key carries
 * the `.code-workspace` setting the external half was built under, so a
 * different setting is a different entry. */
export interface WorktreeCertCacheEntry {
  readonly at: number
  readonly checkouts: readonly WorktreeCertCheckout[]
  /** The workspace-file roots this answer was built from. A hit re-reads the
   * file (cached by its own stamp) and only reuses the entry while the same
   * roots are still certified: removing a folder from `.code-workspace` has to
   * take its whole family out of the door at once, not when the window ends. */
  readonly anchors?: readonly string[]
}

/**
 * Parse every fetch remote from `git remote -v`, preserving the output order.
 * Lines look like `origin\thttps://…\t(fetch)`; a remote appears once even when
 * it has several fetch refspecs.
 */
export function parseFetchRemotes(stdout: string): GitRemote[] {
  const byName = new Map<string, GitRemote>()
  for (const line of stdout.split('\n')) {
    const m = line.match(/^(\S+)\t(\S+)\s+\(fetch\)$/)
    if (m === null) continue
    const name = m[1]!
    if (!byName.has(name)) byName.set(name, parseRemote(name, m[2]!))
  }
  return [...byName.values()]
}

/** Push URLs may contain spaces (a local bare repo path, for example). Keep
 * only the name, and coalesce remotes with more than one push URL. */
export function parsePushRemoteNames(stdout: string): string[] {
  const names = new Set<string>()
  for (const line of stdout.split('\n')) {
    const name = line.match(/^(\S+)\t.+\s+\(push\)\r?$/)?.[1]
    if (name !== undefined && isSafeRemoteName(name)) names.add(name)
  }
  return [...names]
}

/**
 * Pick the primary remote from `git remote -v` output and parse its fetch URL.
 * Prefers `origin`; otherwise the first remote listed. Lines look like
 * `origin\thttps://…\t(fetch)` — only `(fetch)` rows are considered.
 */
export function parsePrimaryRemote(stdout: string): GitRemote | null {
  const remotes = parseFetchRemotes(stdout)
  if (remotes.length === 0) return null
  return remotes.find((r) => r.name === 'origin') ?? remotes[0]!
}

/**
 * mtime fan-out ceiling. `maxChangeMtime` spawns one `fs.stat` per changed
 * file; on a work tree with thousands of changes — issue #16's pathological
 * case, e.g. an un-ignored build/deps directory — that flooded the host every
 * poll. Above this many total changes the mtime pass is skipped and the stats
 * are marked `partial`; the cheap O(n) counts stay exact. The untracked line
 * pass has its own, lower ceiling (UNTRACKED_NUMSTAT_LIMIT) because it spawns a
 * git process per file.
 */
const STATS_FANOUT_LIMIT = 200

/**
 * Untracked line counts need one `git diff --no-index` subprocess per file,
 * which is three orders of magnitude more expensive than the mtime fan-out's
 * `fs.stat` (measured: 32 spawns ≈ 157ms, 150 ≈ 0.6–0.8s; 150 stats ≈ 0.35ms).
 * With `--untracked-files=all` a brand-new directory turns into many file
 * entries, so this fan-out gets its own, much lower ceiling: beyond it the
 * untracked lines are omitted and the stats are marked partial instead of
 * flooding the host on every poll.
 */
const UNTRACKED_NUMSTAT_LIMIT = 32

export type WorkspaceResolution =
  | { readonly ok: true; readonly root: string }
  | { readonly ok: false; readonly failure: GitSnapshotResult & { ok: false } }

/**
 * Resolve a directory root for the file browser, which must work outside a git
 * repository too. Inside a repo it is the work-tree top; otherwise it falls
 * back to the session's cwd (realpath'd) so directory listing / file preview
 * still function. Only a missing cwd is a hard failure.
 *
 * A selector that no longer names a repository reports the failure instead of
 * browsing something else, so the file tree can never disagree with the picker.
 * Failures that answer nothing about the selector — git missing — keep the cwd
 * fallback: every listing would fail otherwise, with no way back to the default.
 */
export async function resolveBrowseRoot(
  deps: SnapshotDeps,
  sessionId: string,
  repo?: string,
  codeWorkspace: string = 'off',
): Promise<{ ok: true; root: string; isGitRepo: boolean } | { ok: false; error: { code: GitErrorCode; message?: string } }> {
  const ws = await resolveWorkspace(deps, sessionId, repo, codeWorkspace)
  if (ws.ok) return { ok: true, root: ws.root, isGitRepo: true }
  const err = ws.failure.error
  // A selector the host cannot resolve is the picker's own stale state: browsing
  // the cwd instead would show a tree the list does not mark as selected.
  if (err.code === 'invalid-repo') return { ok: false, error: mapWorkspaceFailure(ws.failure) }
  // Both "not a git repo" and "git not installed" still browse the cwd: in the
  // former git told us it's not a repo, in the latter git never ran at all, but
  // either way the directory listing / file preview run off the plain cwd. A
  // selector backed by a missing git lands here too — no entry could be
  // confirmed, and the browser would otherwise be dead on every path.
  if ((err.code === 'not-a-git-repo' || err.code === 'git-unavailable') && 'cwd' in err && err.cwd !== undefined && err.cwd !== '') {
    try {
      return { ok: true, root: await deps.fs.realpath(err.cwd), isGitRepo: false }
    } catch {
      return { ok: false, error: { code: 'git-error' } }
    }
  }
  return { ok: false, error: mapWorkspaceFailure(ws.failure) }
}

/** Preserve git's three outcomes through workspace-folder certification. */
async function gitToplevel(deps: SnapshotDeps, dir: string): Promise<string | false | null> {
  const probe = await probeToplevel(deps, dir)
  if (probe === null || probe === false) return probe
  return await deps.fs.realpath(probe).catch(() => null)
}

/** `git rev-parse --show-toplevel` in `dir`: the raw top, false when git
 * answered that `dir` is in no work tree, null when git itself could not
 * answer (missing, cancelled, timed out). */
async function probeToplevel(deps: SnapshotDeps, dir: string): Promise<string | false | null> {
  const probe = await runCommand(deps.run, ['git', 'rev-parse', '--show-toplevel'], dir, 'toplevel', deps.signal)
  if ('failure' in probe) return null
  if (probe.run.cancelled || probe.run.timedOut) return null
  const out = probe.run.exitCode === 0 ? probe.run.stdout.trim() : ''
  if (out !== '') return gitReportedPath(dir, out)
  // Only git's own "not a repository" answer is definitive. Permission errors,
  // dubious ownership and an unreadable .git are unanswered, not absence.
  return /not a git repository/i.test(probe.run.stderr) ? false : null
}

/** External repository roots the session's `.code-workspace` file certifies. */
export async function sessionExternalRoots(
  deps: SnapshotDeps,
  cwd: string,
  codeWorkspace: string,
): Promise<CodeWorkspaceScan> {
  return scanCodeWorkspace(
    deps.fs,
    (dir) => gitToplevel(deps, dir),
    cwd,
    codeWorkspace,
    deps.codeWorkspaceCache,
    deps.signal,
  )
}

/**
 * The session's DSH workspace environment directories that are Git work-tree
 * tops (ADR-0049).
 *
 * `null` means the host has no environment source for the session: no
 * workspace registry, no workspace accounting the session, or no stored
 * environment. An environment that exists but lists no usable directory is an
 * empty scan, not null. Each directory is certified exactly as a
 * `.code-workspace` folder is: the stored physical path must still be its own
 * realpath, must be a directory, and `git rev-parse --show-toplevel` must
 * return that very directory. A directory that exists but is not a work-tree
 * top is skipped (it simply contributes no repository); one whose inspection
 * or git probe could not answer marks the scan `partial`, so the list must
 * not treat the missing row as a removed one.
 *
 * `updatedAt` is the cache key half that changes when the environment is
 * edited; the TTL covers a directory swapped behind the record. A fully
 * answered scan is cached for `ENVIRONMENT_CACHE_TTL_MS`; a scan with
 * unanswered directories keeps its `partial` flag and is cached only for
 * `ENVIRONMENT_PARTIAL_CACHE_TTL_MS`. A cancelled scan is not cached.
 */
function environmentCacheKey(info: WorkspaceEnvironmentInfo): string {
  return info.environmentId + '\u0000' + info.updatedAt + '\u0000' + JSON.stringify(info.directories)
}

function environmentMarker(
  root: string,
  stat: Awaited<ReturnType<SnapshotDeps['fs']['lstat']>>,
): EnvironmentRootMarker {
  return {
    root,
    kind: stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : 'other',
    ...(stat.dev !== undefined ? { dev: stat.dev } : {}),
    ...(stat.ino !== undefined ? { ino: stat.ino } : {}),
    ...(stat.size !== undefined ? { size: stat.size } : {}),
    ...(stat.mtimeMs !== undefined ? { mtimeMs: stat.mtimeMs } : {}),
    ...(stat.ctimeMs !== undefined ? { ctimeMs: stat.ctimeMs } : {}),
  }
}

function sameEnvironmentMarker(a: EnvironmentRootMarker, b: EnvironmentRootMarker): boolean {
  return a.root === b.root
    && a.kind === b.kind
    && a.dev === b.dev
    && a.ino === b.ino
    && a.size === b.size
    && a.mtimeMs === b.mtimeMs
    && a.ctimeMs === b.ctimeMs
}

interface EnvironmentProbe {
  readonly deps: SnapshotDeps
  readonly cancelled: () => boolean
  readonly timedOut: () => boolean
  readonly stopped: () => boolean
  readonly dispose: () => void
}

/** A request-scoped probe budget. It aborts git work when the environment
 * scan runs out of time, but never aborts the caller's request signal. */
function openEnvironmentProbe(deps: SnapshotDeps): EnvironmentProbe {
  const controller = new AbortController()
  const parent = deps.signal
  let timedOut = false
  const onAbort = (): void => { controller.abort() }
  if (parent?.aborted === true) controller.abort()
  else {
    parent?.addEventListener('abort', onAbort, { once: true })
    if (isSignalAborted(parent)) controller.abort()
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, ENVIRONMENT_SCAN_BUDGET_MS)
  return {
    deps: { ...deps, signal: controller.signal },
    cancelled: () => parent?.aborted === true,
    timedOut: () => timedOut,
    stopped: () => parent?.aborted === true || timedOut,
    dispose: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onAbort)
    },
  }
}

type EnvironmentCertification =
  | { readonly kind: 'root'; readonly root: string; readonly marker: EnvironmentRootMarker }
  | { readonly kind: 'absent' }
  | { readonly kind: 'partial' }
  | { readonly kind: 'cancelled' }

/** Certify one stored directory as a work-tree top. Missing or non-top
 * directories are definitive absence; any inspection or git failure is
 * unanswered, and a cancelled request stops the scan. */
async function certifyEnvironmentDirectory(
  probe: EnvironmentProbe,
  dir: string,
): Promise<EnvironmentCertification> {
  if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
  if (dir === '' || !isAbsolute(dir) || dir.includes('\u0000')) return { kind: 'partial' }
  let real: string
  try {
    real = await probe.deps.fs.realpath(dir)
  } catch (error) {
    if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
    return isMissingPathError(error) ? { kind: 'absent' } : { kind: 'partial' }
  }
  if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
  // The registry stores a physical path. A spelling that now resolves
  // somewhere else no longer names the directory the user added.
  if (!samePath(real, dir)) return { kind: 'absent' }
  let stat: Awaited<ReturnType<SnapshotDeps['fs']['stat']>>
  try {
    stat = await probe.deps.fs.stat(real)
  } catch (error) {
    if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
    return isMissingPathError(error) ? { kind: 'absent' } : { kind: 'partial' }
  }
  if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
  if (!stat.isDirectory()) return { kind: 'absent' }
  let markerStat: Awaited<ReturnType<SnapshotDeps['fs']['lstat']>>
  try {
    markerStat = await probe.deps.fs.lstat(join(real, '.git'))
  } catch (error) {
    if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
    return isMissingPathError(error) ? { kind: 'absent' } : { kind: 'partial' }
  }
  if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
  const top = await gitToplevel(probe.deps, real)
  if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
  if (top === null) return { kind: 'partial' }
  if (top === false || !samePath(top, real)) return { kind: 'absent' }
  return { kind: 'root', root: real, marker: environmentMarker(real, markerStat) }
}

/** Re-check a cached root without spawning git unless its filesystem marker
 * changed. A deleted, replaced, non-directory, or `.git`-less root is no
 * longer a work-tree top; an unreadable one is not offered as selectable. */
async function revalidateEnvironmentRoot(
  probe: EnvironmentProbe,
  root: string,
  previous: EnvironmentRootMarker | undefined,
): Promise<EnvironmentCertification> {
  if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
  let real: string
  try {
    real = await probe.deps.fs.realpath(root)
  } catch (error) {
    if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
    return isMissingPathError(error) ? { kind: 'absent' } : { kind: 'partial' }
  }
  if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
  if (!samePath(real, root)) return { kind: 'absent' }
  let stat: Awaited<ReturnType<SnapshotDeps['fs']['stat']>>
  try {
    stat = await probe.deps.fs.stat(real)
  } catch (error) {
    if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
    return isMissingPathError(error) ? { kind: 'absent' } : { kind: 'partial' }
  }
  if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
  if (!stat.isDirectory()) return { kind: 'absent' }
  let markerStat: Awaited<ReturnType<SnapshotDeps['fs']['lstat']>>
  try {
    markerStat = await probe.deps.fs.lstat(join(real, '.git'))
  } catch (error) {
    if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
    return isMissingPathError(error) ? { kind: 'absent' } : { kind: 'partial' }
  }
  if (probe.stopped()) return probe.cancelled() ? { kind: 'cancelled' } : { kind: 'partial' }
  const marker = environmentMarker(real, markerStat)
  if (previous !== undefined && sameEnvironmentMarker(previous, marker)) {
    return { kind: 'root', root: real, marker }
  }
  return await certifyEnvironmentDirectory(probe, root)
}

async function sessionEnvironment(deps: SnapshotDeps, sessionId: string): Promise<EnvironmentScan | null> {
  const info = deps.workspaceEnvironment?.(sessionId)
  if (info === undefined) return null
  const key = environmentCacheKey(info)
  const cancelledScan = (): EnvironmentScan => ({
    environmentId: info.environmentId,
    updatedAt: info.updatedAt,
    roots: [],
    partial: true,
    cancelled: true,
  })
  if (deps.signal?.aborted === true) return cancelledScan()
  const cached = deps.environmentCache?.get(key)
  const cacheWindow = cached?.partial === true ? ENVIRONMENT_PARTIAL_CACHE_TTL_MS : ENVIRONMENT_CACHE_TTL_MS
  if (cached !== undefined && Date.now() - cached.at < cacheWindow) {
    const probe = openEnvironmentProbe(deps)
    try {
      const previous = new Map((cached.markers ?? []).map((marker) => [marker.root, marker]))
      const roots: string[] = []
      const markers: EnvironmentRootMarker[] = []
      let partial = cached.partial === true
      let cancelled = false
      for (let i = 0; i < cached.roots.length && !cancelled; i += ENVIRONMENT_PROBE_CONCURRENCY) {
        if (probe.stopped()) {
          if (probe.cancelled()) cancelled = true
          else partial = true
          break
        }
        const batch = cached.roots.slice(i, i + ENVIRONMENT_PROBE_CONCURRENCY)
        const results = await Promise.all(batch.map((root) => revalidateEnvironmentRoot(probe, root, previous.get(root))))
        for (const result of results) {
          if (result.kind === 'cancelled') {
            cancelled = true
            break
          }
          if (result.kind === 'root') {
            roots.push(result.root)
            markers.push(result.marker)
          } else if (result.kind === 'partial') {
            partial = true
          }
        }
        if (probe.stopped()) {
          if (probe.cancelled()) cancelled = true
          else partial = true
          break
        }
      }
      if (cancelled) return { environmentId: cached.environmentId, updatedAt: cached.updatedAt, roots, partial: true, cancelled: true }
      if (!partial) {
        const changed = roots.length !== cached.roots.length
          || roots.some((root, index) => root !== cached.roots[index])
          || markers.length !== (cached.markers?.length ?? -1)
          || markers.some((marker, index) => {
            const old = cached.markers?.[index]
            return old === undefined || !sameEnvironmentMarker(old, marker)
          })
        if (changed) {
          deps.environmentCache?.set(key, {
            at: cached.at,
            environmentId: cached.environmentId,
            updatedAt: cached.updatedAt,
            roots,
            markers,
          })
        }
      }
      return { environmentId: cached.environmentId, updatedAt: cached.updatedAt, roots, partial }
    } finally {
      probe.dispose()
    }
  }
  const probe = openEnvironmentProbe(deps)
  try {
    const directories = info.directories.slice(0, ENVIRONMENT_MAX_ATTEMPTS)
    let partial = info.directories.length > directories.length
    let cancelled = false
    const roots: string[] = []
    const markers: EnvironmentRootMarker[] = []
    let stop = false
    for (let i = 0; i < directories.length && !stop; i += ENVIRONMENT_PROBE_CONCURRENCY) {
      if (probe.stopped()) {
        if (probe.cancelled()) cancelled = true
        else partial = true
        break
      }
      const batch = directories.slice(i, i + ENVIRONMENT_PROBE_CONCURRENCY)
      const results = await Promise.all(batch.map((dir) => certifyEnvironmentDirectory(probe, dir)))
      for (const result of results) {
        if (result.kind === 'cancelled') {
          cancelled = true
          partial = true
          stop = true
          break
        }
        if (result.kind === 'partial') {
          partial = true
          continue
        }
        if (result.kind === 'root') {
          if (roots.length >= ENVIRONMENT_MAX_ROOTS) {
            partial = true
            stop = true
            break
          }
          if (!roots.some((root) => samePath(root, result.root))) {
            roots.push(result.root)
            markers.push(result.marker)
          }
        }
      }
      if (probe.stopped()) {
        if (probe.cancelled()) cancelled = true
        else partial = true
        stop = true
      }
    }
    if (cancelled) {
      return { environmentId: info.environmentId, updatedAt: info.updatedAt, roots, partial: true, cancelled: true }
    }
    if (!cancelled && deps.environmentCache !== undefined) {
      const cache = deps.environmentCache
      if (cache.size >= ENVIRONMENT_CACHE_MAX) cache.clear()
      cache.set(key, {
        at: Date.now(),
        environmentId: info.environmentId,
        updatedAt: info.updatedAt,
        roots,
        markers,
        ...(partial ? { partial: true } : {}),
      })
    }
    return { environmentId: info.environmentId, updatedAt: info.updatedAt, roots, partial }
  } finally {
    probe.dispose()
  }
}

/**
 * Whether the session's cwd belongs to a repository at all. The certified door
 * (ADR-0035) speaks for the cwd's own repository, so its refusal is evidence
 * only where there is one; in a plain directory (the hub layout) there are no
 * worktree records, and "could not read them" is not "unknown". Null = git
 * itself could not answer. The default repository's own resolution is cached
 * per cwd and is normally in by now, so git only runs when it is not.
 */
async function cwdHasRepository(deps: SnapshotDeps, cwd: string): Promise<boolean | null> {
  const key = rootCacheKey(cwd, '')
  if (deps.rootCache?.get(key) !== undefined) return true
  const negAt = deps.rootNegCache?.get(key)
  if (negAt !== undefined && Date.now() < negAt) return false
  const probe = await probeToplevel(deps, cwd)
  return probe === null ? null : probe !== false
}

/**
 * Whether a selector every door refused is gone for good ('definitive': the
 * refusal may be cached and the client forgets the pick) or only went
 * unanswered ('unverified'). A refusal is unverified only where a door that
 * could have admitted the selector did not get to answer:
 *
 * - The outer doors only ever admit an existing directory outside the cwd, so
 *   a selector that resolves to nothing, or back inside the cwd (`repoDirFor`
 *   already refused it), is refused by every door no matter what they read.
 * - The workspace-file door (ADR-0030) only takes outward selectors, so its
 *   allow-list matters only for those; it could not be built when the setting
 *   names a missing or unreadable file, or several candidates leave it open.
 * - The environment door (ADR-0049) likewise only takes outward selectors; it
 *   could not answer for a directory when its filesystem or git probe did not.
 * - The certified door (ADR-0035) did not answer when the fresh worktree read
 *   failed, unless the cwd belongs to no repository and the door has nothing to
 *   read. Its check comes last: it may cost a git run.
 */
async function refusalKind(
  deps: SnapshotDeps,
  cwd: string,
  rel: string,
  allowListUnknown: boolean,
  certifiedAnswered: boolean,
  environmentUnknown: boolean,
): Promise<'definitive' | 'unverified'> {
  const origin = await deps.fs.realpath(cwd).catch(() => cwd)
  const target = await deps.fs.realpath(resolve(origin, rel)).catch((error: unknown) => isMissingPathError(error) ? false as const : null)
  deps.signal?.throwIfAborted()
  if (target === null) return 'unverified'
  if (target === false || isWithin(origin, target)) return 'definitive'
  if (allowListUnknown && isOutwardSelector(rel)) return 'unverified'
  if (environmentUnknown && isOutwardSelector(rel)) return 'unverified'
  if (certifiedAnswered) return 'definitive'
  return (await cwdHasRepository(deps, cwd)) === false ? 'definitive' : 'unverified'
}

/** The session's cwd: the live session header first, then the persisted one. */
export async function resolveSessionCwd(
  deps: SnapshotDeps,
  sessionId: string,
): Promise<{ readonly ok: true; readonly cwd: string } | { readonly ok: false; readonly failure: GitSnapshotResult & { ok: false } }> {
  let cwd = deps.sessions.liveCwd(sessionId)
  if (cwd === undefined || cwd === '') {
    const meta = await deps.sessions.persistedMeta(sessionId)
    cwd = meta?.cwd
  }
  if (cwd === undefined || cwd === '') {
    return { ok: false, failure: { ok: false, error: { code: 'cwd-unavailable', sessionId } } }
  }
  return { ok: true, cwd }
}

/**
 * Cache key for one (cwd, repository) pair. NUL cannot occur in either half, so
 * the default repository ('') and a nested one never collide with each other or
 * with a longer path.
 */
function rootCacheKey(cwd: string, repo: string): string {
  return repo === '' ? cwd : cwd + '\u0000' + repo
}

/** Identity key for a checkout or repository realpath inside the list. Two
 * selectors reach the same directory only through the same key: Windows
 * compares case-insensitively, POSIX does not. */
function rootKey(path: string): string {
  return workspacePathKey(path)
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

/** Run independent reads with bounded fan-out; completion order is irrelevant
 * to callers that collect through their own ordered maps. */
async function runConcurrent<T>(items: readonly T[], limit: number, read: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++
      if (index >= items.length) return
      await read(items[index]!)
    }
  })
  await Promise.all(workers)
}

/**
 * Resolve the git work-tree root for a session's cwd.
 *
 * 'repo' selects which repository (see GitRepoEntry): absent or '' keeps the
 * original behavior — git walks up from the cwd to the enclosing top, which may
 * be a parent of the cwd. A non-empty selector must name a work-tree *top*
 * inside the cwd: an ordinary subdirectory of a repository is rejected rather
 * than silently resolving to its parent, because the repository list only ever
 * offers tops.
 */
export async function resolveWorkspace(
  deps: SnapshotDeps,
  sessionId: string,
  repo?: string,
  codeWorkspace: string = 'off',
): Promise<WorkspaceResolution> {
  const resolved = await resolveSessionCwd(deps, sessionId)
  if (!resolved.ok) return resolved
  const cwd = resolved.cwd
  const rel = repo ?? ''
  const key = rootCacheKey(cwd, rel)
  const outward = isOutwardSelector(rel)
  // A selector that leaves the cwd is certified by a `.code-workspace` file the
  // user can edit, so a cached positive answer could outlive the entry that
  // justified it (`rootCache` has no TTL). Those selectors skip the positive
  // cache. The short-lived negative cache is also only for inward selectors.
  if (!outward) {
    const cached = deps.rootCache?.get(key)
    if (cached !== undefined) {
      // The cached path was canonical when authorized. If it moved or now
      // points elsewhere, both samples and browser reads must re-enter the
      // normal resolution gates instead of labelling the new target as old.
      if (await deps.fs.realpath(cached).catch(() => null) === cached) return { ok: true, root: cached }
      deps.rootCache?.delete(key)
    }
  }
  // Outward selectors are certified by records and by a file the user edits, and
  // both change without notice: a checkout created a moment ago must not be
  // refused because the same selector happened to be refused before it existed.
  // The list re-reads those records on every request, so a remembered "no" here
  // would be the one place where the row says yes and the door says no.
  const negAt = outward ? undefined : deps.rootNegCache?.get(key)
  if (negAt !== undefined) {
    if (Date.now() < negAt) {
      return { ok: false, failure: { ok: false, error: rel === '' ? { code: 'not-a-git-repo', cwd } : { code: 'invalid-repo', cwd } } }
    }
    deps.rootNegCache?.delete(key)
  }
  // Where git runs: the cwd itself for the default repository, or the selected
  // checkout's real directory. Four doors lead out of the cwd: a plain nested
  // directory (`repoDirFor`); a root the session's `.code-workspace` file
  // certifies (`repoDirExternal`, ADR-0030); a work-tree top the session's DSH
  // workspace environment lists (`repoDirEnvironment`, ADR-0049); and a
  // checkout `git worktree list` reports for a repository another door
  // already admitted (`repoDirCertified`, ADR-0035) — the last one is what
  // lets a session reach a worktree created outside its cwd. Every door
  // answers by realpath equality, so a wire value cannot name an arbitrary
  // directory.
  let start = cwd
  if (rel !== '') {
    const nested = await repoDirFor(deps.fs, cwd, rel)
    if (nested.ok) start = nested.dir
    else {
      let external: CodeWorkspaceScan
      try {
        external = await sessionExternalRoots(deps, cwd, codeWorkspace)
      } catch (error) {
        if (deps.signal?.aborted === true) {
          return { ok: false, failure: { ok: false, error: { code: 'cancelled' } } }
        }
        throw error
      }
      const admitted = await repoDirExternal(deps.fs, cwd, rel, external.roots.map((root) => root.root))
      // The allow-list the workspace file would build is unavailable when the
      // setting names a file that is missing, unreadable (or still being
      // written), when several candidates leave the choice open, or a folder
      // probe could not answer. A folder that file certifies may still exist,
      // so a refusal then is not evidence
      // that the selector is gone - only that this door could not answer.
      const allowListUnknown = external.partial === true || external.state === 'missing' || external.state === 'invalid' || external.state === 'ambiguous'
      if (admitted.ok) start = admitted.dir
      else {
        // The fourth door: a directory the session's DSH workspace
        // environment lists (ADR-0049). The list is read from the registry on
        // this request; the wire value only selects an already certified root.
        const environment = await sessionEnvironment(deps, sessionId)
        if (environment?.cancelled === true) {
          return { ok: false, failure: { ok: false, error: { code: 'cancelled' } } }
        }
        const environmentAdmitted = environment === null
          ? { ok: false as const }
          : await repoDirEnvironment(deps.fs, cwd, rel, environment.roots)
        if (environmentAdmitted.ok) start = environmentAdmitted.dir
        else {
          const reachable = await admittedCheckouts(deps, cwd, codeWorkspace, environment)
          let certified = await repoDirCertified(deps.fs, cwd, rel, reachable.checkouts.map((entry) => entry.root))
          let certifiedAnswered = reachable.answered
          let environmentAnswered = reachable.environmentAnswered
          if (!certified.ok) {
            // Either the row was created after this window's records were read
            // (`git worktree add` from a terminal, or the row itself arriving one
            // request earlier), or git never answered. One fresh read settles it
            // before the selector is called invalid and a negative cache arms.
            const fresh = await admittedCheckouts(deps, cwd, codeWorkspace, environment, { fresh: true })
            certified = await repoDirCertified(deps.fs, cwd, rel, fresh.checkouts.map((entry) => entry.root))
            certifiedAnswered = fresh.answered
            environmentAnswered = fresh.environmentAnswered
          }
          if (!certified.ok) {
            // Only a definitive refusal is remembered, here and by the client: an
            // unanswered door would otherwise refuse the row for a whole window,
            // and retire the tab's remembered pick, on no evidence.
            const kind = await refusalKind(
              deps,
              cwd,
              rel,
              allowListUnknown,
              certifiedAnswered,
              environment?.partial === true || !environmentAnswered,
            )
            if (kind === 'unverified') {
              return { ok: false, failure: { ok: false, error: { code: 'invalid-repo', cwd, unverified: true } } }
            }
            if (!outward) deps.rootNegCache?.set(key, Date.now() + NEG_CACHE_MS)
            return { ok: false, failure: { ok: false, error: { code: 'invalid-repo', cwd } } }
          }
          start = certified.dir
        }
      }
    }
  }
  const top = await runCommand(deps.run, ['git', 'rev-parse', '--show-toplevel'], start, 'toplevel', deps.signal)
  if ('failure' in top) {
    // Spawn-level failure (git missing / not on PATH): keep the cwd on the
    // failure so the browse-root fallback and the "git not installed" probe
    // can still work without git.
    return { ok: false, failure: { ok: false, error: { ...mapRunFailure(top.failure), cwd } } }
  }
  if (top.run.cancelled) return { ok: false, failure: { ok: false, error: { code: 'cancelled' } } }
  if (top.run.timedOut) return { ok: false, failure: { ok: false, error: { code: 'timeout' } } }
  const out = top.run.exitCode === 0 ? top.run.stdout.trim() : ''
  if (out === '') {
    if (!outward) deps.rootNegCache?.set(key, Date.now() + NEG_CACHE_MS)
    return { ok: false, failure: { ok: false, error: rel === '' ? { code: 'not-a-git-repo', cwd } : { code: 'invalid-repo', cwd } } }
  }
  let root = gitReportedPath(start, out)
  try {
    root = await deps.fs.realpath(root)
  } catch {
    // realpath failed (e.g. permissions) — keep the raw path already in root.
  }
  // A selector addresses a repository root, so git must resolve to that very
  // directory: an ancestor here means the selector named a plain subdirectory.
  if (rel !== '' && !samePath(root, start)) {
    if (!outward) deps.rootNegCache?.set(key, Date.now() + NEG_CACHE_MS)
    return { ok: false, failure: { ok: false, error: { code: 'invalid-repo', cwd } } }
  }
  // An outward selector is deliberately never read back from this cache, so
  // writing it would only accumulate dead entries in a map without a TTL.
  if (!outward) deps.rootCache?.set(key, root)
  return { ok: true, root }
}

/**
 * One repository a session's list is built from, in switcher order: the cwd's
 * own (or enclosing) repository, a repository the filesystem scan found inside
 * the cwd, a root the session's `.code-workspace` file certifies, or a
 * work-tree top the session's DSH workspace environment lists (ADR-0049).
 *
 * Every anchor contributes its own worktree family. Git Flow creates branches
 * under their repository's `.agents/worktrees/<branch>`, so a nested or
 * external repository's checkout lives inside *that* repository and no
 * cwd-scoped probe reaches it: the family is what makes the row exist at all
 * (ADR-0035).
 */
interface RepoAnchor {
  readonly kind: 'workspace' | 'nested' | 'external' | 'environment'
  /** cwd-relative selector of the anchor root; '' for the cwd's own repository. */
  readonly path: string
  /** Absolute realpath of the anchor's work-tree top. */
  readonly root: string
  /** Whether a door certifies this repository's whole worktree family. A
   * nested root that is also explicitly listed by the workspace file or the
   * environment keeps its display kind but gains this certification. */
  readonly certifiesFamily: boolean
}

/** One anchor's worktree rows, split from the anchor's own checkout. */
interface AnchorFamily {
  /** The anchor's own checkout record, when git listed it (the `path: ''` row,
    * or the record naming the anchor's directory). */
  readonly self: WorktreeCheckout | null
  /** Every other checkout of the same repository. */
  readonly rows: readonly WorktreeCheckout[]
  /** Whether git answered for this repository's records. */
  readonly answered: boolean
  /** The anchor's primary work tree. A `flow-start` with `worktree` lands
   * under its pool, whatever checkout the request came from. */
  readonly primaryRoot: string | null
}

/** The repository's primary work tree, as a realpath; null when git cannot name
 * one (no repository, bare, or a probe that did not answer).
 *
 * A linked checkout's primary is the directory holding the common git dir. A
 * submodule is the exception: its git dir lives under the superproject
 * (`<super>/.git/modules/<name>`), so the parent holds no `.git` and the work
 * tree is recorded in that git dir instead — asking git from there resolves
 * `core.worktree`, which stays right even for a linked checkout of the
 * submodule repository. */
export async function primaryCheckout(deps: SnapshotDeps, root: string): Promise<string | null> {
  const common = await gitCommonDir(deps, root)
  if (common === null) return null
  const besideCommon = dirname(common)
  if (await deps.fs.lstat(join(besideCommon, '.git')).then(() => true, () => false)) {
    return await deps.fs.realpath(besideCommon).catch(() => null)
  }
  const run = await runCommand(deps.run, ['git', 'rev-parse', '--show-toplevel'], common, 'primary-checkout', deps.signal)
  if ('failure' in run || run.run.cancelled || run.run.timedOut || run.run.exitCode !== 0) return null
  const top = gitReportedPath(common, run.run.stdout.trim())
  return top === '' ? null : await deps.fs.realpath(top).catch(() => null)
}

/** A checkout's primary without paying for git when it is provably its own: a
 * primary work tree has a `.git` **directory**. Only a linked checkout needs the
 * spawn, and those are the anchors whose pool lives elsewhere. */
async function anchorPrimary(deps: SnapshotDeps, root: string): Promise<string | null> {
  const dotGit = await deps.fs.lstat(join(root, '.git')).catch(() => null)
  if (dotGit !== null && dotGit.isDirectory()) return await deps.fs.realpath(root).catch(() => null)
  return await primaryCheckout(deps, root)
}

/**
 * Whether git should be asked for one anchor's checkouts, and where that
 * repository's pool lives.
 *
 * The pool belongs to the repository's **primary** checkout, which is not
 * always the anchor's own directory: a `.code-workspace` file may name a linked
 * worktree, and then the pool (and every checkout this feature created) sits
 * under the primary instead. Gating on the anchor's directory would hide those
 * rows and refuse a `worktree` start that would have worked.
 */
async function anchorProbe(
  deps: SnapshotDeps,
  anchor: RepoAnchor,
): Promise<{ readonly primary: string | null; readonly read: boolean }> {
  if (anchor.kind === 'workspace') return { primary: null, read: true }
  const primary = await anchorPrimary(deps, anchor.root)
  const read = await hasWorktreePool(deps.fs, primary ?? anchor.root)
  return { primary, read }
}

/**
 * Whether a repository could hold a checkout this panel or dsh created: its
 * worktree pool directory exists.
 *
 * Only repositories the session did not start in are gated this way. The cwd's
 * own repository is always probed, because a checkout made anywhere by hand is
 * still a row the user can act on (ADR-0035). For the others the pool is the
 * only place this feature writes, so its absence is answered by one `stat`
 * instead of a git spawn — and the first `flow-start` creates it, so the row
 * appears on the refresh that follows.
 */
async function hasWorktreePool(fs: RepoFs, root: string): Promise<boolean> {
  return await fs.stat(join(root, FLOW_WORKTREE_POOL)).then(() => true, () => false)
}

/**
 * The worktree rows of one anchor, from `git worktree list --porcelain -z`
 * (NUL-separated, so a path holding a newline parses). A git that predates `-z`
 * (< 2.36) refuses the flag; the newline form is the fallback there. Any other
 * failure — git missing, unexpected output — answers nothing: the caller then
 * lists only what the filesystem scan finds, and marks the list incomplete so a
 * missing row is not read as a removed checkout.
 */
async function anchorFamily(deps: SnapshotDeps, cwd: string, anchor: RepoAnchor): Promise<AnchorFamily> {
  const probe = await anchorProbe(deps, anchor)
  if (!probe.read) return { self: null, rows: [], answered: true, primaryRoot: probe.primary }
  const infos = await readWorktreeInfos(deps, anchor.root)
  if (infos === null) return { self: null, rows: [], answered: false, primaryRoot: probe.primary }
  if (infos.length === 0) return { self: null, rows: [], answered: true, primaryRoot: probe.primary }
  const primaryRoot = await deps.fs.realpath(infos[0]!.path).catch(() => probe.primary)
  // Rows outside the cwd are selectable exactly when the door will admit them,
  // so the list asks the same question the door asks (ADR-0035): this
  // repository's own verified checkouts. Rows inside the cwd need no
  // certification — `repoDirFor` reaches them.
  const escapes = infos.some((info) => info.path !== '' && !isWithin(cwd, info.path))
  let admitted: readonly string[] = []
  let answered = true
  // Only anchors a door explicitly covers may certify their own outside-cwd
  // rows: the cwd's repository (ADR-0035), a root the workspace file certifies
  // (ADR-0030), or a root the DSH workspace environment lists (ADR-0049). A
  // plain nested repository was admitted by containment, and containing a
  // directory is not authority over a *different* directory tree its worktrees
  // may point at, so its escapes stay `uncertified`. If that nested root is
  // also explicitly listed, collectAnchors promotes `certifiesFamily` and the
  // list agrees with `admittedCheckouts`. Its checkouts inside the cwd are
  // reached by `repoDirFor` as before.
  const doorCoversFamily = anchor.certifiesFamily
  if (escapes && doorCoversFamily) {
    const commonDir = await gitCommonDir(deps, anchor.root)
    if (commonDir === null) {
      // "Git did not answer" is not "nothing is certified": the rows stay, all
      // outside ones say they cannot be chosen, and the list reports the probe
      // as incomplete so a missing row is not read as a removed checkout.
      answered = false
    } else {
      admitted = (await buildCheckouts(deps, commonDir, infos)).map((entry) => entry.root)
    }
  }
  const rows = await worktreeCheckouts(deps.fs, cwd, anchor.root, infos, admitted)
  const isSelf = (row: WorktreeCheckout): boolean => row.path === '' || samePath(row.root, anchor.root)
  return {
    self: rows.find(isSelf) ?? null,
    rows: rows.filter((row) => !isSelf(row)),
    answered,
    primaryRoot,
  }
}

/**
 * The repository's own checkout records, or null when git did not answer.
 *
 * `null` is not "no worktrees": a cancelled request (the panel closed, the
 * session switched) looks exactly like an empty repository if both collapse to
 * `[]`, and caching that answer would refuse every cwd-external row for a whole
 * window. Callers treat `null` as "unknown, ask again later".
 */
export async function readWorktreeInfos(deps: SnapshotDeps, root: string): Promise<readonly WorktreeInfo[] | null> {
  const answer = await readWorktreeAnswer(deps, root)
  return answer.kind === 'ok' ? answer.infos : null
}

/** What `git worktree list` said: the records, git's own "not a repository"
 * (an answer: this directory owns no checkouts), or nothing usable at all
 * (missing git, a cancelled or timed-out run, unexpected output).
 *
 * The three have to stay apart: "no checkouts" must not be read as "git could
 * not answer" (that would keep the answer uncacheable and the session's own half
 * forever unknown), and a broken run must not be read as emptiness (#172). The
 * distinction costs nothing — it is git's own stderr, not a second spawn. */
type WorktreeAnswer =
  | { readonly kind: 'ok'; readonly infos: readonly WorktreeInfo[] }
  | { readonly kind: 'not-a-repo' }
  | { readonly kind: 'unknown' }

async function readWorktreeAnswer(deps: SnapshotDeps, root: string): Promise<WorktreeAnswer> {
  let run = await runCommand(deps.run, ['git', 'worktree', 'list', '--porcelain', '-z'], root, 'worktrees', deps.signal)
  if ('failure' in run) return { kind: 'unknown' }
  if (run.run.cancelled || run.run.timedOut) return { kind: 'unknown' }
  if (run.run.exitCode !== 0) {
    // A git that predates `-z` (< 2.36) refuses the flag; anything else that
    // mentions "not a git repository" is git answering that `root` owns no work
    // tree. A permission or dubious-ownership refusal mentions neither and
    // stays unknown.
    if (/not a git repository/i.test(run.run.stderr)) return { kind: 'not-a-repo' }
    run = await runCommand(deps.run, ['git', 'worktree', 'list', '--porcelain'], root, 'worktrees', deps.signal)
    if ('failure' in run) return { kind: 'unknown' }
    if (run.run.cancelled || run.run.timedOut || run.run.exitCode !== 0) {
      return /not a git repository/i.test(run.run.stderr) ? { kind: 'not-a-repo' } : { kind: 'unknown' }
    }
  }
  const infos = parseWorktreePorcelain(run.run.stdout).map((info) => ({
    ...info,
    path: gitReportedPath(root, info.path),
  }))
  return { kind: 'ok', infos }
}

/** The common git dir of the repository the cwd belongs to, as a realpath;
 * null when git cannot name one. Every worktree of a repository shares it, and
 * a linked worktree's `.git` file points into its `worktrees/` records. */
export async function gitCommonDir(deps: SnapshotDeps, cwd: string): Promise<string | null> {
  const run = await runCommand(deps.run, ['git', 'rev-parse', '--git-common-dir'], cwd, 'common-dir', deps.signal)
  if ('failure' in run) return null
  if (run.run.cancelled || run.run.timedOut || run.run.exitCode !== 0) return null
  const out = run.run.stdout.trim()
  if (out === '') return null
  // git prints it relative to the cwd it ran in (`.git`, `../other/.git`).
  const absolute = resolve(cwd, out)
  return await deps.fs.realpath(absolute).catch(() => null)
}

/** Whether two allow-lists name the same roots in the same order. A cached
 * certification set is only reusable while the workspace file still certifies
 * exactly what it did when it was built. */
function sameAnchors(cached: readonly string[] | undefined, current: readonly string[]): boolean {
  return cached !== undefined
    && cached.length === current.length
    && cached.every((root, index) => samePath(root, current[index]!))
}

/** Whether a worktree record is complete enough for git to resolve a work tree
 * from it: `HEAD` always, plus `commondir` for a linked checkout (the primary's
 * git dir is the repository itself). A forged or truncated record can point a
 * checkout's `.git` back at the right directory and still be unusable. */
async function isCompleteRecord(fs: RepoFs, gitdir: string, primary: boolean): Promise<boolean> {
  const head = await fs.stat(join(gitdir, 'HEAD')).then(() => true, () => false)
  if (!head) return false
  return primary || await fs.stat(join(gitdir, 'commondir')).then(() => true, () => false)
}

/** Whether a cached checkout still is what it was: same path, same git dir, and
 * still one of its repository's records. Cheap (one `stat` plus one `readFile`
 * per checkout) and it is what keeps a reused path out. */
async function stillOwned(deps: SnapshotDeps, entry: WorktreeCertCacheEntry): Promise<boolean> {
  for (const checkout of entry.checkouts) {
    if (!(await isOwnCheckout(deps.fs, checkout.commonDir, checkout.root, checkout.primary))) return false
    const dir = await checkoutGitDir(deps.fs, checkout.root)
    if (dir === null || !samePath(dir, checkout.gitdir)) return false
  }
  return true
}

/** Build the certified set from records, verifying each one's own `.git` entry
 * (`isOwnCheckout`) instead of trusting the record. A copied repository, whose
 * records still name the old machine's checkouts, and a hand-written record
 * both drop out here. Capped so one selector cannot compare hundreds of paths. */
async function buildCheckouts(
  deps: SnapshotDeps,
  commonDir: string,
  infos: readonly WorktreeInfo[],
): Promise<readonly WorktreeCertCheckout[]> {
  const checkouts: WorktreeCertCheckout[] = []
  for (let i = 0; i < infos.length; i++) {
    const info = infos[i]!
    if (info.bare) continue
    if (checkouts.length >= WORKTREE_CERT_MAX) break
    const primary = i === 0
    if (!(await isOwnCheckout(deps.fs, commonDir, info.path, primary))) continue
    const real = await deps.fs.realpath(info.path).catch(() => null)
    if (real === null || checkouts.some((entry) => samePath(entry.root, real))) continue
    const gitdir = await checkoutGitDir(deps.fs, real)
    if (gitdir === null) continue
    // A record that a hand-written `.git` file points back at can still be
    // incomplete: git refuses to resolve a work tree from a record without
    // `HEAD` (and `commondir` for a linked one), so the door does too. Listing
    // it as selectable would be the one row the panel promises to remove.
    if (!(await isCompleteRecord(deps.fs, gitdir, primary))) continue
    checkouts.push({ root: real, gitdir, primary, commonDir })
  }
  return checkouts
}

/**
 * Every checkout the session may reach with a selector, and whether git
 * answered for all of them.
 *
 * The set is the union of the repositories another door already admitted: the
 * cwd's own repository (ADR-0035), each root the session's `.code-workspace`
 * file certifies (ADR-0030), and each work-tree top the session's DSH
 * workspace environment lists (ADR-0049). The other halves are what make a
 * flow worktree of an external repository addressable — its pool sits under
 * that repository, outside the cwd, so neither the cwd-containment door nor the
 * exact-member allow-list reaches inside it. The anchor is certified before its
 * family is built and every checkout still proves its own membership
 * (`isOwnCheckout` against the checkout's own common dir), so this admits no
 * path the user did not already name through a setting, a workspace file, or
 * the workspace environment (ADR-0035).
 *
 * A record is not evidence on its own — git replays the path written in
 * `.git/worktrees/<id>/gitdir`, a plain writable file — so membership is
 * decided by `isOwnCheckout`, and the cache re-verifies it on every hit. A
 * failed read is never cached, and `fresh` skips this union's cache and the
 * per-source family caches (keyed separately so a hub session does not pay for
 * them). The door asks fresh after a refusal, so a `git worktree add` from
 * moments ago is not punished for a whole window.
 */
async function admittedCheckouts(
  deps: SnapshotDeps,
  cwd: string,
  codeWorkspace: string,
  environment: EnvironmentScan | null,
  options: { readonly fresh?: boolean } = {},
): Promise<{ readonly checkouts: readonly WorktreeCertCheckout[]; readonly answered: boolean; readonly environmentAnswered: boolean }> {
  const realCwd = await deps.fs.realpath(cwd).catch(() => cwd)
  // Which roots the workspace file certifies right now. Reading it is cheap — the
  // scan cache is keyed by its file stamp — and a cached set built from a
  // different allow-list must not answer: removing a folder has to withdraw its
  // whole family at once (ADR-0035).
  const scan = codeWorkspace === 'off' ? null : await sessionExternalRoots(deps, cwd, codeWorkspace)
  const externalAnchors = scan === null ? [] : scan.roots.map((root) => root.root)
  const environmentAnchors = environment?.roots ?? []
  const anchors = [...externalAnchors]
  for (const root of environmentAnchors) {
    if (!anchors.some((existing) => samePath(existing, root))) anchors.push(root)
  }
  const environmentState = environment === null
    ? 'none'
    : environment.environmentId + '\u0000' + environment.updatedAt
      + '\u0000' + (environment.partial ? 'partial' : 'complete')
      + '\u0000' + environmentAnchors.join('\u0000')
  const key = realCwd + '\u0000' + codeWorkspace + '\u0000' + environmentState
  if (options.fresh !== true) {
    const cached = deps.worktreeCache?.get(key)
    if (cached !== undefined && Date.now() - cached.at < WORKTREE_CERT_CACHE_MS && sameAnchors(cached.anchors, anchors)) {
      if (await stillOwned(deps, cached)) return { checkouts: cached.checkouts, answered: true, environmentAnswered: environment === null || environment.partial !== true }
      // Same paths, different repositories: the window is over, not the answer.
      deps.worktreeCache?.delete(key)
    }
  }
  // A `git worktree list` failure is not evidence of absence (a cancelled read,
  // a missing git, a dubious-ownership refusal all look the same), but git's own
  // "not a git repository" is: a hub session's cwd belongs to no repository, so
  // its own half is an empty set rather than unknown. Settling it matters for
  // more than accuracy — an unknown half keeps the union uncached, and every
  // outward request (the files browser resolves one per RPC) then spawns git
  // until the window ends (#172 draws the same line for the root probe).
  const answer = await readWorktreeAnswer(deps, cwd)
  const own = answer.kind === 'ok'
    ? await ownCheckouts(deps, cwd, answer.infos)
    : answer.kind === 'not-a-repo' ? [] : null
  const external = scan === null
    ? { checkouts: [], answered: true }
    : await sourceCheckouts(
      deps,
      realCwd + '\u0000ext\u0000' + codeWorkspace,
      externalAnchors,
      options.fresh === true,
    )
  const environmentOnlyAnchors = environmentAnchors.filter((root) => !externalAnchors.some((externalRoot) => samePath(externalRoot, root)))
  const environmentFamily = environment === null
    ? { checkouts: [], answered: true }
    : await sourceCheckouts(
      deps,
      realCwd + '\u0000env\u0000' + environment.environmentId + '\u0000' + environment.updatedAt
        + '\u0000' + environmentOnlyAnchors.join('\u0000'),
      environmentOnlyAnchors,
      options.fresh === true,
      environment.partial !== true,
    )
  const answered = own !== null && external.answered && environmentFamily.answered
  const checkouts: WorktreeCertCheckout[] = []
  for (const checkout of [...(own ?? []), ...external.checkouts, ...environmentFamily.checkouts]) {
    if (!checkouts.some((entry) => samePath(entry.root, checkout.root))) checkouts.push(checkout)
  }
  const cache = deps.worktreeCache
  if (answered && cache !== undefined) {
    if (cache.size >= WORKTREE_CERT_CACHE_MAX && !cache.has(key)) cache.clear()
    cache.set(key, { at: Date.now(), checkouts, anchors })
  }
  return {
    checkouts,
    answered,
    environmentAnswered: environment === null ? true : environmentFamily.answered,
  }
}

/** The cwd's own repository's verified checkouts; null when git did not answer. */
async function ownCheckouts(
  deps: SnapshotDeps,
  cwd: string,
  infos: readonly WorktreeInfo[],
): Promise<readonly WorktreeCertCheckout[] | null> {
  const commonDir = await gitCommonDir(deps, cwd)
  return commonDir === null ? null : await buildCheckouts(deps, commonDir, infos)
}

/**
 * Whether this session can address a checkout *under* `path`: the path is inside
 * the cwd (the containment door reaches everything below it), or its realpath is
 * a checkout of a repository the session already reaches — its own, one the
 * workspace file certifies, or one the DSH workspace environment lists. A Git
 * Flow worktree is created under a repository's primary checkout, so this is
 * what tells a `worktree` start whether the row it is about to add can lead
 * back anywhere.
 */
export async function canAddressCheckout(
  deps: SnapshotDeps,
  sessionId: string,
  cwd: string,
  codeWorkspace: string,
  path: string,
): Promise<boolean> {
  const base = await deps.fs.realpath(cwd).catch(() => cwd)
  const real = await deps.fs.realpath(path).catch(() => path)
  if (isWithin(base, real)) return true
  // The certified anchor and its primary are reachable before the first pool
  // exists. A workspace file may name a linked checkout, so exact membership
  // alone misses the primary. Prove its own `.git` points at that anchor's
  // common dir, as the certified family does, without requiring a pool first.
  if (codeWorkspace !== 'off') {
    const external = await sessionExternalRoots(deps, cwd, codeWorkspace)
    if (external.roots.some((root) => samePath(root.root, real))) return true
    for (const root of external.roots) {
      const common = await gitCommonDir(deps, root.root)
      if (common !== null && await isOwnCheckout(deps.fs, common, real, true)) return true
    }
  }
  const environment = await sessionEnvironment(deps, sessionId)
  if (environment?.cancelled === true) return false
  if (environment !== null) {
    if (environment.roots.some((root) => samePath(root, real))) return true
    for (const root of environment.roots) {
      const common = await gitCommonDir(deps, root)
      if (common !== null && await isOwnCheckout(deps.fs, common, real, true)) return true
    }
  }
  const reachable = await admittedCheckouts(deps, cwd, codeWorkspace, environment)
  return reachable.checkouts.some((entry) => samePath(entry.root, real))
}

/**
 * The verified checkouts of a set of explicitly certified roots. Best-effort:
 * a repository that does not answer makes the answer incomplete (`answered:
 * false`) rather than dropping the others, and a repository without a worktree
 * pool is settled by one `stat`. The loop is bounded and shares its cache with
 * the environment and `.code-workspace` sources; overlapping roots are removed
 * by the caller before this runs, so one family is read once per request.
 */
async function sourceCheckouts(
  deps: SnapshotDeps,
  cacheKey: string,
  anchors: readonly string[],
  fresh = false,
  initialAnswered = true,
): Promise<{ readonly checkouts: readonly WorktreeCertCheckout[]; readonly answered: boolean }> {
  const cached = fresh ? undefined : deps.worktreeCache?.get(cacheKey)
  if (cached !== undefined
    && sameAnchors(cached.anchors, anchors)
    && Date.now() - cached.at < WORKTREE_CERT_CACHE_MS
    && (await stillOwned(deps, cached))) {
    return { checkouts: cached.checkouts, answered: initialAnswered }
  }
  if (cached !== undefined) deps.worktreeCache?.delete(cacheKey)
  const checkouts: WorktreeCertCheckout[] = []
  let answered = initialAnswered
  const readOne = async (root: string): Promise<readonly WorktreeCertCheckout[] | null> => {
    const probe = await anchorProbe(deps, { kind: 'external', path: '', root, certifiesFamily: true })
    if (!probe.read) return []
    const infos = await readWorktreeInfos(deps, root)
    const commonDir = infos === null ? null : await gitCommonDir(deps, root)
    if (infos === null || commonDir === null) return null
    return await buildCheckouts(deps, commonDir, infos)
  }
  for (let i = 0; i < anchors.length; i += ENVIRONMENT_PROBE_CONCURRENCY) {
    if (isSignalAborted(deps.signal)) {
      answered = false
      break
    }
    const batch = anchors.slice(i, i + ENVIRONMENT_PROBE_CONCURRENCY)
    const results = await Promise.all(batch.map(readOne))
    for (const result of results) {
      if (result === null) answered = false
      else checkouts.push(...result)
    }
    if (isSignalAborted(deps.signal)) {
      answered = false
      break
    }
  }
  const cache = deps.worktreeCache
  if (answered && cache !== undefined) {
    if (cache.size >= WORKTREE_CERT_CACHE_MAX && !cache.has(cacheKey)) cache.clear()
    cache.set(cacheKey, { at: Date.now(), checkouts, anchors })
  }
  return { checkouts, answered }
}

/** Selectable worktree rows first (the ones the user can act on), then the
 * disabled ones, each group by path so the switcher order is stable. */
function bySelectabilityThenPath(a: WorktreeCheckout, b: WorktreeCheckout): number {
  const ad = a.disabled !== undefined ? 1 : 0
  const bd = b.disabled !== undefined ? 1 : 0
  if (ad !== bd) return ad - bd
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
}

/**
 * Repositories a session's cwd offers: the repository the cwd belongs to (when
 * it does), the nested repositories a filesystem scan finds, and the roots the
 * session's `.code-workspace` file certifies, plus the work-tree tops the
 * session's DSH workspace environment lists (ADR-0049). Every one of them is an anchor
 * whose worktree family is listed under it (ADR-0035) — the checkouts `git
 * worktree list` reports and this repository owns, which is how a flow
 * worktree of a nested or external repository becomes a row the user can pick.
 *
 * The scan is filesystem-only — a '.git' entry is the marker — so it still
 * works when git cannot run at all. With `detectCheckouts` off neither the scan
 * nor any worktree probe runs: the list is the cwd's own repository (and the
 * explicit workspace-file roots) alone. `resultLimit` is the switcher's ceiling
 * for repositories (config `repoLimit`, clamped by normalizeConfig; tests
 * shrink it to exercise the truncation paths); worktree rows belong to the
 * repository they are listed under and are bounded by `REPO_WORKTREE_ROWS_MAX`.
 */
export async function listSessionRepos(
  deps: SnapshotDeps,
  sessionId: string,
  detectCheckouts: boolean,
  resultLimit: number = REPO_LIMITS.default,
  codeWorkspace: string = 'off',
): Promise<{ readonly ok: true; readonly value: GitRepoList } | { readonly ok: false; readonly error: { readonly code: GitErrorCode; readonly message?: string } }> {
  const resolved = await resolveSessionCwd(deps, sessionId)
  if (!resolved.ok) return { ok: false, error: mapWorkspaceFailure(resolved.failure) }
  const cwd = await deps.fs.realpath(resolved.cwd).catch(() => resolved.cwd)
  const state = await workspaceState(deps, cwd, codeWorkspace)
  // A cancelled request must not surface as an unexplained empty list (#172),
  // so the workspace file's own cancellation is the endpoint's error.
  if (state === null) return { ok: false, error: { code: 'cancelled' } }
  const environment = await sessionEnvironment(deps, sessionId)
  if (environment?.cancelled === true) return { ok: false, error: { code: 'cancelled' } }
  const plan = await collectAnchors(deps, sessionId, cwd, detectCheckouts, resultLimit, codeWorkspace, state.external, environment)
  // Every family is read once with bounded fan-out: they are independent git
  // runs and a workspace of many projects should not pay for them in series,
  // but an unbounded Promise.all would spawn one git per anchor at once. The
  // row order still comes from `plan.anchors`, never from completion order.
  await runConcurrent(plan.anchors, ENVIRONMENT_PROBE_CONCURRENCY, async (anchor) => {
    await plan.familyFor(anchor)
  })
  const { repos, answered, truncated } = await emitRepoRows(plan, (root) => workspaceLabel(state.external, root))
  return {
    ok: true,
    value: {
      cwd,
      repos,
      worktrees: answered ? 'ok' : 'failed',
      ...(truncated ? { worktreesTruncated: true } : {}),
      ...(state.recognition !== undefined ? { codeWorkspace: state.recognition } : {}),
      ...(environment !== null
        ? { workspaceEnvironment: { roots: environment.roots.length, ...(environment.partial ? { partial: true } : {}) } }
        : {}),
    },
  }
}

/** The label a workspace file's `folders[]` gives `root`, when it names it. */
function workspaceLabel(external: CodeWorkspaceScan | null, root: string): string | undefined {
  return external?.roots.find((entry) => entry.label !== undefined && samePath(entry.root, root))?.label
}

/**
 * The session's `.code-workspace` file: the roots it certifies and the state to
 * report. Null when the request was cancelled while its folders were being
 * probed — the caller reports `cancelled` rather than an unexplained empty list
 * (#172).
 *
 * The roots sit outside the cwd, so neither the scan nor `git worktree list`
 * from the cwd can find them. They are explicit rather than detected, which is
 * why `detectCheckouts` does not gate them; the setting is itself opt-in and
 * every entry still has to survive git's own toplevel check. With the setting
 * `off` the cwd is still probed for candidate files: the switcher offers to
 * turn the feature on from the row the user is already looking at (ADR-0035),
 * which is what made it undiscoverable — the state never enables anything by
 * itself.
 */
async function workspaceState(
  deps: SnapshotDeps,
  cwd: string,
  codeWorkspace: string,
): Promise<{
  readonly external: CodeWorkspaceScan | null
  readonly recognition: GitRepoList['codeWorkspace']
} | null> {
  let external: CodeWorkspaceScan | null
  try {
    external = codeWorkspace === 'off' ? null : await sessionExternalRoots(deps, cwd, codeWorkspace)
  } catch (error) {
    if (deps.signal?.aborted === true) return null
    throw error
  }
  if (external !== null && external.state !== undefined) {
    return {
      external,
      recognition: {
        state: external.state,
        ...(external.file !== null ? { file: external.file } : {}),
        // Which check refused the file, for `invalid` — the state alone cannot
        // say whether the setting or the file is at fault.
        ...(external.reason !== undefined ? { reason: external.reason } : {}),
        // How many roots the file actually produced. The client cannot infer
        // this from the rows: a root this list already carried (a worktree of
        // the session's own repository) is merged into that row rather than
        // added as `kind: 'external'`, so "no external row" does not mean "the
        // file yielded nothing" (ADR-0035).
        ...(external.state === 'applied' ? { roots: external.roots.length } : {}),
        // A folder probe that could not answer leaves the roots it did certify
        // usable, but absence is not evidence: the client keeps what it
        // remembered (#172, ADR-0038).
        ...(external.partial === true ? { partial: true } : {}),
      },
    }
  }
  if (external === null) {
    const candidates = await listWorkspaceFiles(deps.fs, cwd)
    if (candidates.length > 0) {
      return {
        external,
        recognition: {
          state: 'available',
          count: candidates.length,
          ...(candidates.length === 1 ? { file: candidates[0]! } : {}),
        },
      }
    }
  }
  return { external, recognition: undefined }
}

/** One list's anchors and the family reads behind them. */
interface AnchorPlan {
  /** In switcher order: the cwd's own repository, the scanned ones, then the
   * roots the workspace file certifies. */
  readonly anchors: readonly RepoAnchor[]
  /** One read per repository, shared by the collection (which needs the
   * checkouts to keep them out of the scan) and the row emission. */
  readonly familyFor: (anchor: RepoAnchor) => Promise<AnchorFamily>
  /** Whether the list starts out complete. A cwd git could not place (missing,
   * timed out, cancelled) may still hold checkouts no probe reached; "not a
   * repository" is an answer, a broken run is not. */
  readonly answered: boolean
}

/**
 * Collect the repositories one list is built from: the cwd's own (or
 * enclosing) repository, the nested ones the filesystem scan finds, the roots
 * the workspace file certifies, and the work-tree tops the DSH workspace
 * environment lists — each once, in switcher order.
 */
async function collectAnchors(
  deps: SnapshotDeps,
  sessionId: string,
  cwd: string,
  detectCheckouts: boolean,
  resultLimit: number,
  codeWorkspace: string,
  external: CodeWorkspaceScan | null,
  environment: EnvironmentScan | null,
): Promise<AnchorPlan> {
  const families = new Map<string, AnchorFamily>()
  const familyFor = async (anchor: RepoAnchor): Promise<AnchorFamily> => {
    const key = rootKey(anchor.root)
    const cached = families.get(key)
    if (cached !== undefined) return cached
    const family = isSignalAborted(deps.signal)
      ? { self: null, rows: [], answered: false, primaryRoot: null } as const
      : detectCheckouts
        ? await anchorFamily(deps, cwd, anchor)
        : { self: null, rows: [], answered: true, primaryRoot: null } as const
    families.set(key, family)
    return family
  }

  const anchors: RepoAnchor[] = []
  // Every realpath the list already speaks for: an anchor root or one of its
  // worktree rows. The scan and the workspace file both consult it, so one
  // directory never gets two rows (or a second, pointless family probe).
  const known = new Set<string>()
  const workspace = await resolveWorkspace(deps, sessionId, undefined, codeWorkspace)
  if (workspace.ok) {
    anchors.push({ kind: 'workspace', path: '', root: workspace.root, certifiesFamily: true })
    known.add(rootKey(workspace.root))
  }
  if (detectCheckouts) {
    // A directory git already claimed as a checkout is that checkout's row, not
    // a foreign repository — the scanner reads its `.git` file like any other —
    // so the scan runs with room for the claimed hits and skips them: a shallow
    // worktree must not use up a slot a deeper repository needs.
    for (const anchor of anchors) {
      for (const row of (await familyFor(anchor)).rows) known.add(rootKey(row.root))
    }
    // `repoLimit` bounds repository rows, and the anchors collected so far are
    // what it has already been spent on; a worktree is that repository's
    // checkout, not a repository, so its rows are bounded by
    // `REPO_WORKTREE_ROWS_MAX` instead. Counting them here would let a busy
    // `.agents/worktrees` starve the scan: eight checkouts on a ceiling of ten
    // would leave no room for a nested repository at all.
    const available = Math.max(0, resultLimit - anchors.length)
    const scanned = available > 0 ? await scanRepos(deps.fs, cwd, { resultLimit: available + known.size }) : []
    let nested = 0
    for (const found of scanned) {
      if (nested >= available) break
      const key = rootKey(found.root)
      if (known.has(key)) continue
      known.add(key)
      anchors.push({ kind: 'nested', path: found.path, root: found.root, certifiesFamily: false })
      nested += 1
    }
  }
  for (const root of external?.roots ?? []) {
    // The file may name a checkout the list already carries (a worktree of the
    // session's own repository): its `folders[].name` is the label the user
    // chose, and the row already exists, so a second anchor would only repeat
    // the same family. `workspaceLabel` attaches that name when rows are
    // emitted.
    const key = rootKey(root.root)
    if (known.has(key)) {
      const at = anchors.findIndex((anchor) => rootKey(anchor.root) === key)
      if (at >= 0 && !anchors[at]!.certifiesFamily) {
        anchors[at] = { ...anchors[at]!, certifiesFamily: true }
      }
      continue
    }
    known.add(key)
    anchors.push({ kind: 'external', path: root.path, root: root.root, certifiesFamily: true })
  }
  for (const root of environment?.roots ?? []) {
    const key = rootKey(root)
    // The selector is the cwd-relative spelling the wire has always used. A
    // directory on another Windows drive has no such spelling; no door could
    // admit it, so it is left out rather than listed as a row that always
    // fails (the `.code-workspace` scan drops the same case).
    const rel = relative(cwd, root).split(sep).join('/')
    if (rel === '' || isAbsolute(rel)) continue
    if (known.has(key)) {
      const at = anchors.findIndex((anchor) => rootKey(anchor.root) === key)
      if (at >= 0 && !anchors[at]!.certifiesFamily) {
        anchors[at] = { ...anchors[at]!, certifiesFamily: true }
      }
      continue
    }
    known.add(key)
    anchors.push({ kind: 'environment', path: rel, root, certifiesFamily: true })
  }
  return {
    anchors,
    familyFor,
    answered: !detectCheckouts || workspace.ok || workspace.failure.error.code === 'not-a-git-repo',
  }
}

/**
 * The rows for a plan: each anchor's own row, then its worktree family sorted so
 * the selectable ones come first. Rows the total ceiling cannot carry are
 * unknown rather than absent, so a truncated answer reports the list incomplete
 * (ADR-0038).
 */
async function emitRepoRows(
  plan: AnchorPlan,
  labelFor: (root: string) => string | undefined,
): Promise<{ readonly repos: readonly GitRepoEntry[]; readonly answered: boolean; readonly truncated: boolean }> {
  const repos: GitRepoEntry[] = []
  const emitted = new Map<string, number>()
  let familyBudget = REPO_WORKTREE_ROWS_MAX
  let answered = plan.answered
  let truncated = false
  // Anchors are emitted in switcher order (workspace → nested → external). The
  // same repository can be reached through two of them — a nested anchor whose
  // checkout is also certified by the workspace file — and then its outside
  // checkouts appear first under the nested anchor, where they cannot be
  // certified and are listed `uncertified`. The later anchor proves them
  // selectable, and a grey row the door admits is the one disagreement the list
  // must not keep: upgrade that row in place (position included) instead of
  // dropping the selectable duplicate. A selectable row is never downgraded.
  const pushRow = (entry: GitRepoEntry): boolean => {
    const key = rootKey(entry.root)
    const at = emitted.get(key)
    if (at !== undefined) {
      const existing = repos[at]!
      if (existing.disabled !== undefined && entry.disabled === undefined) repos[at] = entry
      return false
    }
    emitted.set(key, repos.length)
    repos.push(entry)
    return true
  }
  for (const anchor of plan.anchors) {
    const family = await plan.familyFor(anchor)
    if (!family.answered) answered = false
    const label = labelFor(anchor.root)
    const primary = family.primaryRoot !== null ? { primaryRoot: family.primaryRoot } : {}
    if (anchor.kind === 'workspace') {
      const own = family.self
      pushRow({
        path: '',
        root: anchor.root,
        name: basename(anchor.root),
        kind: 'workspace',
        ...(own !== null
          ? { role: own.role, branch: own.branch, ...(own.locked ? { locked: true } : {}) }
          : {}),
        ...primary,
        ...(label !== undefined ? { label } : {}),
      })
    } else {
      pushRow({
        path: anchor.path,
        root: anchor.root,
        name: basename(anchor.root),
        kind: anchor.kind,
        role: 'repo',
        ...(family.self !== null ? { branch: family.self.branch } : {}),
        ...primary,
        ...(label !== undefined ? { label } : {}),
      })
    }
    for (const row of [...family.rows].sort(bySelectabilityThenPath)) {
      if (familyBudget <= 0) {
        // Rows this list cannot carry are unknown, not absent: the client must
        // not prune a remembered pick on a truncated answer (ADR-0038). It is
        // not a failed probe though — git answered, the list just stopped — so
        // the truncation travels separately and leaves follow and the
        // first-mount auto-pick alone.
        truncated = true
        break
      }
      // The workspace file may name this very checkout (a worktree of the
      // session's own repository): its `folders[].name` is the label the user
      // chose in the editor, so it follows the row here too.
      const rowLabel = labelFor(row.root)
      const added = pushRow({
        path: row.path,
        root: row.root,
        name: row.name,
        kind: 'nested',
        role: row.role,
        branch: row.branch,
        anchorPath: anchor.path,
        ...(rowLabel !== undefined ? { label: rowLabel } : {}),
        ...primary,
        ...(row.disabled !== undefined ? { disabled: row.disabled } : {}),
        ...(row.locked ? { locked: true } : {}),
      })
      if (added) familyBudget -= 1
    }
  }
  return { repos, answered, truncated }
}

/** Run one git command; a spawn-level failure returns { failure }.
 * `stdin` may carry data and/or extra child env entries (merged onto the runner's
 * base env) — the temp-index commit needs both. */
export async function runCommand(
  runner: GitRunner,
  argv: readonly string[],
  cwd: string,
  _label: string,
  signal?: AbortSignal,
  stdin?: string | { readonly data?: string; readonly env?: Readonly<Record<string, string | undefined>> },
  extra?: { readonly collectMaxBytes?: number; readonly spill?: false },
): Promise<{ run: Awaited<ReturnType<GitRunner['run']>> } | { failure: unknown }> {
  const data = typeof stdin === 'string' ? stdin : stdin?.data
  const env = typeof stdin === 'string' ? undefined : stdin?.env
  try {
    const run = await runner.run(argv, {
      cwd,
      ...(signal ? { signal } : {}),
      ...(data !== undefined ? { stdinData: data } : {}),
      ...(env !== undefined ? { env } : {}),
      ...(extra?.collectMaxBytes !== undefined ? { collectMaxBytes: extra.collectMaxBytes } : {}),
      ...(extra?.spill === false ? { spill: false } : {}),
    })
    return { run }
  } catch (error) {
    return { failure: error }
  }
}

function mapRunFailure(failure: unknown): { code: 'git-unavailable'; detail: string } {
  const message = failure instanceof Error ? failure.message : String(failure)
  return { code: 'git-unavailable', detail: message }
}

/**
 * Filesystem-only probe for git-repo membership, used when git itself cannot
 * run (not installed / not on PATH). Walks up from `cwd` looking for a `.git`
 * entry (a directory in a normal clone, a file in a worktree/submodule). No git
 * process is spawned, so it works even with git absent; a bounded ancestor walk
 * guards against pathological depths.
 */
async function detectGitRepo(deps: SnapshotDeps, cwd: string): Promise<boolean> {
  let dir: string
  try {
    dir = await deps.fs.realpath(cwd)
  } catch {
    dir = cwd
  }
  for (let i = 0; i < 100; i++) {
    try {
      await deps.fs.stat(join(dir, '.git'))
      return true
    } catch {
      // no `.git` here — ascend
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return false
}

/**
 * Collapse a workspace-resolution failure into the `{ code, message }` shape
 * the run/query endpoints return. `GitFailure` already carries only endpoint
 * codes, so no membership test is needed (the previous per-endpoint ternary
 * that re-listed every code was always true — dead). `detail` becomes message.
 * `invalid-repo.unverified` is not carried: only the snapshot's failure is a
 * verdict on a remembered pick, a run/query refusal never retires one.
 */
export function mapWorkspaceFailure(
  failure: GitSnapshotResult & { ok: false },
): { code: GitErrorCode; message?: string } {
  const error = failure.error
  const message = 'detail' in error ? error.detail : undefined
  return { code: error.code, ...(message !== undefined ? { message } : {}) }
}

/**
 * True when `refs/remotes/<remote>/<branch>` resolves and points at the same
 * commit as HEAD. Local refs only: no fetch, no network. A missing ref or a
 * failed probe is simply "not a candidate".
 *
 * `--max-count=1` caps the symmetric-difference walk at one commit: the two
 * sides are equal only when both sets are empty, so `0 0` still means "same
 * tip", while a large diverged history no longer has to be walked to count it.
 */
async function probeRemoteBranchAtHead(
  deps: SnapshotDeps,
  root: string,
  remote: string,
  branch: string,
): Promise<boolean> {
  const probe = await runCommand(
    deps.run,
    ['git', 'rev-list', '--count', '--left-right', '--max-count=1', '--end-of-options', `refs/remotes/${remote}/${branch}...HEAD`],
    root,
    'remote-branch-at-head',
    deps.signal,
  )
  if (!('run' in probe) || probe.run.exitCode !== 0) return false
  const parts = probe.run.stdout.trim().split(/\s+/)
  return parts.length === 2 && parts[0] === '0' && parts[1] === '0'
}

/** Which checkout `root` is, from git's git-dir vs. common-dir answer. A
 * linked worktree keeps its git dir under the common dir; a primary checkout
 * and a submodule both point at the same place. A failed probe (timeout,
 * cancel, non-zero exit, empty output) reuses the last answer for that root;
 * with none cached the field stays absent, which readers take as `main` — the
 * naming a host without the field has always produced. */
function checkoutRoleOf(
  deps: SnapshotDeps,
  root: string,
  res: { run: GitRunResult } | { failure: unknown },
): 'main' | 'linked' | undefined {
  const answered = ((): 'main' | 'linked' | undefined => {
    if (!('run' in res) || res.run.exitCode !== 0 || res.run.cancelled || res.run.timedOut) return undefined
    const [gitDir = '', commonDir = ''] = res.run.stdout.split('\n').map((line) => line.trim())
    if (gitDir === '' || commonDir === '') return undefined
    return samePath(resolve(root, gitDir), resolve(root, commonDir)) ? 'main' : 'linked'
  })()
  if (answered === undefined) return deps.checkoutRoles?.get(root)
  deps.checkoutRoles?.set(root, answered)
  return answered
}

/** A command that could not produce an answer, mapped to a typed snapshot
 * failure instead of an empty successful probe. Exit codes are caller-owned
 * because 0/1 can mean "present/missing" for rev-parse and symbolic-ref. */
function snapshotProbeFailure(
  res: Awaited<ReturnType<typeof runCommand>>,
  config: GitPanelConfig,
  label: string,
): GitSnapshotResult | null {
  if ('failure' in res) {
    return {
      ok: false,
      error: { code: 'git-unavailable', detail: res.failure instanceof Error ? res.failure.message : String(res.failure) },
      markerStyle: config.markerStyle,
    }
  }
  if (res.run.cancelled) return { ok: false, error: { code: 'cancelled' }, markerStyle: config.markerStyle }
  if (res.run.timedOut) return { ok: false, error: { code: 'timeout' }, markerStyle: config.markerStyle }
  void label
  return null
}

function snapshotGitError(config: GitPanelConfig, message: string): GitSnapshotResult {
  return { ok: false, error: { code: 'git-error', message }, markerStyle: config.markerStyle }
}

/** Exact C-locale stderr shapes from the snapshot's `@{upstream}...HEAD` probe
 * when there is no configured/resolvable upstream. Anything else is a failed
 * probe and must not be reported as "no upstream". */
const NO_UPSTREAM_STDERR = /no upstream configured for branch|no such branch:|HEAD does not point to a branch|ambiguous argument '@\{upstream\}\.\.\.HEAD'/i

const REMOTE_CANDIDATE_CONCURRENCY = 8

/** Produce a full snapshot for a session. */
export async function snapshotForSession(
  deps: SnapshotDeps,
  config: GitPanelConfig,
  sessionId: string,
  opts?: { readonly fullChanges?: boolean; readonly repo?: string },
): Promise<GitSnapshotResult> {
  // A `fullChanges` request (the client's "expand all") lifts the list cap to
  // FULL_CHANGES_MAX so a big-but-sane change set arrives complete; everything
  // else (counts, stats fan-out, status fallback) keeps its normal bounds.
  const changeLimit = opts?.fullChanges === true ? Math.max(config.maxChanges, FULL_CHANGES_MAX) : config.maxChanges
  const workspace = await resolveWorkspace(deps, sessionId, opts?.repo, config.codeWorkspace)
  if (!workspace.ok) {
    // Every failure carries the appearance preference, so the degraded marker
    // can pick its style without a snapshot. It only styles — nothing here
    // hides the marker; the not-a-git-repo member keeps `showInputPill` for
    // older clients, which decide visibility from that field alone.
    const failure = workspace.failure
    if (failure.error.code === 'not-a-git-repo') {
      return {
        ok: false,
        error: { ...failure.error, showInputPill: config.markerStyle !== 'off' },
        markerStyle: config.markerStyle,
      }
    }
    // git not installed: probe the filesystem for a `.git` so the client knows
    // whether to show the "git not installed" notice (inside a repo) or degrade
    // silently to the file browser (outside one). Either way the panel falls
    // back to file browsing.
    if (failure.error.code === 'git-unavailable') {
      const cwd = failure.error.cwd
      const isGitRepo = cwd !== undefined && cwd !== '' ? await detectGitRepo(deps, cwd) : false
      return { ok: false, error: { ...failure.error, isGitRepo }, markerStyle: config.markerStyle }
    }
    return { ...failure, markerStyle: config.markerStyle }
  }
  const root = workspace.root

  const [branchRes, headRes, gitDirsRes, statusRes, aheadBehindRes, lastCommitRes, worktreeNumRes, stagedNumRes, remoteRes] = await Promise.all([
    runCommand(deps.run, ['git', 'symbolic-ref', '--quiet', '--short', 'HEAD'], root, 'branch', deps.signal),
    runCommand(deps.run, ['git', 'rev-parse', '--verify', '--quiet', '--short', 'HEAD'], root, 'head', deps.signal),
    // A linked worktree's git dir sits under the repository's common dir
    // (`<main>/.git/worktrees/<id>`); in a primary checkout — and in a
    // submodule, whose git dir also *is* its common dir — the two agree.
    runCommand(deps.run, ['git', 'rev-parse', '--git-dir', '--git-common-dir'], root, 'git-dirs', deps.signal),
    runCommand(deps.run, ['git', 'status', '--porcelain=v1', '-z', '--untracked-files=all'], root, 'status', deps.signal),
    runCommand(deps.run, ['git', 'rev-list', '--count', '--left-right', '@{upstream}...HEAD'], root, 'aheadBehind', deps.signal, { env: { LC_ALL: 'C' } }),
    runCommand(deps.run, ['git', 'log', '-1', '--format=%H%x1f%h%x1f%s%x1f%an%x1f%aI'], root, 'lastCommit', deps.signal),
    runCommand(deps.run, ['git', 'diff', '--numstat'], root, 'numstat-worktree', deps.signal),
    runCommand(deps.run, ['git', 'diff', '--numstat', '--cached'], root, 'numstat-staged', deps.signal),
    // `git remote -v` lists every remote's fetch/push URL; parsed into the
    // primary remote (origin, else the first) for the left-column status bar.
    runCommand(deps.run, ['git', 'remote', '-v'], root, 'remote', deps.signal),
  ])

  for (const [res, label] of [[branchRes, 'branch'], [headRes, 'head'], [statusRes, 'status'], [aheadBehindRes, 'aheadBehind'], [remoteRes, 'remote']] as const) {
    const broke = snapshotProbeFailure(res, config, label)
    if (broke !== null) return broke
  }
  if (!('run' in branchRes) || !('run' in headRes) || !('run' in statusRes) || !('run' in aheadBehindRes) || !('run' in remoteRes)) {
    return snapshotGitError(config, 'snapshot probe did not run')
  }

  let branch: string | null
  if (branchRes.run.exitCode === 0) {
    const name = branchRes.run.stdout.trim()
    if (branchRes.run.stdoutLossy || name === '') return snapshotGitError(config, 'git symbolic-ref returned no branch name')
    branch = name
  } else if (branchRes.run.exitCode === 1 && branchRes.run.stdout.trim() === '' && branchRes.run.stderr.trim() === '') {
    branch = null
  } else {
    return snapshotGitError(config, branchRes.run.stderr.trim() || `git symbolic-ref exited ${String(branchRes.run.exitCode)}`)
  }

  let head: string | null
  let unborn: boolean
  if (headRes.run.exitCode === 0) {
    const oid = headRes.run.stdout.trim()
    if (headRes.run.stdoutLossy || !/^[0-9a-f]{4,64}$/.test(oid)) return snapshotGitError(config, 'HEAD probe returned no valid commit id')
    head = oid
    unborn = false
  } else if (headRes.run.exitCode === 1 && headRes.run.stdout.trim() === '') {
    head = null
    unborn = true
  } else {
    return snapshotGitError(config, headRes.run.stderr.trim() || `git rev-parse HEAD exited ${String(headRes.run.exitCode)}`)
  }

  const checkoutRole = checkoutRoleOf(deps, root, gitDirsRes)

  if (statusRes.run.exitCode !== 0) {
    return snapshotGitError(config, statusRes.run.stderr.trim() || `git status exited ${String(statusRes.run.exitCode)}`)
  }
  let allChanges: GitChange[] = []
  let statusLossy = statusRes.run.stdoutLossy
  allChanges = parseStatus(statusRes.run.stdout, { lossy: statusLossy })
  // `--untracked-files=all` lifts untracked entries to file level, matching what
  // `git add` stages and what the changes list renders. An un-ignored build or
  // deps tree would flood that list (or clip the status stream), so past the list
  // cap the untracked side falls back to git's collapsed `?? dir/` entries and
  // the snapshot says so instead of silently truncating.
  let untrackedCollapsed = false
  const untrackedEntries = allChanges.filter((c) => c.status === 'untracked')
  // Only a whole untracked directory folds into one `?? dir/` entry; a flood of
  // root-level files cannot collapse, so the count branch skips the extra status
  // run unless some untracked path could belong to such a directory.
  const collapseCandidate = untrackedEntries.some((c) => c.path.includes('/'))
  if (statusLossy || (untrackedEntries.length > changeLimit && collapseCandidate)) {
    const collapsed = await runCommand(deps.run, ['git', 'status', '--porcelain=v1', '-z', '--untracked-files=normal'], root, 'status-collapsed', deps.signal)
    if ('run' in collapsed && !collapsed.run.timedOut && collapsed.run.exitCode === 0) {
      statusLossy = collapsed.run.stdoutLossy
      const list = parseStatus(collapsed.run.stdout, { lossy: statusLossy })
      untrackedCollapsed = list.some((c) => c.status === 'untracked' && c.isDirectory)
      allChanges = list
    }
  }
  // Truncated either because the list exceeded the cap or because the status
  // stream itself was clipped (a lossy read drops the head, so the leading
  // entries are the ones that go missing). The reason drives the UI wording.
  const truncated = allChanges.length > changeLimit || statusLossy
  const truncatedReason: TruncationReason | undefined = statusLossy
    ? 'lossy'
    : allChanges.length > changeLimit ? 'cap' : undefined
  const changes = allChanges.length > changeLimit ? allChanges.slice(0, changeLimit) : allChanges

  // Counts and `dirty` reflect the full change set; only the `changes` list is
  // bounded. Counting the truncated slice would under-report on large repos.
  let staged = 0
  let modified = 0
  let untracked = 0
  for (const c of allChanges) {
    if (c.status === 'untracked') untracked++
    else if (c.staged) staged++
    else modified++
  }

  let ahead = 0
  let behind = 0
  let hasUpstream: boolean
  if (aheadBehindRes.run.exitCode === 0) {
    if (aheadBehindRes.run.stdoutLossy) return snapshotGitError(config, 'upstream probe output exceeded the output cap')
    const parts = aheadBehindRes.run.stdout.trim().split(/\s+/)
    const parsedBehind = Number(parts[0])
    const parsedAhead = Number(parts[1])
    if (parts.length !== 2 || !Number.isSafeInteger(parsedBehind) || !Number.isSafeInteger(parsedAhead) || parsedBehind < 0 || parsedAhead < 0) {
      return snapshotGitError(config, 'upstream probe returned an invalid ahead/behind count')
    }
    behind = parsedBehind
    ahead = parsedAhead
    hasUpstream = true
  } else if (NO_UPSTREAM_STDERR.test(aheadBehindRes.run.stderr)) {
    hasUpstream = false
  } else {
    return snapshotGitError(config, aheadBehindRes.run.stderr.trim() || `upstream probe exited ${String(aheadBehindRes.run.exitCode)}`)
  }

  if (remoteRes.run.exitCode !== 0) return snapshotGitError(config, remoteRes.run.stderr.trim() || `git remote exited ${String(remoteRes.run.exitCode)}`)
  if (remoteRes.run.stdoutLossy) return snapshotGitError(config, 'git remote output exceeded the output cap')
  const remotes = parseFetchRemotes(remoteRes.run.stdout)
  const remote = remotes.find((r) => r.name === 'origin') ?? remotes[0] ?? null
  const pushRemotes = parsePushRemoteNames(remoteRes.run.stdout)

  // A same-named branch already on a remote at HEAD means publishing would push
  // nothing; only the local tracking config is missing, so the panel can offer
  // `set-upstream` (a local `git branch --set-upstream-to`) instead. Every
  // remote is probed, not just the primary one: with `origin` absent from the
  // remote list, or a branch pushed only to `icode`, the choice still exists.
  // The probes are local (remote-tracking refs only, no fetch) and only run for
  // the state that can use them: no upstream, a real branch, a commit.
  let remoteCandidates: GitRemote[] = []
  if (!hasUpstream && branch !== null && !unborn && head !== null && isSafeBranchName(branch)) {
    const eligible = remotes.filter((r) => isSafeRemoteName(r.name))
    const atHead = new Set<string>()
    await runConcurrent(eligible, REMOTE_CANDIDATE_CONCURRENCY, async (r) => {
      if (await probeRemoteBranchAtHead(deps, root, r.name, branch)) atHead.add(r.name)
    })
    remoteCandidates = eligible.filter((r) => atHead.has(r.name))
  }
  let lastCommit: GitCommit | null = null
  if ('run' in lastCommitRes && lastCommitRes.run.exitCode === 0) {
    lastCommit = commitFromFields(lastCommitRes.run.stdout.trim().split('\x1f'))
  }

  // Worktree statistics fold into the single snapshot (no separate endpoint
  // fan-out): line counts from the two numstat runs above, untracked lines and
  // mtimes best-effort, HEAD time from lastCommit.
  const wtKnown = 'run' in worktreeNumRes && worktreeNumRes.run.exitCode === 0
  const stgKnown = 'run' in stagedNumRes && stagedNumRes.run.exitCode === 0
  const wt = wtKnown ? sumNumstat(worktreeNumRes.run.stdout) : { insertions: 0, deletions: 0 }
  const stg = stgKnown ? sumNumstat(stagedNumRes.run.stdout) : { insertions: 0, deletions: 0 }
  // The two per-file passes below are O(changes) but differ by orders of
  // magnitude in cost, so they get separate ceilings: mtime (`fs.stat`, cheap)
  // by total changes, untracked line counts (a git process per file) by the
  // untracked count. See STATS_FANOUT_LIMIT / UNTRACKED_NUMSTAT_LIMIT.
  const statsDetailed = allChanges.length <= STATS_FANOUT_LIMIT
  const untrackedPaths = allChanges.filter((c) => c.status === 'untracked' && !c.isDirectory).map((c) => c.path)
  const untrackedCountable = untrackedPaths.length <= UNTRACKED_NUMSTAT_LIMIT
  let untrackedInsertions = 0
  if (untrackedCountable) {
    const safeUntracked = untrackedPaths.filter(isSafePath)
    if (safeUntracked.length > 0) {
      const perFile = await Promise.all(
        safeUntracked.map((p) => runCommand(deps.run, ['git', 'diff', '--numstat', '--no-index', '--', '/dev/null', p], root, 'numstat-untracked', deps.signal)),
      )
      for (const r of perFile) if ('run' in r) untrackedInsertions += sumNumstat(r.run.stdout).insertions
    }
  }
  const [lastChangeAt, worktreePathAliases] = await Promise.all([
    statsDetailed ? maxChangeMtime(deps, root, allChanges) : null,
    resolveWorktreePathAliases(deps, root, changes),
  ])
  const distinct = new Set(allChanges.map((c) => c.path))
  const stats: WorktreeStats = {
    fileCount: distinct.size,
    staged,
    modified,
    untracked,
    insertions: wt.insertions + stg.insertions + untrackedInsertions,
    deletions: wt.deletions + stg.deletions,
    lastChangeAt,
    headCommittedAt: lastCommit?.dateIso ?? null,
    // Collapsed untracked directories have no per-file line counts and count as
    // one entry each, so the stats are an explicit lower bound there too.
    partial: !statsDetailed || !untrackedCountable || untrackedCollapsed || !wtKnown || !stgKnown,
  }

  const snapshot: GitSnapshot = {
    root,
    branch,
    ...(checkoutRole !== undefined ? { checkoutRole } : {}),
    head,
    unborn,
    dirty: allChanges.length > 0,
    staged,
    modified,
    untracked,
    ahead,
    behind,
    hasUpstream,
    remoteCandidates,
    remote,
    ...(pushRemotes !== undefined ? { pushRemotes } : {}),
    lastCommit,
    changes,
    ...(worktreePathAliases.length > 0 ? { worktreePathAliases } : {}),
    stats,
    truncated,
    ...(truncatedReason !== undefined ? { truncatedReason } : {}),
    ...(untrackedCollapsed ? { untrackedCollapsed: true as const } : {}),
    refreshIntervalMs: config.refreshIntervalMs,
    showInputPill: config.markerStyle !== 'off',
    markerStyle: config.markerStyle,
    flowEnabled: config.flowEnabled,
    defaultDiffView: config.defaultDiffView,
    changesView: config.changesView,
    graphStyle: config.graphStyle,
    fontDelta: config.fontDelta,
    suggestEnabled: config.suggestEnabled,
    detectCheckouts: config.detectCheckouts,
    followSessionCheckout: config.followSessionCheckout,
    repoLimit: config.repoLimit,
    filesFollowRepo: config.filesFollowRepo,
    collapseReposOnPick: config.collapseReposOnPick,
    allowFileEdit: config.allowFileEdit,
    compactPackages: config.compactPackages,
    filesBlame: config.filesBlame,
    capabilities: { revDiff: true, pathHistory: true, commitCheckout: true, branchDelete: true, remoteBranchDelete: true, tagPush: true, branchCreate: true, branchMerge: true, cherryPick: true, syncMerge: true, flow: true, flowWorktree: true, blame: true },
    checkedAt: Date.now(),
  }
  return { ok: true, value: { ...snapshot, stateFingerprint: snapshotFingerprint(snapshot) } }
}

/** Max mtime among changed files (epoch ms), capped for large sets. */
export async function maxChangeMtime(
  deps: SnapshotDeps,
  root: string,
  changes: readonly GitChange[],
  cap = 200,
): Promise<number | null> {
  let max: number | null = null
  const slice = changes.slice(0, cap)
  await Promise.all(slice.map(async (c) => {
    if (c.isDirectory) return
    try {
      const info = await deps.fs.stat(join(root, c.path))
      if (Number.isFinite(info.mtimeMs)) {
        max = max === null ? info.mtimeMs : Math.max(max, info.mtimeMs)
      }
    } catch {
      // path gone — skip
    }
  }))
  return max
}
