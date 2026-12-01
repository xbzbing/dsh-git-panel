/**
 * Git Flow execution: the multi-step git sequences behind the panel's start /
 * finish / integrate dialogs.
 *
 * The convention, not a `git flow` CLI: `feature/*`, `hotfix/*` and
 * `release/*` hang off `develop` and the main line (`main` / `master` / the
 * remote's default branch), and a finish integrates the short-lived branch back
 * with the strategy the dialog chose.
 *
 * Everything here re-validates what the wire carries: the flow kind against the
 * branch prefix, every branch / tag / remote name through `validate.ts`, and the
 * remote names against the checkout's configured remotes. Sequence steps are
 * argv arrays only.
 *
 * Partial state is reported honestly: the first integration (the one that moves
 * the target branch) is rolled back when it conflicts, but a failure after it —
 * the release / hotfix back-merge into develop, a tag, a push, a delete —
 * returns `flow-partial`, because the target branch already moved and pretending
 * nothing happened would be false.
 */
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { gitCommonDir, mapWorkspaceFailure, readWorktreeInfos, resolveWorkspace, runCommand, snapshotForSession, type GitPanelConfig, type SnapshotDeps } from './core.js'
import { classifyActionFailure, splitRemoteTrackingRef } from './actions.js'
import { isSafeBranchName, isSafeRemoteName } from './validate.js'
import { isWithin, samePath } from './repos.js'
import type { FlowKind, FlowStrategy, GitAction, GitActionRequest, GitActionResult, GitErrorCode } from './types.js'

/** The three actions this module runs. */
export type FlowAction = Extract<GitAction, { kind: 'flow-start' | 'flow-finish' | 'flow-integrate' }>

const DEVELOP = 'develop'
const MAIN_CANDIDATES: readonly string[] = ['main', 'master']
const STRATEGIES: readonly FlowStrategy[] = ['merge', 'squash', 'rebase']
const FLOW_PREFIX: Record<FlowKind, string> = {
  feature: 'feature/',
  hotfix: 'hotfix/',
  release: 'release/',
}

/**
 * The worktree pool, relative to the repository's primary checkout: the same
 * directory dsh's own worktree service configures (`directory`, default
 * `.agents/worktrees`), so a branch created here is one `enter_worktree` away
 * and lands beside the checkouts that service already lists.
 */
const WORKTREE_POOL = '.agents/worktrees'

/** Flow actions mutate checkout state and refs across several commands. A
 * process-local repository lock prevents two panel requests from interleaving
 * those commands and making either request's preflight stale. */
const flowLocks = new Set<string>()

/** True for an action the flow runner must execute (index.ts routes on it). */
export function isFlowAction(action: GitAction): action is FlowAction {
  return action.kind === 'flow-start' || action.kind === 'flow-finish' || action.kind === 'flow-integrate'
}

function isFlowKind(value: unknown): value is FlowKind {
  return value === 'feature' || value === 'hotfix' || value === 'release'
}

type Failure = Extract<GitActionResult, { ok: false }>
type RunOutcome = { readonly ok: true; readonly exitCode: number; readonly stdout: string; readonly stderr: string } | Failure

function fail(code: GitErrorCode, message?: string): Failure {
  return { ok: false, error: { code, ...(message === undefined ? {} : { message }) } }
}

function isIndexBusy(outcome: Awaited<ReturnType<typeof runCommand>>): boolean {
  if (!('run' in outcome) || outcome.run.exitCode === 0) return false
  return /index\.lock|Unable to create.*index|another git process/i.test(outcome.run.stderr + outcome.run.stdout)
}

/** One git command with the action pipeline's index-lock retry. The exit code is
 * returned as-is; `git()` classifies a non-zero one, probes read it. */
async function raw(deps: SnapshotDeps, root: string, argv: readonly string[], label: string): Promise<RunOutcome> {
  let outcome = await runCommand(deps.run, argv, root, label, deps.signal)
  if (isIndexBusy(outcome)) {
    await new Promise((resolve) => setTimeout(resolve, 150))
    outcome = await runCommand(deps.run, argv, root, `${label}-retry`, deps.signal)
  }
  if ('failure' in outcome) {
    return fail('git-unavailable', outcome.failure instanceof Error ? outcome.failure.message : String(outcome.failure))
  }
  if (outcome.run.cancelled) return fail('cancelled')
  if (outcome.run.timedOut) return fail('timeout')
  return { ok: true, exitCode: outcome.run.exitCode ?? -1, stdout: outcome.run.stdout, stderr: outcome.run.stderr }
}

/** One git command that must succeed; a refusal becomes its wire code. */
async function git(deps: SnapshotDeps, root: string, argv: readonly string[], label: string): Promise<RunOutcome> {
  const outcome = await raw(deps, root, argv, label)
  if (!outcome.ok) return outcome
  if (outcome.exitCode !== 0) {
    const failure = classifyActionFailure(outcome.stdout, outcome.stderr, outcome.exitCode)
    return fail(failure.code, failure.message)
  }
  return outcome
}

/** One `rev-parse --verify --quiet` probe: missing refs exit 1 with no output. */
async function hasRef(deps: SnapshotDeps, root: string, ref: string): Promise<{ readonly ok: true; readonly exists: boolean } | Failure> {
  const outcome = await raw(deps, root, ['git', 'rev-parse', '--verify', '--quiet', '--end-of-options', ref], 'flow-probe')
  if (!outcome.ok) return outcome
  return { ok: true, exists: outcome.exitCode === 0 }
}

async function currentBranch(deps: SnapshotDeps, root: string): Promise<{ readonly ok: true; readonly name: string | null } | Failure> {
  const outcome = await raw(deps, root, ['git', 'symbolic-ref', '--quiet', '--short', 'HEAD'], 'flow-branch')
  if (!outcome.ok) return outcome
  return { ok: true, name: outcome.exitCode === 0 ? outcome.stdout.trim() || null : null }
}

async function localBranches(deps: SnapshotDeps, root: string): Promise<{ readonly ok: true; readonly names: readonly string[] } | Failure> {
  const outcome = await raw(deps, root, ['git', 'for-each-ref', '--format=%(refname:short)', 'refs/heads'], 'flow-branches')
  if (!outcome.ok) return outcome
  return { ok: true, names: outcome.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '') }
}

/**
 * Every main-line branch the checkout offers, in the order the panel's own
 * branch list resolves them: `main` then `master`, plus the branch the remote's
 * HEAD points at when that is a different local branch. A checkout may keep
 * both `main` and `master`, and the finish dialog lets the user pick either for
 * a hotfix, so this is a list rather than one name.
 */
async function mainlineCandidates(deps: SnapshotDeps, root: string): Promise<{ readonly ok: true; readonly names: readonly string[] } | Failure> {
  const local = await localBranches(deps, root)
  if (!local.ok) return local
  const names = MAIN_CANDIDATES.filter((candidate) => local.names.includes(candidate))
  const remotes = await configuredRemotes(deps, root)
  if (!remotes.ok) return remotes
  for (const remote of remotes.names) {
    const head = await raw(deps, root, ['git', 'symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`], 'flow-default')
    if (!head.ok) return head
    if (head.exitCode !== 0) continue
    const rawName = head.stdout.trim()
    const prefix = `${remote}/`
    const name = rawName.startsWith(prefix) ? rawName.slice(prefix.length) : rawName
    if (name !== '' && local.names.includes(name) && !names.includes(name)) names.push(name)
  }
  return { ok: true, names }
}

async function worktreeClean(deps: SnapshotDeps, root: string): Promise<{ readonly ok: true; readonly clean: boolean } | Failure> {
  const outcome = await raw(deps, root, ['git', 'status', '--porcelain=v1', '-z', '--untracked-files=all'], 'flow-status')
  if (!outcome.ok) return outcome
  if (outcome.exitCode !== 0) {
    const failure = classifyActionFailure(outcome.stdout, outcome.stderr, outcome.exitCode)
    return fail(failure.code, failure.message)
  }
  return { ok: true, clean: outcome.stdout === '' }
}

async function headOid(deps: SnapshotDeps, root: string): Promise<{ readonly ok: true; readonly oid: string | null } | Failure> {
  const outcome = await raw(deps, root, ['git', 'rev-parse', '--verify', '--quiet', 'HEAD'], 'flow-head')
  if (!outcome.ok) return outcome
  return { ok: true, oid: outcome.exitCode === 0 ? outcome.stdout.trim() || null : null }
}

async function localRefOid(deps: SnapshotDeps, root: string, ref: string, label: string): Promise<{ readonly ok: true; readonly oid: string | null } | Failure> {
  const outcome = await raw(deps, root, ['git', 'rev-parse', '--verify', '--quiet', '--end-of-options', ref], label)
  if (!outcome.ok) return outcome
  return { ok: true, oid: outcome.exitCode === 0 ? outcome.stdout.trim() || null : null }
}

async function remoteBranchOid(
  deps: SnapshotDeps, root: string, remote: string, branch: string,
): Promise<{ readonly ok: true; readonly oid: string | null } | Failure> {
  const outcome = await raw(deps, root, ['git', 'ls-remote', '--refs', remote, `refs/heads/${branch}`], 'flow-remote-ref')
  if (!outcome.ok) return outcome
  const line = outcome.stdout.split('\n').map((value) => value.trim()).find((value) => value !== '')
  if (line === undefined) return { ok: true, oid: null }
  const oid = line.split(/\s+/, 1)[0] ?? ''
  if (!/^[0-9a-fA-F]+$/.test(oid)) return fail('git-error', `remote ref returned an invalid object id: ${remote}/${branch}`)
  return { ok: true, oid }
}

/** True when the commit object exists in this repository. A remote tip read
 * with `ls-remote` may not have been fetched yet; that is "the remote has
 * commits we do not have", not a git failure, so it is probed separately from
 * `isAncestor` (whose `merge-base` would exit 128 on an unknown object). */
async function hasCommit(
  deps: SnapshotDeps, root: string, oid: string, label: string,
): Promise<{ readonly ok: true; readonly exists: boolean } | Failure> {
  const outcome = await raw(deps, root, ['git', 'rev-parse', '--verify', '--quiet', '--end-of-options', `${oid}^{commit}`], label)
  if (!outcome.ok) return outcome
  return { ok: true, exists: outcome.exitCode === 0 }
}

/** `git merge-base --is-ancestor`: exit 0 means ancestor, exit 1 means it is
 * not, and anything else is a real git failure (missing object, corrupt repo)
 * that must not be reported as a divergence. */
async function isAncestor(
  deps: SnapshotDeps, root: string, ancestor: string, descendant: string, label: string,
): Promise<{ readonly ok: true; readonly ancestor: boolean } | Failure> {
  const outcome = await raw(deps, root, ['git', 'merge-base', '--is-ancestor', ancestor, descendant], label)
  if (!outcome.ok) return outcome
  if (outcome.exitCode === 0) return { ok: true, ancestor: true }
  if (outcome.exitCode === 1) return { ok: true, ancestor: false }
  return fail('git-error', outcome.stderr.trim() || `git merge-base --is-ancestor failed: ${label}`)
}

async function pushBranchPreflight(
  deps: SnapshotDeps, root: string, remote: string, branch: string,
): Promise<Failure | null> {
  const remoteOid = await remoteBranchOid(deps, root, remote, branch)
  if (!remoteOid.ok) return remoteOid
  if (remoteOid.oid === null) return null
  const localOid = await localRefOid(deps, root, `refs/heads/${branch}`, 'flow-push-local-ref')
  if (!localOid.ok) return localOid
  if (localOid.oid === null || localOid.oid === remoteOid.oid) return null
  const remoteKnown = await hasCommit(deps, root, remoteOid.oid, 'flow-push-remote-object')
  if (!remoteKnown.ok) return remoteKnown
  if (!remoteKnown.exists) {
    return fail('push-rejected', `remote branch is ahead or diverged: ${remote}/${branch}`)
  }
  const localInRemote = await isAncestor(deps, root, `refs/heads/${branch}`, remoteOid.oid, 'flow-push-remote-ahead')
  if (!localInRemote.ok) return localInRemote
  if (localInRemote.ancestor) {
    return fail('push-rejected', `remote branch is ahead: ${remote}/${branch}`)
  }
  const remoteInLocal = await isAncestor(deps, root, remoteOid.oid, `refs/heads/${branch}`, 'flow-push-diverged')
  if (!remoteInLocal.ok) return remoteInLocal
  if (!remoteInLocal.ancestor) {
    return fail('push-rejected', `remote branch has diverged: ${remote}/${branch}`)
  }
  return null
}

/** The branch's configured upstream as a remote + remote branch, or null when
 * it has none (a local-only flow branch). */
async function upstreamOf(
  deps: SnapshotDeps, root: string, branch: string,
): Promise<{ readonly ok: true; readonly upstream: { readonly remote: string; readonly branch: string } | null } | Failure> {
  const outcome = await raw(
    deps, root,
    ['git', 'for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`],
    'flow-upstream',
  )
  if (!outcome.ok) return outcome
  const ref = outcome.stdout.split('\n').map((line) => line.trim()).find((line) => line !== '')
  if (ref === undefined) return { ok: true, upstream: null }
  const remotes = await raw(deps, root, ['git', 'remote'], 'flow-remotes')
  if (!remotes.ok) return remotes
  const names = remotes.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '')
  return { ok: true, upstream: splitRemoteTrackingRef(ref, names) }
}

/** The flow prefix check: `flow === 'feature'` must mean a `feature/…` branch,
 * never a caller-chosen pair (the host trusts neither field alone). */
function branchBelongsTo(action: { readonly flow: FlowKind; readonly branch: string }): boolean {
  if (!isFlowKind(action.flow)) return false
  const prefix = FLOW_PREFIX[action.flow]
  return action.branch.startsWith(prefix) && action.branch.length > prefix.length && isSafeBranchName(action.branch)
}

/** A finish whose first integration already moved the target branch: the extra
 * steps failed, so the result must not read as "nothing happened". */
function partial(failure: Failure): Failure {
  return fail('flow-partial', failure.error.message ?? failure.error.code)
}

async function checkout(deps: SnapshotDeps, root: string, branch: string): Promise<Failure | null> {
  const outcome = await git(deps, root, ['git', 'checkout', branch, '--'], 'flow-checkout')
  return outcome.ok ? null : outcome
}

/** The configured remote names, for validating a push target. */
async function configuredRemotes(deps: SnapshotDeps, root: string): Promise<{ readonly ok: true; readonly names: readonly string[] } | Failure> {
  const outcome = await raw(deps, root, ['git', 'remote'], 'flow-remotes')
  if (!outcome.ok) return outcome
  return { ok: true, names: outcome.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '') }
}

/** Undo a start whose publish failed: check the pre-op HEAD back out and remove
 * the branch this action created (and `develop`, when it created that too).
 * `-D` is safe here because the branch is brand new and no user commit can be on
 * it; the point is to restore the exact pre-op state so the dialog can retry. */
async function rollbackStartedBranch(
  deps: SnapshotDeps,
  root: string,
  branch: string,
  start: { readonly name: string | null; readonly oid: string | null },
  createdBranchOid: string,
  createdDevelop: boolean,
): Promise<boolean> {
  if (start.name !== null) {
    const back = await checkout(deps, root, start.name)
    if (back !== null) return false
  } else if (start.oid !== null) {
    const detached = await git(deps, root, ['git', 'checkout', '--detach', start.oid, '--'], 'flow-start-rollback')
    if (!detached.ok) return false
  } else {
    return false
  }
  const branchOid = await localRefOid(deps, root, `refs/heads/${branch}`, 'flow-start-rollback-oid')
  if (!branchOid.ok || branchOid.oid !== createdBranchOid) return false
  const removed = await git(deps, root, ['git', 'branch', '-D', '--end-of-options', branch], 'flow-start-rollback')
  if (!removed.ok) return false
  if (createdDevelop) {
    const removedDevelop = await git(deps, root, ['git', 'branch', '-D', '--end-of-options', DEVELOP], 'flow-start-rollback')
    if (!removedDevelop.ok) return false
  }
  return true
}

/**
 * The primary work tree of the repository `root` belongs to: the parent of the
 * common git dir, which holds `.git` itself (a linked worktree's `.git` file
 * points into `<primary>/.git/worktrees/`). The pool therefore always sits
 * beside the main checkout, whatever checkout the dialog was opened from.
 * The `.git` probe keeps bare repositories out: the panel never resolves one,
 * and a bare repo's parent is an unrelated directory.
 */
async function primaryWorkTree(deps: SnapshotDeps, root: string): Promise<{ readonly ok: true; readonly path: string } | Failure> {
  const common = await gitCommonDir(deps, root)
  if (common === null) return fail('git-unavailable', 'the repository has no common git dir')
  const primary = dirname(common)
  try {
    await deps.fs.lstat(join(primary, '.git'))
  } catch {
    return fail('not-a-git-repo', `no checkout owns the common git dir: ${primary}`)
  }
  return { ok: true, path: primary }
}

/**
 * The checkout a `worktree` start creates: the branch name as a relative path
 * under the pool, resolved exactly the way dsh's worktree service resolves a
 * name (`feature/foo` → `.agents/worktrees/feature/foo`), so the directory the
 * panel lists and the one `enter_worktree` looks up are the same. Every other
 * unsafe character is already rejected by `isSafeBranchName`; a segment that
 * is empty or means a directory walk (`.`, `..`) would escape or collapse the
 * path, so it refuses instead. Null means the branch cannot become a path.
 */
function worktreePathFor(primary: string, branch: string): string | null {
  const segments = branch.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null
  return join(primary, WORKTREE_POOL, ...segments)
}

/** Keep the pool out of the repository's own status: `<pool>/.gitignore` holds
 * `*`, written only when it is missing — dsh's worktree service writes the
 * same self-ignoring file when it creates a pool, and `wx` makes "only when
 * missing" race-safe, so an existing file is never touched. A failure here is
 * not fatal (the checkout already exists), but without the file every status
 * would list the pool as one untracked tree. */
async function ensurePoolIgnored(deps: SnapshotDeps, pool: string): Promise<void> {
  const file = join(pool, '.gitignore')
  try {
    await deps.fs.lstat(file)
    return
  } catch {
    // Missing: written below.
  }
  try {
    await deps.fs.writeExclusive(file, Buffer.from('*\n'), 0o644)
  } catch {
    // Another writer got there first (wx) or the pool is read-only: the
    // worktree still works and git's own status remains honest either way.
  }
}

/** The certified checkout set (ADR-0035) is keyed by path and re-verifies what
 * it already holds, so a checkout this request just added or removed is absent
 * from it until the window ends. Dropping it costs one re-certification and
 * makes the new row selectable on the first click. */
function invalidateCheckoutCertCache(deps: SnapshotDeps): void {
  deps.worktreeCache?.clear()
}

/**
 * `flow-start` with `worktree`: create `branch` as a linked worktree under the
 * pool instead of switching this checkout to it, so the checkout the panel and
 * the session sit in keeps its branch and its uncommitted state.
 *
 * The branch was validated as a ref name and, here, as a path; the realpath
 * check afterwards proves the filesystem agreed, and a checkout that landed
 * outside the pool is removed again rather than left as a stray directory.
 * `git worktree add` creates the leading directories, so the pool appears with
 * the first flow worktree and `ensurePoolIgnored` then hides it from status.
 */
async function createFlowWorktree(
  deps: SnapshotDeps,
  root: string,
  branch: string,
  base: string,
): Promise<{ readonly ok: true; readonly destination: string } | Failure> {
  const primary = await primaryWorkTree(deps, root)
  if (!primary.ok) return primary
  const destination = worktreePathFor(primary.path, branch)
  if (destination === null) return fail('invalid-name', `the branch cannot become a worktree path: ${branch}`)
  // Proven absent here, so a directory left behind by a failed add can be
  // removed again without risking anything the user had.
  const existedBefore = await deps.fs.lstat(destination).then(() => true, () => false)
  const added = await git(
    deps, root,
    ['git', 'worktree', 'add', '-b', branch, '--', destination, base],
    'flow-worktree-add',
  )
  if (!added.ok) {
    if (!existedBefore) await deps.fs.remove(destination).catch(() => {})
    return added
  }
  const pool = join(primary.path, WORKTREE_POOL)
  const poolReal = await deps.fs.realpath(pool).catch(() => null)
  const destinationReal = await deps.fs.realpath(destination).catch(() => null)
  if (poolReal === null || destinationReal === null || !isWithin(poolReal, destinationReal)) {
    await git(deps, root, ['git', 'worktree', 'remove', '--force', '--', destination], 'flow-worktree-rollback')
    if (!existedBefore) await deps.fs.remove(destination).catch(() => {})
    return fail('invalid-path', `the worktree landed outside the pool: ${destination}`)
  }
  await ensurePoolIgnored(deps, pool)
  invalidateCheckoutCertCache(deps)
  return { ok: true, destination }
}

/** Undo a worktree start whose publish failed: remove the checkout this action
 * created (it did not exist before, so the removal cannot take user files),
 * then the branch it created and the `develop` it created. This checkout never
 * moved, so unlike `rollbackStartedBranch` there is nothing to check back
 * out. `-D` is safe for the same reason: the branch is brand new. */
async function rollbackWorktreeStart(
  deps: SnapshotDeps,
  root: string,
  destination: string,
  branch: string,
  createdBranchOid: string | null,
  createdDevelop: boolean,
): Promise<boolean> {
  const removed = await git(deps, root, ['git', 'worktree', 'remove', '--force', '--', destination], 'flow-worktree-rollback')
  if (!removed.ok) return false
  await deps.fs.remove(destination).catch(() => {})
  if (createdBranchOid !== null) {
    const branchOid = await localRefOid(deps, root, `refs/heads/${branch}`, 'flow-start-rollback-oid')
    if (!branchOid.ok || branchOid.oid !== createdBranchOid) return false
  }
  const deleted = await git(deps, root, ['git', 'branch', '-D', '--end-of-options', branch], 'flow-start-rollback')
  if (!deleted.ok) return false
  if (createdDevelop) {
    const removedDevelop = await git(deps, root, ['git', 'branch', '-D', '--end-of-options', DEVELOP], 'flow-start-rollback')
    if (!removedDevelop.ok) return false
  }
  invalidateCheckoutCertCache(deps)
  return true
}

/**
 * Roll the first integration back to the checkout the finish started in. Every
 * finish requires a clean work tree, so `reset --hard` to the captured tips is
 * an exact restoration (the abort of a conflicted merge keeps unrelated dirt,
 * which the clean check already ruled out).
 */
async function restore(
  deps: SnapshotDeps,
  root: string,
  state: {
    readonly strategy: FlowStrategy
    readonly target: string
    readonly targetOid: string
    readonly startBranch: string
    readonly startHead: string
  },
  failure: Failure,
): Promise<Failure> {
  let rollbackOk = true
  const targetBeforeRollback = await localRefOid(deps, root, `refs/heads/${state.target}`, 'flow-rollback-target-oid')
  if (!targetBeforeRollback.ok || targetBeforeRollback.oid !== state.targetOid) rollbackOk = false
  if (state.strategy === 'rebase') {
    const aborted = await git(deps, root, ['git', 'rebase', '--abort'], 'flow-abort')
    rollbackOk = aborted.ok
  } else {
    // A merge conflict parks MERGE_HEAD; `--squash` conflicts do not, so the
    // reset below is what guarantees the target ref and index are back. A
    // failed abort is acceptable only when no merge state exists.
    const aborted = await git(deps, root, ['git', 'merge', '--abort'], 'flow-abort')
    if (!aborted.ok) {
      const mergeHead = await raw(deps, root, ['git', 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], 'flow-merge-state')
      rollbackOk = mergeHead.ok && mergeHead.exitCode !== 0
    }
    const now = await currentBranch(deps, root)
    if (!now.ok) {
      rollbackOk = false
    } else if (rollbackOk && now.name === state.target) {
      const reset = await git(deps, root, ['git', 'reset', '--hard', state.targetOid], 'flow-reset')
      rollbackOk = reset.ok
    }
  }
  const back = await checkout(deps, root, state.startBranch)
  const head = await headOid(deps, root)
  if (!rollbackOk || back !== null || !head.ok || head.oid !== state.startHead) {
    return fail('merge-stuck', failure.error.message ?? 'the integration conflicted and could not be aborted')
  }
  const code: GitErrorCode = failure.error.code === 'conflict' ? 'merge-conflict' : failure.error.code
  return fail(code, failure.error.message)
}

/** Integrate `branch` into `target` with the chosen strategy. Null on success. */
async function integrate(
  deps: SnapshotDeps,
  root: string,
  input: {
    readonly branch: string
    readonly target: string
    readonly strategy: FlowStrategy
    readonly message: string
    readonly targetOid: string
    readonly startBranch: string
    readonly startHead: string
  },
): Promise<Failure | null> {
  const state = {
    strategy: input.strategy,
    target: input.target,
    targetOid: input.targetOid,
    startBranch: input.startBranch,
    startHead: input.startHead,
  }
  const toTarget = await checkout(deps, root, input.target)
  if (toTarget !== null) return restore(deps, root, state, toTarget)

  if (input.strategy === 'merge') {
    const merged = await git(deps, root, ['git', 'merge', '--no-ff', '-m', input.message, '--end-of-options', `refs/heads/${input.branch}`], 'flow-merge')
    return merged.ok ? null : restore(deps, root, state, merged)
  }
  if (input.strategy === 'squash') {
    const squashed = await git(deps, root, ['git', 'merge', '--squash', '--end-of-options', `refs/heads/${input.branch}`], 'flow-squash')
    if (!squashed.ok) return restore(deps, root, state, squashed)
    const committed = await git(deps, root, ['git', 'commit', '-m', input.message], 'flow-squash-commit')
    return committed.ok ? null : restore(deps, root, state, committed)
  }

  // Rebase: replay the flow branch onto the target, then fast-forward the target
  // to it. The flow branch keeps its rewritten commits until the cleanup step.
  const toBranch = await checkout(deps, root, input.branch)
  if (toBranch !== null) return restore(deps, root, state, toBranch)
  const rebased = await git(deps, root, ['git', 'rebase', input.target], 'flow-rebase')
  if (!rebased.ok) return restore(deps, root, state, rebased)
  const backToTarget = await checkout(deps, root, input.target)
  if (backToTarget !== null) return restore(deps, root, state, backToTarget)
  const fastForward = await git(deps, root, ['git', 'merge', '--ff-only', `refs/heads/${input.branch}`], 'flow-ff')
  return fastForward.ok ? null : restore(deps, root, state, fastForward)
}

async function snapshotResult(
  deps: SnapshotDeps, config: GitPanelConfig, request: GitActionRequest, output: string,
  failureCode: GitErrorCode = 'git-error',
): Promise<GitActionResult> {
  const snapshot = await snapshotForSession(deps, config, request.sessionId, { repo: request.repo })
  if (!snapshot.ok) return fail(failureCode, 'snapshot after action failed')
  return { ok: true, snapshot: snapshot.value, output }
}

/** `flow-start`: create the flow branch (and `develop` on the first feature
 * start) and switch to it. */
async function startFlow(
  deps: SnapshotDeps, config: GitPanelConfig, request: GitActionRequest, action: Extract<GitAction, { kind: 'flow-start' }>, root: string,
): Promise<GitActionResult> {
  if (!branchBelongsTo(action)) return fail('invalid-name', 'the branch does not belong to this flow')
  if (!isSafeBranchName(action.base)) return fail('invalid-name', `unsafe base branch: ${action.base}`)
  if (action.pushRemote !== undefined && !isSafeRemoteName(action.pushRemote)) {
    return fail('invalid-name', `unsafe remote name: ${action.pushRemote}`)
  }

  const baseExists = await hasRef(deps, root, `refs/heads/${action.base}`)
  if (!baseExists.ok) return baseExists
  if (!baseExists.exists) return fail('not-found', `base branch not found: ${action.base}`)
  const taken = await hasRef(deps, root, `refs/heads/${action.branch}`)
  if (!taken.ok) return taken
  if (taken.exists) return fail('branch-exists', `branch already exists: ${action.branch}`)

  const develop = await hasRef(deps, root, `refs/heads/${DEVELOP}`)
  if (!develop.ok) return develop

  // The publish target is checked before anything is written, and the pre-op
  // HEAD is captured so a later push failure can restore it exactly.
  if (action.pushRemote !== undefined) {
    const remotes = await configuredRemotes(deps, root)
    if (!remotes.ok) return remotes
    if (!remotes.names.includes(action.pushRemote)) return fail('invalid-name', `remote not configured: ${action.pushRemote}`)
  }
  const start = await currentBranch(deps, root)
  if (!start.ok) return start
  const startOid = await headOid(deps, root)
  if (!startOid.ok) return startOid

  // A first feature start creates `develop` from the chosen base (the dialog
  // says so). The new branch is then cut from `develop`, so every later flow
  // shares the same line even if the base was `main`.
  let effectiveBase = action.base
  let createdDevelop = false
  if (action.flow === 'feature' && !develop.exists) {
    const created = await git(deps, root, ['git', 'branch', '--end-of-options', DEVELOP, `refs/heads/${action.base}`], 'flow-develop')
    if (!created.ok) return created
    createdDevelop = true
    effectiveBase = DEVELOP
  }

  // The branch lands either in this checkout (the original behaviour) or in a
  // linked worktree under the pool: a worktree start never moves this
  // checkout's HEAD, index or uncommitted changes, which is the point of the
  // option — the panel and the session keep working where they are.
  let worktree: { readonly ok: true; readonly destination: string } | Failure | null = null
  let output = ''
  if (action.worktree === true) {
    worktree = await createFlowWorktree(deps, root, action.branch, effectiveBase)
    if (!worktree.ok) {
      // Do not leave the repository changed behind a reported failure: the
      // `develop` branch this action created is the only thing to undo.
      if (createdDevelop) await git(deps, root, ['git', 'branch', '-d', '--end-of-options', DEVELOP], 'flow-develop-rollback')
      return worktree
    }
  } else {
    const checkedOut = await git(deps, root, ['git', 'checkout', '-b', action.branch, effectiveBase, '--'], 'flow-start')
    if (!checkedOut.ok) {
      // Do not leave the repository changed behind a reported failure: the
      // `develop` branch this action created is the only thing to undo.
      if (createdDevelop) await git(deps, root, ['git', 'branch', '-d', '--end-of-options', DEVELOP], 'flow-develop-rollback')
      return checkedOut
    }
    output = checkedOut.stdout
  }
  const createdBranchOid = await localRefOid(deps, root, `refs/heads/${action.branch}`, 'flow-start-oid')
  if (!createdBranchOid.ok || createdBranchOid.oid === null) {
    // Take back what this start created before reporting, so a retry begins
    // from the same state instead of tripping over a half-made branch.
    if (worktree !== null && worktree.ok) {
      await rollbackWorktreeStart(deps, root, worktree.destination, action.branch, null, createdDevelop)
    }
    return fail('git-error', `created flow branch has no commit: ${action.branch}`)
  }
  if (action.pushRemote !== undefined) {
    // `-u` is the same publish contract as the Publish button: the remote
    // branch is created and becomes the new branch's upstream, so a later
    // finish can find and delete it.
    const pushed = await git(
      deps, root,
      ['git', 'push', '-u', action.pushRemote, `refs/heads/${action.branch}:refs/heads/${action.branch}`],
      'flow-start-push',
    )
    if (!pushed.ok) {
      // A network failure has an unknown result: the server may have created
      // the branch even though this client saw a non-zero exit. Never roll
      // back locally while an orphan remote ref could remain.
      const remoteOid = await remoteBranchOid(deps, root, action.pushRemote, action.branch)
      if (!remoteOid.ok || remoteOid.oid !== null) return partial(pushed)
      const rolledBack = worktree !== null && worktree.ok
        ? await rollbackWorktreeStart(deps, root, worktree.destination, action.branch, createdBranchOid.oid, createdDevelop)
        : await rollbackStartedBranch(deps, root, action.branch, { name: start.name, oid: startOid.oid }, createdBranchOid.oid, createdDevelop)
      return rolledBack ? pushed : partial(pushed)
    }
    return snapshotResult(deps, config, request, pushed.stdout, 'flow-partial')
  }
  return snapshotResult(
    deps, config, request,
    worktree !== null && worktree.ok ? worktree.destination : output,
    'flow-partial',
  )
}

/**
 * The checkout other than `root` that already holds one of `branches`, from
 * the repository's own records — the same source git decides a switch from. A
 * record whose directory is gone holds nothing, and a record naming `root` is
 * where the sequence runs. Git not answering is not a conflict: the sequence
 * then fails the way git decides it, with nothing written yet either.
 */
async function foreignCheckoutOf(
  deps: SnapshotDeps,
  root: string,
  branches: readonly string[],
): Promise<{ readonly branch: string; readonly path: string } | null> {
  const infos = await readWorktreeInfos(deps, root)
  if (infos === null) return null
  const rootReal = await deps.fs.realpath(root).catch(() => root)
  for (const info of infos) {
    if (info.branch === null || !branches.includes(info.branch)) continue
    const real = await deps.fs.realpath(info.path).catch(() => null)
    if (real === null || samePath(real, rootReal)) continue
    return { branch: info.branch, path: checkoutLabel(rootReal, real) }
  }
  return null
}

/** The other checkout as the dialog can act on it: cwd-relative (POSIX) when
 * it sits under the checkout the finish runs in, absolute when it does not —
 * a `..` path would name an outward directory the selector already treats as
 * one the panel cannot switch to. */
function checkoutLabel(root: string, path: string): string {
  const rel = relative(root, path)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return path
  return rel.split(sep).join('/')
}

/** `flow-finish`: integrate the flow branch, run the flow's extra steps, then
 * the requested cleanup. */
async function finishFlow(
  deps: SnapshotDeps, config: GitPanelConfig, request: GitActionRequest, action: Extract<GitAction, { kind: 'flow-finish' }>, root: string,
): Promise<GitActionResult> {
  if (!branchBelongsTo(action)) return fail('invalid-name', 'the branch does not belong to this flow')
  if (!isSafeBranchName(action.target)) return fail('invalid-name', `unsafe target branch: ${action.target}`)
  if (!STRATEGIES.includes(action.strategy)) return fail('invalid-name', `invalid flow strategy: ${String(action.strategy)}`)
  if ((action.flow === 'release' || action.flow === 'hotfix') && action.strategy === 'rebase') {
    return fail('invalid-name', `${action.flow} finish does not support rebase`)
  }
  const message = action.message.trim()
  if (message === '') return fail('empty-message')
  const tag = action.tag?.trim() ?? ''
  if (action.flow === 'feature' && tag !== '') return fail('invalid-name', 'a feature is not tagged')
  if ((action.flow === 'release' || action.flow === 'hotfix') && tag === '') {
    return fail('invalid-name', `${action.flow} finish requires a tag`)
  }
  if (tag !== '' && !isSafeBranchName(tag)) return fail('invalid-name', `unsafe tag name: ${tag}`)
  const deleteBranch = action.deleteBranch === true
  const forceDelete = action.forceDelete === true
  // A squash integration leaves the flow branch outside the target's ancestry,
  // so only git's forced `-D` can delete it. The dialog asks for that second
  // acknowledgement explicitly; without it the branch is left in place.
  if (deleteBranch && action.strategy === 'squash' && !forceDelete) {
    return fail('invalid-name', 'deleting a squashed flow branch needs the forced-delete acknowledgement')
  }
  if (forceDelete && (!deleteBranch || action.strategy !== 'squash')) {
    return fail('invalid-name', 'forced flow-branch deletion is only valid for a squashed branch')
  }
  if (action.pushRemote !== undefined && !isSafeRemoteName(action.pushRemote)) {
    return fail('invalid-name', `unsafe remote name: ${action.pushRemote}`)
  }
  if (action.releasePushRemote !== undefined && !isSafeRemoteName(action.releasePushRemote)) {
    return fail('invalid-name', `unsafe remote name: ${action.releasePushRemote}`)
  }
  // The chained release start only belongs to a feature finish, and its branch
  // follows the same convention as a standalone release start.
  const startRelease = action.startRelease?.trim() ?? ''
  if (startRelease !== '') {
    if (action.flow !== 'feature') return fail('invalid-name', 'only a feature can start a release when finished')
    if (!startRelease.startsWith(FLOW_PREFIX.release) || startRelease.length === FLOW_PREFIX.release.length || !isSafeBranchName(startRelease)) {
      return fail('invalid-name', `invalid release branch: ${startRelease}`)
    }
  }
  if (action.releasePushRemote !== undefined && startRelease === '') {
    return fail('invalid-name', 'a release push needs a chained release start')
  }

  const branchExists = await hasRef(deps, root, `refs/heads/${action.branch}`)
  if (!branchExists.ok) return branchExists
  if (!branchExists.exists) return fail('not-found', `flow branch not found: ${action.branch}`)
  const targetExists = await hasRef(deps, root, `refs/heads/${action.target}`)
  if (!targetExists.ok) return targetExists
  if (!targetExists.exists) return fail('not-found', `target branch not found: ${action.target}`)
  if (action.target === action.branch) return fail('invalid-name', 'a flow cannot be finished into itself')

  // Where the flow lands is a property of the convention, re-checked here: a
  // feature lands on develop; a release / hotfix lands on one of the main
  // lines (and is merged back into develop afterwards).
  const develop = await hasRef(deps, root, `refs/heads/${DEVELOP}`)
  if (!develop.ok) return develop
  if (!develop.exists) return fail('not-found', `develop branch not found: ${DEVELOP}`)
  if (action.flow === 'feature') {
    if (action.target !== DEVELOP) return fail('invalid-name', `a ${action.flow} lands on ${DEVELOP}`)
  } else {
    const mainlines = await mainlineCandidates(deps, root)
    if (!mainlines.ok) return mainlines
    if (mainlines.names.length === 0) return fail('git-error', `no main line branch (main / master / remote HEAD) to finish the ${action.flow} on`)
    if (!mainlines.names.includes(action.target)) {
      return fail('invalid-name', `${action.target} is not a main line (${mainlines.names.join(' / ')})`)
    }
  }
  if (action.flow === 'release' && action.target === DEVELOP) {
    return fail('invalid-name', `a release lands on a main line, not ${DEVELOP}`)
  }

  const tagTaken = tag === '' ? null : await hasRef(deps, root, `refs/tags/${tag}`)
  if (tagTaken !== null && !tagTaken.ok) return tagTaken
  let resumeIntegrated = false
  if (tagTaken !== null && tagTaken.exists && action.flow !== 'feature') {
    const tagType = await raw(deps, root, ['git', 'cat-file', '-t', '--end-of-options', `refs/tags/${tag}`], 'flow-tag-type')
    if (!tagType.ok) return tagType
    if (tagType.exitCode !== 0 || tagType.stdout.trim() !== 'tag') {
      return fail('tag-exists', `tag already exists and is not annotated: ${tag}`)
    }
    const taggedCommit = await localRefOid(deps, root, `refs/tags/${tag}^{}`, 'flow-tag-target')
    if (!taggedCommit.ok) return taggedCommit
    // An existing tag is resumable only when it names the current target tip.
    // Any other same-named tag belongs to another operation and remains a hard
    // refusal.
    const currentTarget = await localRefOid(deps, root, `refs/heads/${action.target}`, 'flow-target-oid')
    if (!currentTarget.ok) return currentTarget
    if (taggedCommit.oid === null || currentTarget.oid === null || taggedCommit.oid !== currentTarget.oid) {
      return fail('tag-exists', `tag already exists: ${tag}`)
    }
    resumeIntegrated = true
  } else if (tagTaken !== null && tagTaken.exists) {
    return fail('tag-exists', `tag already exists: ${tag}`)
  }
  let resumeStartRelease = false
  if (startRelease !== '') {
    const releaseTaken = await hasRef(deps, root, `refs/heads/${startRelease}`)
    if (!releaseTaken.ok) return releaseTaken
    if (releaseTaken.exists) {
      const releaseOid = await localRefOid(deps, root, `refs/heads/${startRelease}`, 'flow-release-oid')
      if (!releaseOid.ok) return releaseOid
      const developOid = await localRefOid(deps, root, `refs/heads/${DEVELOP}`, 'flow-develop-oid')
      if (!developOid.ok) return developOid
      if (releaseOid.oid === null || developOid.oid === null || releaseOid.oid !== developOid.oid) {
        return fail('branch-exists', `branch already exists: ${startRelease}`)
      }
      resumeStartRelease = true
    }
  }

  // The cleanup targets are resolved before anything moves, so a missing
  // upstream or an unknown remote refuses before the integration.
  const upstream = action.deleteRemote === true ? await upstreamOf(deps, root, action.branch) : null
  if (upstream !== null && !upstream.ok) return upstream
  let expectedRemoteOid: string | null = null
  if (upstream !== null && upstream.upstream === null) {
    return fail('git-error', `the flow branch has no upstream to delete: ${action.branch}`)
  }
  if (upstream !== null && upstream.upstream !== null) {
    if (!isSafeBranchName(upstream.upstream.branch)) return fail('invalid-name', `unsafe upstream branch: ${upstream.upstream.branch}`)
    const localFlowOid = await localRefOid(deps, root, `refs/heads/${action.branch}`, 'flow-flow-oid')
    if (!localFlowOid.ok) return localFlowOid
    if (localFlowOid.oid === null) return fail('not-found', `flow branch not found: ${action.branch}`)
    const remoteOid = await remoteBranchOid(deps, root, upstream.upstream.remote, upstream.upstream.branch)
    if (!remoteOid.ok) return remoteOid
    if (remoteOid.oid === null) {
      return fail('flow-upstream-missing', `remote upstream not found: ${upstream.upstream.remote}/${upstream.upstream.branch}`)
    }
    // A tip that was never fetched cannot be compared with `merge-base`: it is
    // the "remote has commits we do not have" case, not a git failure.
    const remoteKnown = await hasCommit(deps, root, remoteOid.oid, 'flow-remote-object')
    if (!remoteKnown.ok) return remoteKnown
    if (!remoteKnown.exists) {
      return fail('upstream-ahead', `remote upstream has commits missing locally: ${upstream.upstream.remote}/${upstream.upstream.branch}`)
    }
    // Deleting the remote branch drops whatever only that ref holds, so the
    // rule is containment, not equality: the remote tip must be an ancestor of
    // the local flow branch. A branch that has local commits the remote does
    // not have is exactly the state a finish normally cleans up, and deleting
    // it loses nothing. A remote tip outside the local branch (ahead or
    // diverged) still refuses.
    const remoteInLocal = await isAncestor(
      deps, root, remoteOid.oid, `refs/heads/${action.branch}`, 'flow-remote-ancestor',
    )
    if (!remoteInLocal.ok) return remoteInLocal
    if (!remoteInLocal.ancestor) {
      return fail('upstream-ahead', `remote upstream has commits missing locally: ${upstream.upstream.remote}/${upstream.upstream.branch}`)
    }
    expectedRemoteOid = remoteOid.oid
  }
  const pushRemotes = [action.pushRemote, action.releasePushRemote].filter((name): name is string => name !== undefined)
  if (pushRemotes.length > 0) {
    const remotes = await configuredRemotes(deps, root)
    if (!remotes.ok) return remotes
    for (const remote of pushRemotes) {
      if (!remotes.names.includes(remote)) return fail('invalid-name', `remote not configured: ${remote}`)
    }
    if (action.pushRemote !== undefined) {
      const movedBranches = action.flow === 'feature' ? [action.target] : [action.target, DEVELOP]
      for (const branch of movedBranches) {
        const preflight = await pushBranchPreflight(deps, root, action.pushRemote, branch)
        if (preflight !== null) return preflight
      }
    }
  }

  const clean = await worktreeClean(deps, root)
  if (!clean.ok) return clean
  if (!clean.clean) return fail('local-changes-block', 'the work tree has uncommitted changes; commit or stash them first')

  const start = await currentBranch(deps, root)
  if (!start.ok) return start
  if (start.name === null) return fail('no-branch', 'detached HEAD: a flow finish needs the checked-out flow branch')
  const startOid = await headOid(deps, root)
  if (!startOid.ok) return startOid
  if (startOid.oid === null) return fail('no-branch', 'the checkout has no commit to move from')
  const targetOid = await raw(deps, root, ['git', 'rev-parse', '--verify', '--end-of-options', `refs/heads/${action.target}`], 'flow-target-oid')
  if (!targetOid.ok) return targetOid
  if (targetOid.exitCode !== 0) return fail('not-found', `target branch not found: ${action.target}`)

  // The sequence switches to these branches as it runs, so another checkout
  // already holding one would only be discovered at that step — for a
  // release / hotfix after the main line had already moved — which is why it
  // is proved before the first checkout instead.
  const needed: string[] = []
  if (!resumeIntegrated) needed.push(action.branch)
  needed.push(action.target)
  if (action.flow !== 'feature') needed.push(DEVELOP)
  // A resumed chained release is checked out (not created) late in the
  // sequence, after the landing branch has already moved.
  if (resumeStartRelease) needed.push(startRelease)
  const occupied = await foreignCheckoutOf(deps, root, needed)
  if (occupied !== null) return fail('flow-checkout-conflict', `${occupied.branch} (${occupied.path})`)

  if (resumeIntegrated) {
    const onTarget = await checkout(deps, root, action.target)
    if (onTarget !== null) return partial(onTarget)
  } else {
    const moved = await checkout(deps, root, action.branch)
    if (moved !== null) return moved

    const integrated = await integrate(deps, root, {
      branch: action.branch,
      target: action.target,
      strategy: action.strategy,
      message,
      targetOid: targetOid.stdout.trim(),
      startBranch: start.name,
      startHead: startOid.oid,
    })
    if (integrated !== null) return integrated
  }

  // From here the target branch holds the integration. Every remaining failure
  // is reported as partial instead of pretending the checkout is untouched.
  const tagOn = async (): Promise<Failure | null> => {
    if (tag === '' || resumeIntegrated) return null
    const created = await git(deps, root, ['git', 'tag', '-a', '-m', `${action.flow} ${tag}`, '--end-of-options', tag, 'HEAD'], 'flow-tag')
    return created.ok ? null : partial(created)
  }

  if (action.flow === 'release' || action.flow === 'hotfix') {
    // The tag belongs to the main-line merge, so it is created before the
    // back-merge into develop.
    const tagged = await tagOn()
    if (tagged !== null) return tagged
    // A release / hotfix moves two long-lived branches: the convention merges
    // the main line back into develop as well, so develop contains the tagged
    // commit (a release) and the fix (a hotfix).
    const toDevelop = await checkout(deps, root, DEVELOP)
    if (toDevelop !== null) return partial(toDevelop)
    const alreadyBackMerged = resumeIntegrated
      ? await isAncestor(deps, root, `refs/heads/${action.target}`, `refs/heads/${DEVELOP}`, 'flow-back-merge-state')
      : null
    if (alreadyBackMerged !== null && !alreadyBackMerged.ok) return partial(alreadyBackMerged)
    const merged = alreadyBackMerged !== null && alreadyBackMerged.ancestor
      ? null
      : await git(deps, root, ['git', 'merge', '--no-ff', '-m', message, '--end-of-options', `refs/heads/${action.target}`], 'flow-develop-merge')
    if (merged !== null && !merged.ok) {
      if (merged.error.code === 'conflict') {
        const aborted = await git(deps, root, ['git', 'merge', '--abort'], 'flow-develop-abort')
        if (!aborted.ok) {
          return partial(fail('merge-stuck', `develop back-merge could not be aborted: ${aborted.error.message ?? aborted.error.code}`))
        }
      }
      return partial(merged)
    }
  }

  let output = ''
  if (startRelease !== '') {
    // Create the chained release before publishing or deleting the finished
    // feature. A later push failure must leave the original flow branch as a
    // recovery point, while the new release can remain as an explicit result.
    if (resumeStartRelease) {
      const resumed = await checkout(deps, root, startRelease)
      if (resumed !== null) return partial(resumed)
    } else {
      const started = await git(deps, root, ['git', 'checkout', '-b', startRelease, DEVELOP, '--'], 'flow-release-start')
      if (!started.ok) return partial(started)
      output = started.stdout
    }
  }
  if (action.pushRemote !== undefined) {
    // Publish every long-lived branch the finish moved: a feature only
    // `develop`, a release / hotfix the main line, `develop`, and its tag.
    const branches = action.flow === 'feature' ? [action.target] : [action.target, DEVELOP]
    const refs = branches.map((name) => `refs/heads/${name}:refs/heads/${name}`)
    if (action.flow !== 'feature') refs.push(`refs/tags/${tag}:refs/tags/${tag}`)
    const pushed = await git(deps, root, ['git', 'push', action.pushRemote, ...refs], 'flow-push')
    if (!pushed.ok) return partial(pushed)
    output = pushed.stdout
  }
  if (action.releasePushRemote !== undefined && startRelease !== '') {
    // The chained release push is its own choice: `-u` also makes the new
    // branch track the remote, so a later finish can clean up its counterpart.
    // Publish it before deleting the finished flow branch so a later network
    // failure still leaves the original recovery point available.
    const pushed = await git(
      deps, root,
      ['git', 'push', '-u', action.releasePushRemote, `refs/heads/${startRelease}:refs/heads/${startRelease}`],
      'flow-release-push',
    )
    if (!pushed.ok) return partial(pushed)
    output = pushed.stdout
  }
  if (upstream !== null && upstream.upstream !== null && expectedRemoteOid !== null) {
    const currentRemoteOid = await remoteBranchOid(deps, root, upstream.upstream.remote, upstream.upstream.branch)
    if (!currentRemoteOid.ok) return partial(currentRemoteOid)
    if (currentRemoteOid.oid !== expectedRemoteOid) {
      return partial(fail('upstream-changed', `remote upstream changed: ${upstream.upstream.remote}/${upstream.upstream.branch}`))
    }
    const removed = await git(
      deps, root,
      ['git', 'push', `--force-with-lease=refs/heads/${upstream.upstream.branch}:${expectedRemoteOid}`, '--delete', upstream.upstream.remote, `refs/heads/${upstream.upstream.branch}`],
      'flow-remote-delete',
    )
    if (!removed.ok) return partial(removed)
    output = removed.stdout
  }
  if (deleteBranch) {
    const removed = await git(deps, root, ['git', 'branch', forceDelete ? '-D' : '-d', '--end-of-options', action.branch], 'flow-branch-delete')
    if (removed.ok) {
      output = removed.stdout
    } else if (forceDelete) {
      return partial(removed)
    } else {
      // `-d` also refuses a branch that is not merged into its upstream, which
      // says nothing about this finish: the upstream may simply be behind,
      // because the cleanup either keeps it or deletes it after this step.
      // Force the delete only after proving HEAD contains the branch tip, so
      // no commit can be lost; otherwise git's safe refusal stands.
      const mergedIntoHead = await isAncestor(
        deps, root, `refs/heads/${action.branch}`, 'HEAD', 'flow-branch-merged',
      )
      if (!mergedIntoHead.ok) return partial(mergedIntoHead)
      if (!mergedIntoHead.ancestor) return partial(removed)
      const forced = await git(deps, root, ['git', 'branch', '-D', '--end-of-options', action.branch], 'flow-branch-delete-forced')
      if (!forced.ok) return partial(forced)
      output = forced.stdout
    }
  }
  return snapshotResult(deps, config, request, output.trim(), 'flow-partial')
}

/** `flow-integrate`: merge `develop` into the checked-out feature branch. */
async function integrateFlow(
  deps: SnapshotDeps, config: GitPanelConfig, request: GitActionRequest, action: Extract<GitAction, { kind: 'flow-integrate' }>, root: string,
): Promise<GitActionResult> {
  if (action.develop !== DEVELOP) return fail('invalid-name', `flow integration only accepts ${DEVELOP}`)
  const develop = await hasRef(deps, root, `refs/heads/${DEVELOP}`)
  if (!develop.ok) return develop
  if (!develop.exists) return fail('not-found', `develop branch not found: ${DEVELOP}`)
  const current = await currentBranch(deps, root)
  if (!current.ok) return current
  if (current.name === null) return fail('no-branch', 'detached HEAD: integration needs the checked-out feature branch')
  if (!current.name.startsWith(FLOW_PREFIX.feature) || current.name.length === FLOW_PREFIX.feature.length) {
    return fail('invalid-name', 'integration only applies on a feature branch')
  }
  const merged = await git(deps, root, ['git', 'merge', '--end-of-options', action.develop], 'flow-integrate')
  if (merged.ok) return snapshotResult(deps, config, request, merged.stdout, 'flow-partial')
  if (merged.error.code === 'conflict') {
    // Same contract as a branch merge: the panel has no conflict UI, so the
    // merge is aborted instead of parking the shared work tree mid-merge.
    const aborted = await git(deps, root, ['git', 'merge', '--abort'], 'flow-integrate-abort')
    return aborted.ok
      ? fail('merge-conflict', merged.error.message)
      : fail('merge-stuck', merged.error.message)
  }
  return merged
}

/** Execute one Git Flow action, returning the fresh snapshot on success. */
export async function runFlowAction(
  deps: SnapshotDeps,
  config: GitPanelConfig,
  request: GitActionRequest,
): Promise<GitActionResult> {
  const action = request.action
  if (!isFlowAction(action)) return fail('invalid-name', `not a flow action: ${action.kind}`)
  const workspace = await resolveWorkspace(deps, request.sessionId, request.repo, config.codeWorkspace)
  if (!workspace.ok) return { ok: false, error: mapWorkspaceFailure(workspace.failure) }
  const root = workspace.root
  const lockKey = await gitCommonDir(deps, root) ?? root
  if (flowLocks.has(lockKey)) return fail('operation-in-progress', 'another Git Flow operation is already running in this repository')
  flowLocks.add(lockKey)
  try {
    if (action.kind === 'flow-start') return await startFlow(deps, config, request, action, root)
    if (action.kind === 'flow-finish') return await finishFlow(deps, config, request, action, root)
    return await integrateFlow(deps, config, request, action, root)
  } finally {
    flowLocks.delete(lockKey)
  }
}
