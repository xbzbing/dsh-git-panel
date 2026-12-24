/**
 * Git Flow checkouts in a session that can reach more than one repository.
 *
 * A worktree start puts the branch under *its* repository's
 * `.agents/worktrees/<branch>`, so a repository the session did not start in —
 * a nested one, or a root a `.code-workspace` file certifies — needs two
 * things the cwd-scoped probes never provided: the row has to be listed under
 * that repository, and the selector has to resolve back to it (ADR-0035).
 *
 * The tests build both layouts for real, run the production action, and check
 * the list and the door agree — a row that says selectable must reach git, and
 * a path no repository owns must stay refused.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './_tmp-ceiling.mjs'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CONFIG, listSessionRepos, normalizeConfig, resolveWorkspace, runFlowAction, snapshotForSession } from '../../lib/host/index.js'
import { createFsDeps } from '../../lib/host/fs-deps.js'
import { canAddressCheckout } from '../../lib/host/core.js'
import { gitRunner, runGit } from './_git-fixture.mjs'
import { linkOrSkip } from './_fs-helpers.mjs'
import { flowRepoContext } from '../../lib/testkit.mjs'

const SID = 'multi-repo'

/** Production shape: every cache the host wires up (`index.ts`) is present, so a
 * test that lists and then resolves goes through the same windows a click does.
 * Callers that need one identity across requests keep the object. */
function depsAt(dir, runner = gitRunner()) {
  return {
    run: runner,
    fs: createFsDeps(),
    sessions: { liveCwd: () => dir, persistedMeta: async () => undefined },
    worktreeCache: new Map(),
    rootNegCache: new Map(),
    codeWorkspaceCache: new Map(),
  }
}

/** A repository on `main` with one commit, at `dir` (created when missing). */
async function repoAt(dir) {
  mkdirSync(dir, { recursive: true })
  await runGit(dir, ['init', '-q', '-b', 'main'])
  await runGit(dir, ['config', 'user.email', 't@t.co'])
  await runGit(dir, ['config', 'user.name', 'Tester'])
  await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
  return dir
}

function rowsOf(list) {
  return list.ok ? list.value.repos : []
}

async function listAt(dir, config, limit) {
  return await listSessionRepos(depsAt(dir), SID, true, limit, config.codeWorkspace)
}

test('a flow worktree of a nested repository is listed under it and can be chosen', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'gp-multi-nested-'))
  try {
    const a = realpathSync.native(await repoAt(join(cwd, 'repo-a')))
    await repoAt(join(cwd, 'repo-b'))
    const config = normalizeConfig({})

    const before = await listAt(cwd, config)
    assert.deepEqual(rowsOf(before).map((row) => row.path), ['repo-a', 'repo-b'], 'no family rows before one exists')

    const started = await runFlowAction(depsAt(cwd), config, {
      sessionId: SID,
      repo: 'repo-a',
      action: { kind: 'flow-start', flow: 'feature', branch: 'feature/login', base: 'main', worktree: true },
    })
    assert.equal(started.ok, true, JSON.stringify(started))
    assert.equal(started.createdCheckout?.selector, 'repo-a/.agents/worktrees/feature/login',
      'the action names the checkout as the selector the list uses')
    assert.equal(started.createdCheckout?.branch, 'feature/login')
    assert.equal(started.snapshot.branch, 'main', 'the checkout the request came from does not move')

    const after = await listAt(cwd, config)
    const row = rowsOf(after).find((entry) => entry.path === 'repo-a/.agents/worktrees/feature/login')
    assert.ok(row, 'the new checkout is a row: ' + JSON.stringify(rowsOf(after).map((entry) => entry.path)))
    assert.equal(row.role, 'linked')
    assert.equal(row.branch, 'feature/login')
    assert.equal(row.anchorPath, 'repo-a', 'the row names the repository it belongs to')
    assert.equal(row.primaryRoot, a, 'a further start lands under the same primary checkout')
    assert.equal(row.disabled, undefined)

    // The list and the door agree. `repoDirFor` reaches it because the checkout
    // is inside the cwd; the row says selectable, so this must not fail.
    const resolved = await resolveWorkspace(depsAt(cwd), SID, row.path, 'off')
    assert.equal(resolved.ok, true, JSON.stringify(resolved))
    const sample = await snapshotForSession(depsAt(cwd), config, SID, { repo: row.path })
    assert.equal(sample.ok, true)
    assert.equal(sample.value.checkoutRole, 'linked')

    // A second repository's family stays its own.
    const second = await runFlowAction(depsAt(cwd), config, {
      sessionId: SID,
      repo: 'repo-b',
      action: { kind: 'flow-start', flow: 'feature', branch: 'feature/report', base: 'main', worktree: true },
    })
    assert.equal(second.ok, true, JSON.stringify(second))
    assert.equal(second.createdCheckout?.selector, 'repo-b/.agents/worktrees/feature/report')
    const both = rowsOf(await listAt(cwd, config))
    const login = both.find((entry) => entry.path === 'repo-a/.agents/worktrees/feature/login')
    const report = both.find((entry) => entry.path === 'repo-b/.agents/worktrees/feature/report')
    assert.equal(login?.anchorPath, 'repo-a')
    assert.equal(report?.anchorPath, 'repo-b')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('a flow worktree of an external root is reachable while the workspace file names it', async () => {
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-external-'))
  try {
    const cwd = join(base, 'ws')
    mkdirSync(cwd, { recursive: true })
    const project = realpathSync.native(await repoAt(join(base, 'projects', 'proj-a')))
    writeFileSync(join(cwd, 'dev.code-workspace'), JSON.stringify({ folders: [{ path: '../projects/proj-a' }] }))
    const on = normalizeConfig({ codeWorkspace: 'auto' })

    const started = await runFlowAction(depsAt(cwd), on, {
      sessionId: SID,
      repo: '../projects/proj-a',
      action: { kind: 'flow-start', flow: 'feature', branch: 'feature/api', base: 'main', worktree: true },
    })
    assert.equal(started.ok, true, JSON.stringify(started))
    assert.equal(started.createdCheckout?.selector, '../projects/proj-a/.agents/worktrees/feature/api',
      'the pool sits under the external repository, outside the cwd')

    const after = await listAt(cwd, on)
    const row = rowsOf(after).find((entry) => entry.path === '../projects/proj-a/.agents/worktrees/feature/api')
    assert.ok(row, 'the external family is listed: ' + JSON.stringify(rowsOf(after).map((entry) => entry.path)))
    assert.equal(row.anchorPath, '../projects/proj-a')
    assert.equal(row.primaryRoot, project)
    assert.equal(row.role, 'linked')

    // The third door admits it: the anchor is certified by the workspace file,
    // and the checkout proves it belongs to that anchor.
    const resolved = await resolveWorkspace(depsAt(cwd), SID, row.path, 'auto')
    assert.equal(resolved.ok, true, JSON.stringify(resolved))
    const sample = await snapshotForSession(depsAt(cwd), on, SID, { repo: row.path })
    assert.equal(sample.ok, true)
    assert.equal(sample.value.branch, 'feature/api')

    // Turning the setting off withdraws the anchor and its family together: the
    // checkout is still on disk, but nothing names it any more.
    const off = normalizeConfig({ codeWorkspace: 'off' })
    const hidden = rowsOf(await listAt(cwd, off))
    assert.equal(hidden.some((entry) => entry.path === row.path), false, 'no family row without the certification')
    const refused = await resolveWorkspace(depsAt(cwd), SID, row.path, 'off')
    assert.equal(refused.ok, false)
    assert.equal(refused.failure.error.code, 'invalid-repo')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('an external repository the workspace file does not name keeps its checkouts refused', async () => {
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-unlisted-'))
  try {
    const cwd = join(base, 'ws')
    mkdirSync(cwd, { recursive: true })
    const named = await repoAt(join(base, 'projects', 'named'))
    const other = realpathSync.native(await repoAt(join(base, 'projects', 'other')))
    writeFileSync(join(cwd, 'dev.code-workspace'), JSON.stringify({ folders: [{ path: '../projects/named' }] }))
    await runGit(other, ['worktree', 'add', '-q', '-b', 'feature/secret', join(other, '.agents', 'worktrees', 'feature', 'secret')])
    const config = normalizeConfig({ codeWorkspace: 'auto' })

    const rows = rowsOf(await listAt(cwd, config))
    assert.equal(rows.some((entry) => entry.root === other), false, 'the unlisted repository is not a row either')
    const refused = await resolveWorkspace(depsAt(cwd), SID, '../projects/other/.agents/worktrees/feature/secret', 'auto')
    assert.equal(refused.ok, false, 'a pool under a repository nobody named is still outside the allow-list')
    assert.equal(refused.failure.error.code, 'invalid-repo')

    // The named one proves the difference is the certification, not the layout.
    await runGit(named, ['worktree', 'add', '-q', '-b', 'feature/ok', join(named, '.agents', 'worktrees', 'feature', 'ok')])
    const admitted = await resolveWorkspace(depsAt(cwd), SID, '../projects/named/.agents/worktrees/feature/ok', 'auto')
    assert.equal(admitted.ok, true, JSON.stringify(admitted))
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a nested family that cannot be read marks the list incomplete instead of dropping it', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'gp-multi-failed-'))
  try {
    await repoAt(join(cwd, 'repo-a'))
    const broken = realpathSync.native(await repoAt(join(cwd, 'repo-b')))
    await runGit(broken, ['worktree', 'add', '-q', '-b', 'feature/x', join(broken, '.agents', 'worktrees', 'feature', 'x')])
    const config = normalizeConfig({})
    const base = gitRunner()
    let failFamily = true
    const deps = {
      ...depsAt(cwd, {
        run: async (argv, options) => {
          if (failFamily && argv[1] === 'worktree' && argv[2] === 'list' && options.cwd === broken) {
            return { exitCode: null, stdout: '', stderr: '', cancelled: false, timedOut: true }
          }
          return base.run(argv, options)
        },
      }),
    }
    const listed = await listSessionRepos(deps, SID, true, undefined, config.codeWorkspace)
    assert.equal(listed.ok, true)
    assert.equal(listed.value.worktrees, 'failed', 'a family nobody managed to read is unknown, not absent')
    assert.equal(listed.value.repos.some((entry) => entry.path === 'repo-b/.agents/worktrees/feature/x'), false)
    assert.equal(listed.value.repos.some((entry) => entry.path === 'repo-b'), true, 'the repository row stays')
    assert.equal(listed.value.repos.some((entry) => entry.path === 'repo-a'), true, 'the healthy repository stays too')
    failFamily = false
    const retried = await listSessionRepos(deps, SID, true, undefined, config.codeWorkspace)
    assert.equal(retried.ok, true)
    assert.equal(retried.value.worktrees, 'ok', 'a retry can recover with the same shared caches')
    const recovered = retried.value.repos.find((entry) => entry.path === 'repo-b/.agents/worktrees/feature/x')
    assert.ok(recovered, 'the recovered family appears')
    assert.equal(recovered.disabled, undefined)
    const resolved = await resolveWorkspace(deps, SID, recovered.path, config.codeWorkspace)
    assert.equal(resolved.ok, true, JSON.stringify(resolved))
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

/**
 * The list is the door's advertisement: every row it calls selectable must
 * resolve, and every row it marks unchoosable must be refused. Two rules that
 * only agree for the layouts someone happened to try is how issue #162 started.
 */
async function assertListAndDoorAgree(cwd, config) {
  // One deps face: the list warms the certification windows the user's click
  // then reads, which is exactly where "row says yes, door says no" lived.
  const deps = depsAt(cwd)
  const listed = await listSessionRepos(deps, SID, true, undefined, config.codeWorkspace)
  const rows = rowsOf(listed)
  assert.ok(rows.length > 0, 'the list is not empty')
  for (const row of rows) {
    // `outside` is a row with no relative selector (another Windows drive): the
    // door is never asked, so there is nothing to compare.
    if (row.disabled === 'outside') continue
    const resolved = await resolveWorkspace(deps, SID, row.path, config.codeWorkspace)
    const where = JSON.stringify(row.path) + ' disabled=' + String(row.disabled)
    if (row.disabled === undefined) assert.equal(resolved.ok, true, 'the list says selectable: ' + where)
    else assert.equal(resolved.ok, false, 'the list says ' + row.disabled + ': ' + where)
  }
  return rows
}

test('a checkout a nested repository put outside the cwd is listed as unchoosable', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'gp-multi-nested-escape-'))
  try {
    const repo = await repoAt(join(cwd, 'repo-a'))
    await runGit(repo, ['worktree', 'add', '-q', '-b', 'feature/inside', join(repo, '.agents', 'worktrees', 'feature', 'inside')])
    // A checkout of the same repository, created by hand beside the cwd: the
    // repository owns it, but containing `repo-a` is not authority over a
    // directory tree outside the cwd, so the door must not admit it.
    await runGit(repo, ['worktree', 'add', '-q', '--detach', join(cwd, '..', 'gp-far-' + process.pid)])
    const config = normalizeConfig({})
    const rows = await assertListAndDoorAgree(cwd, config)
    const inside = rows.find((row) => row.path === 'repo-a/.agents/worktrees/feature/inside')
    assert.equal(inside?.disabled, undefined, 'a checkout inside the cwd stays selectable')
    const escape = rows.find((row) => row.path.endsWith('gp-far-' + process.pid))
    assert.equal(escape?.disabled, 'uncertified', 'the outside one says why it cannot be chosen')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
    rmSync(join(cwd, '..', 'gp-far-' + process.pid), { recursive: true, force: true })
  }
})

test('a worktree start that also publishes still reports the checkout it created', async () => {
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-push-'))
  try {
    const cwd = join(base, 'ws')
    mkdirSync(cwd, { recursive: true })
    const repo = await repoAt(join(cwd, 'repo-a'))
    const bare = await repoAt(join(base, 'origin.git'))
    // `git init --bare` is what a remote is; this fixture only needs it to
    // accept the ref, so the repository keeps its own work tree for the test.
    await runGit(bare, ['config', 'uploadpack.denyNonFastForwards', 'false'])
    await runGit(repo, ['remote', 'add', 'origin', bare])
    const config = normalizeConfig({})
    const started = await runFlowAction(depsAt(cwd), config, {
      sessionId: SID,
      repo: 'repo-a',
      action: {
        kind: 'flow-start', flow: 'feature', branch: 'feature/pushed', base: 'main',
        worktree: true, pushRemote: 'origin',
      },
    })
    assert.equal(started.ok, true, JSON.stringify(started))
    // The publish path used to return before the checkout was described, so the
    // dialog's push checkbox — on by default — silently dropped the landing.
    assert.equal(started.createdCheckout?.selector, 'repo-a/.agents/worktrees/feature/pushed')
    assert.equal(started.createdCheckout?.branch, 'feature/pushed')
    await assertListAndDoorAgree(cwd, config)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a worktree start refuses a pool this session could never list again', async () => {
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-unreachable-'))
  try {
    const cwd = join(base, 'ws')
    mkdirSync(cwd, { recursive: true })
    // The anchor inside the cwd is itself a linked worktree of a repository
    // outside it: the pool would live under that primary, where no row of this
    // session reaches, so the start must refuse instead of creating a checkout
    // nobody can select.
    const main = realpathSync.native(await repoAt(join(base, 'main-a')))
    await runGit(main, ['worktree', 'add', '-q', '-b', 'topic', join(cwd, 'repo-a')])
    const config = normalizeConfig({})
    const started = await runFlowAction(depsAt(cwd), config, {
      sessionId: SID,
      repo: 'repo-a',
      action: { kind: 'flow-start', flow: 'feature', branch: 'feature/x', base: 'topic', worktree: true },
    })
    assert.equal(started.ok, false, JSON.stringify(started))
    assert.equal(started.error.code, 'flow-worktree-unreachable')
    // The message is the primary the session cannot list: the dialog names it,
    // which is what tells the user where to open the session instead.
    assert.match(started.error.message ?? '', /main-a$/)
    // Nothing was written: no branch, no checkout, and the `develop` a first
    // feature start would have created is rolled back.
    const branchMissing = await runGit(main, ['rev-parse', '--verify', '--quiet', 'refs/heads/feature/x']).then(() => false, () => true)
    assert.equal(branchMissing, true, 'no branch was created')
    const developMissing = await runGit(main, ['rev-parse', '--verify', '--quiet', 'refs/heads/develop']).then(() => false, () => true)
    assert.equal(developMissing, true, 'the develop this start created was rolled back')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

/**
 * The pool is a write target, so a symlink at `.agents` or `.agents/worktrees`
 * decides where both the checkout and its self-ignoring file land. These cases
 * are anchored on a repository the session did not start in, where the pool
 * belongs to that repository's primary checkout — the layout that made issue
 * #162 visible.
 */
test('a pool symlinked inside its own repository still lists what it creates', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'gp-multi-link-in-'))
  try {
    const a = realpathSync.native(await repoAt(join(cwd, 'repo-a')))
    await repoAt(join(cwd, 'repo-b'))
    // A pool that resolves inside the same repository is legal: the checkout
    // lands at the real directory, and git records that path.
    mkdirSync(join(a, 'shared', 'wt'), { recursive: true })
    mkdirSync(join(a, '.agents'), { recursive: true })
    if (!linkOrSkip(t, join(a, 'shared', 'wt'), join(a, '.agents', 'worktrees'), 'dir')) return
    const config = normalizeConfig({})

    const started = await runFlowAction(depsAt(cwd), config, {
      sessionId: SID,
      repo: 'repo-a',
      action: { kind: 'flow-start', flow: 'feature', branch: 'feature/login', base: 'main', worktree: true },
    })
    assert.equal(started.ok, true, JSON.stringify(started))
    const rows = rowsOf(await listAt(cwd, config))
    const row = rows.find((entry) => entry.anchorPath === 'repo-a' && entry.branch === 'feature/login')
    assert.ok(row, 'the checkout is a row: ' + JSON.stringify(rows.map((entry) => entry.path)))
    assert.equal(row.path, 'repo-a/shared/wt/feature/login', 'the row is spelled from the real directory')
    // The announcement has to match that row: the switcher selects by selector,
    // and the pool spelling through the symlink is not what the list carries.
    assert.equal(started.createdCheckout?.selector, row.path)
    await assertListAndDoorAgree(cwd, config)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('a pool symlinked outside its repository is refused before anything is written', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-link-out-'))
  try {
    const cwd = join(base, 'ws')
    mkdirSync(cwd, { recursive: true })
    const repo = await repoAt(join(cwd, 'repo-a'))
    const outside = join(base, 'outside')
    mkdirSync(outside)
    mkdirSync(join(repo, '.agents'))
    if (!linkOrSkip(t, outside, join(repo, '.agents', 'worktrees'), 'dir')) return
    const config = normalizeConfig({})

    const started = await runFlowAction(depsAt(cwd), config, {
      sessionId: SID,
      repo: 'repo-a',
      action: { kind: 'flow-start', flow: 'feature', branch: 'feature/login', base: 'main', worktree: true },
    })
    assert.equal(started.ok, false, JSON.stringify(started))
    assert.equal(started.error.code, 'invalid-path')
    assert.deepEqual(readdirSync(outside), [], 'neither the checkout nor `.gitignore` lands outside')
    const branchMissing = await runGit(repo, ['rev-parse', '--verify', '--quiet', 'refs/heads/feature/login']).then(() => false, () => true)
    assert.equal(branchMissing, true, 'no branch is left behind')
    const developMissing = await runGit(repo, ['rev-parse', '--verify', '--quiet', 'refs/heads/develop']).then(() => false, () => true)
    assert.equal(developMissing, true, 'the develop this start created was rolled back')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a pool symlinked into another repository is refused as well', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'gp-multi-link-sibling-'))
  try {
    const a = await repoAt(join(cwd, 'repo-a'))
    const b = realpathSync.native(await repoAt(join(cwd, 'repo-b')))
    // Inside the cwd, but not inside the repository that owns the pool: the
    // checkout would land in another repository's tree, where its `.git` no
    // longer points back at `repo-a`'s records.
    mkdirSync(join(b, 'shared'), { recursive: true })
    mkdirSync(join(a, '.agents'), { recursive: true })
    if (!linkOrSkip(t, join(b, 'shared'), join(a, '.agents', 'worktrees'), 'dir')) return
    const config = normalizeConfig({})

    const started = await runFlowAction(depsAt(cwd), config, {
      sessionId: SID,
      repo: 'repo-a',
      action: { kind: 'flow-start', flow: 'feature', branch: 'feature/login', base: 'main', worktree: true },
    })
    assert.equal(started.ok, false, JSON.stringify(started))
    assert.equal(started.error.code, 'invalid-path')
    assert.deepEqual(readdirSync(join(b, 'shared')), [], 'the sibling repository stays untouched')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('a certified checkout stays selectable when a nested anchor listed it first', async () => {
  // The same repository can be reached two ways: `repo-a` sits inside the cwd
  // (a nested anchor), and its checkout created beside the cwd is named by the
  // workspace file (an external anchor). Anchors are emitted workspace → nested
  // → external, so the nested family lists that outside checkout first — and a
  // nested anchor cannot certify its escapes. The external anchor can, and the
  // list must let the selectable answer win: a grey row the door admits is the
  // one disagreement this feature exists to remove.
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-upgrade-'))
  try {
    const cwd = join(base, 'ws')
    mkdirSync(cwd, { recursive: true })
    const repo = await repoAt(join(cwd, 'repo-a'))
    // The pool is what makes a non-cwd anchor's family probed at all: without it
    // the nested anchor contributes no rows and the conflict never arises.
    mkdirSync(join(repo, '.agents', 'worktrees'), { recursive: true })
    const outside = join(base, 'outside-wt')
    await runGit(repo, ['worktree', 'add', '-q', '-b', 'feature/outside', outside])
    writeFileSync(join(cwd, 'dev.code-workspace'), JSON.stringify({ folders: [{ path: '../outside-wt' }] }))
    const config = normalizeConfig({ codeWorkspace: 'auto' })

    const rows = await assertListAndDoorAgree(cwd, config)
    const row = rows.find((entry) => entry.path === '../outside-wt')
    assert.ok(row, 'the checkout is a row: ' + JSON.stringify(rows.map((entry) => entry.path)))
    assert.equal(row.disabled, undefined, 'the certifying anchor makes it selectable, whatever listed it first')
    assert.equal(row.kind, 'external', 'the row is the certified root, not the nested family escape')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a refused worktree start writes nothing, even when the base is not in HEAD', async () => {
  // The refusal paths run before the first write: a `develop` created and then
  // "rolled back" with `git branch -d` survives whenever the checkout the start
  // came from does not contain the base's tip (`-d` refuses that), and the
  // request would leave the repository changed behind a reported failure.
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-refuse-clean-'))
  try {
    const cwd = join(base, 'ws')
    mkdirSync(cwd, { recursive: true })
    const main = realpathSync.native(await repoAt(join(base, 'main-a')))
    // Diverge the checkout the session sits on from `main`: `develop` is cut
    // from `main`, so it is not an ancestor of the checkout's HEAD.
    await runGit(main, ['branch', 'dev'])
    await runGit(main, ['checkout', '-q', 'dev'])
    await runGit(main, ['commit', '--allow-empty', '-qm', 'dev work'])
    await runGit(main, ['checkout', '-q', 'main'])
    await runGit(main, ['commit', '--allow-empty', '-qm', 'main work'])
    await runGit(main, ['worktree', 'add', '-q', '--', join(cwd, 'repo-a'), 'dev'])
    const config = normalizeConfig({})

    const started = await runFlowAction(depsAt(cwd), config, {
      sessionId: SID,
      repo: 'repo-a',
      action: { kind: 'flow-start', flow: 'feature', branch: 'feature/x', base: 'main', worktree: true },
    })
    assert.equal(started.ok, false, JSON.stringify(started))
    assert.equal(started.error.code, 'flow-worktree-unreachable')
    assert.equal(started.error.message, main, 'the message is the primary the session cannot list')
    for (const ref of ['refs/heads/develop', 'refs/heads/feature/x']) {
      const exists = await runGit(main, ['rev-parse', '--verify', '--quiet', ref]).then(() => true, () => false)
      assert.equal(exists, false, `nothing was written: ${ref}`)
    }
    assert.equal(existsSync(join(main, '.agents', 'worktrees')), false, 'and no pool was created either')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('removing a folder from the workspace file withdraws its family at once', async () => {
  // The external half is cached for a window, and its key is the setting string
  // — which cannot see an edit to the file that string names. Reusing the entry
  // after the folder was removed kept admitting that repository's whole family
  // (checkouts the allow-list never named) until the window closed, while the
  // list had already stopped showing it.
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-revoke-'))
  try {
    const cwd = join(base, 'ws')
    mkdirSync(cwd, { recursive: true })
    const ext = realpathSync.native(await repoAt(join(base, 'projects', 'ext')))
    mkdirSync(join(ext, '.agents', 'worktrees'), { recursive: true })
    await runGit(ext, ['worktree', 'add', '-q', '-b', 'feature/topic', join(ext, '.agents', 'worktrees', 'feature', 'topic')])
    writeFileSync(join(cwd, 'dev.code-workspace'), JSON.stringify({ folders: [{ path: '../projects/ext' }] }))
    const config = normalizeConfig({ codeWorkspace: 'auto' })
    // One deps face for the whole test: the caches are the point.
    const deps = { ...depsAt(cwd), worktreeCache: new Map(), rootNegCache: new Map() }
    const checkout = '../projects/ext/.agents/worktrees/feature/topic'
    assert.equal((await resolveWorkspace(deps, SID, checkout, 'auto')).ok, true, 'warm the window')

    // The user removes the folder. The list re-reads the file immediately, so
    // the door must follow it rather than its own cached family.
    const other = join(cwd, 'other.code-workspace')
    writeFileSync(join(cwd, 'dev.code-workspace'), JSON.stringify({ folders: [] }))
    rmSync(other, { force: true })
    const rows = rowsOf(await listSessionRepos(deps, SID, true, undefined, 'auto'))
    assert.equal(rows.some((entry) => entry.path === checkout), false, 'the row is gone from the list')
    const refused = await resolveWorkspace(deps, SID, checkout, 'auto')
    assert.equal(refused.ok, false, 'and the door refuses it in the same window: ' + JSON.stringify(refused))
    assert.equal(refused.failure.error.code, 'invalid-repo')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a refusal does not hide an outward checkout created right after it', async () => {
  // A refusal is remembered for a window so a stale row is not re-resolved on
  // every click. Outward selectors cannot use that: the list re-reads records
  // and the workspace file on every request, so a row that appeared after the
  // refusal would be selectable while the door still answered "no".
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-neg-'))
  try {
    // The session sits in the repository itself, so its own family is certified
    // by the session's own door; the checkout lands beside the cwd.
    const cwd = realpathSync.native(await repoAt(join(base, 'repo-a')))
    const deps = { ...depsAt(cwd), worktreeCache: new Map(), rootNegCache: new Map() }
    const selector = '../floating-wt'
    assert.equal((await resolveWorkspace(deps, SID, selector)).ok, false, 'refused before it exists')
    await runGit(cwd, ['worktree', 'add', '-q', '-b', 'feature/float', join(base, 'floating-wt')])

    const rows = rowsOf(await listSessionRepos(deps, SID, true))
    const row = rows.find((entry) => entry.path === selector)
    assert.ok(row, 'the new checkout is a row: ' + JSON.stringify(rows.map((entry) => entry.path)))
    assert.equal(row.disabled, undefined, 'and the list calls it selectable')
    const resolved = await resolveWorkspace(deps, SID, selector, 'off')
    assert.equal(resolved.ok, true, 'so the door must not answer from the earlier refusal: ' + JSON.stringify(resolved))
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a workspace root that is a linked worktree uses its primary checkout\'s pool', async () => {
  // The pool belongs to the repository's primary checkout. A `.code-workspace`
  // file may name a linked worktree instead, and gating the family probe on that
  // directory found no pool: the checkouts the repository already had in its
  // primary pool were invisible, and a `worktree` start into the same repository
  // was refused as unreachable.
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-primary-pool-'))
  try {
    const cwd = join(base, 'ws')
    mkdirSync(cwd, { recursive: true })
    const repo = realpathSync.native(await repoAt(join(base, 'main-a')))
    mkdirSync(join(repo, '.agents', 'worktrees'), { recursive: true })
    await runGit(repo, ['worktree', 'add', '-q', '-b', 'feature/done', join(repo, '.agents', 'worktrees', 'feature', 'done')])
    const linked = join(base, 'main-a-wt')
    await runGit(repo, ['worktree', 'add', '-q', '-b', 'topic', linked])
    writeFileSync(join(cwd, 'dev.code-workspace'), JSON.stringify({ folders: [{ path: '../main-a-wt' }] }))
    const config = normalizeConfig({ codeWorkspace: 'auto' })

    const rows = rowsOf(await listAt(cwd, config))
    const done = rows.find((entry) => entry.path === '../main-a/.agents/worktrees/feature/done')
    assert.ok(done, 'the primary pool\'s checkout is listed: ' + JSON.stringify(rows.map((entry) => entry.path)))
    assert.equal(done.disabled, undefined, 'and it is selectable')
    assert.equal(rows.find((entry) => entry.path === '../main-a-wt')?.primaryRoot, repo,
      'the linked root reports the primary the pool belongs to')

    const started = await runFlowAction(depsAt(cwd), config, {
      sessionId: SID,
      repo: '../main-a-wt',
      action: { kind: 'flow-start', flow: 'feature', branch: 'feature/next', base: 'main', worktree: true },
    })
    assert.equal(started.ok, true, JSON.stringify(started))
    assert.equal(started.createdCheckout?.selector, '../main-a/.agents/worktrees/feature/next')
    assert.equal(existsSync(join(repo, '.agents', 'worktrees', 'feature', 'next', '.git')), true,
      'the checkout landed in the primary pool')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('an incomplete worktree record is listed unchoosable, not promised', async () => {
  // `git worktree list` replays whatever the record says, and a record without
  // `commondir` (a truncated or hand-written one) still points back at the right
  // directory, so the `.git` identity check alone passes. git itself refuses to
  // resolve a work tree from it, and the list must answer the same.
  const cwd = mkdtempSync(join(tmpdir(), 'gp-multi-record-'))
  try {
    const repo = realpathSync.native(await repoAt(cwd))
    const outside = join(tmpdir(), 'gp-record-wt-' + process.pid)
    await runGit(repo, ['worktree', 'add', '-q', '-b', 'feature/half', outside])
    rmSync(join(repo, '.git', 'worktrees', 'gp-record-wt-' + process.pid, 'commondir'), { force: true })
    const config = normalizeConfig({})

    const rows = await assertListAndDoorAgree(cwd, config)
    const row = rows.find((entry) => entry.path.endsWith('gp-record-wt-' + process.pid))
    assert.ok(row, 'the record is still a row: ' + JSON.stringify(rows.map((entry) => entry.path)))
    assert.equal(row.disabled, 'uncertified', 'and it says why it cannot be chosen')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
    rmSync(join(tmpdir(), 'gp-record-wt-' + process.pid), { recursive: true, force: true })
  }
})

test('a start drops the certification window so the new checkout is selectable at once', async () => {
  // The door re-verifies what it cached, but it cannot know about a checkout this
  // request just created: the cache is dropped after a create (ADR-0037), so the
  // first click after a start finds the row instead of paying a refusal and a
  // second read. This pins the documented contract, which the fresh retry would
  // otherwise hide.
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-invalidate-'))
  try {
    const cwd = join(base, 'ws')
    mkdirSync(cwd, { recursive: true })
    const ext = realpathSync.native(await repoAt(join(base, 'projects', 'ext')))
    writeFileSync(join(cwd, 'dev.code-workspace'), JSON.stringify({ folders: [{ path: '../projects/ext' }] }))
    const config = normalizeConfig({ codeWorkspace: 'auto' })
    const deps = { ...depsAt(cwd), worktreeCache: new Map() }
    // Warm the certified door itself: a checkout inside the external repository's
    // pool, which is what the cache holds.
    mkdirSync(join(ext, '.agents', 'worktrees'), { recursive: true })
    await runGit(ext, ['worktree', 'add', '-q', '-b', 'topic', join(ext, '.agents', 'worktrees', 'topic')])
    assert.equal((await resolveWorkspace(deps, SID, '../projects/ext/.agents/worktrees/topic', 'auto')).ok, true,
      'warm the window')
    assert.ok(deps.worktreeCache.size > 0, 'and it is cached')

    const started = await runFlowAction(deps, config, {
      sessionId: SID,
      repo: '../projects/ext',
      action: { kind: 'flow-start', flow: 'feature', branch: 'feature/fresh', base: 'main', worktree: true },
    })
    assert.equal(started.ok, true, JSON.stringify(started))
    assert.equal(deps.worktreeCache.size, 0, 'the window is dropped, not patched')
    assert.equal((await resolveWorkspace(deps, SID, started.createdCheckout.selector, 'auto')).ok, true)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a certified linked anchor can create its primary pool for the first time', async () => {
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-first-pool-'))
  try {
    const cwd = join(base, 'ws')
    mkdirSync(cwd)
    const primary = realpathSync.native(await repoAt(join(base, 'main-a')))
    const linked = join(base, 'main-a-wt')
    await runGit(primary, ['worktree', 'add', '-q', '-b', 'topic', linked])
    writeFileSync(join(cwd, 'dev.code-workspace'), JSON.stringify({ folders: [{ path: '../main-a-wt' }] }))
    const config = normalizeConfig({ codeWorkspace: 'auto' })
    const deps = depsAt(cwd)
    assert.equal(existsSync(join(primary, '.agents', 'worktrees')), false, 'the first start must create the pool')
    // List before the first pool exists: the pool gate must not make the first
    // start fail because no worktree has ever been created below the primary.
    const before = await listSessionRepos(deps, SID, true, undefined, config.codeWorkspace)
    assert.equal(before.ok, true)
    assert.deepEqual(before.value.repos.map((row) => row.path), ['../main-a-wt'])

    const started = await runFlowAction(deps, config, {
      sessionId: SID, repo: '../main-a-wt',
      action: { kind: 'flow-start', flow: 'feature', branch: 'feature/first', base: 'main', worktree: true },
    })
    assert.equal(started.ok, true, JSON.stringify(started))
    assert.equal(started.createdCheckout?.selector, '../main-a/.agents/worktrees/feature/first')
    assert.equal(started.snapshot.branch, 'topic', 'the certified anchor keeps its checkout')
    const after = await listSessionRepos(deps, SID, true, undefined, config.codeWorkspace)
    const row = rowsOf(after).find((entry) => entry.path === started.createdCheckout.selector)
    assert.ok(row, 'the first created worktree is listed')
    assert.equal(row.anchorPath, '../main-a-wt')
    assert.equal(row.primaryRoot, primary)
    assert.equal(row.disabled, undefined)
    const resolved = await resolveWorkspace(deps, SID, row.path, config.codeWorkspace)
    assert.equal(resolved.ok, true, JSON.stringify(resolved))
    const sample = await snapshotForSession(deps, config, SID, { repo: row.path })
    assert.equal(sample.ok, true, JSON.stringify(sample))
    assert.equal(sample.value.branch, 'feature/first')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a certified linked anchor proves only its own primary, not arbitrary external paths', async () => {
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-primary-proof-'))
  try {
    const cwd = join(base, 'ws')
    mkdirSync(cwd)
    const primary = realpathSync.native(await repoAt(join(base, 'main-a')))
    const other = realpathSync.native(await repoAt(join(base, 'other', 'main-a')))
    await runGit(primary, ['worktree', 'add', '-q', '-b', 'topic', join(base, 'main-a-wt')])
    writeFileSync(join(cwd, 'dev.code-workspace'), JSON.stringify({ folders: [{ path: '../main-a-wt' }] }))
    const child = join(primary, 'plain-directory')
    mkdirSync(child)
    const deps = depsAt(cwd)
    assert.equal(await canAddressCheckout(deps, SID, cwd, 'auto', primary), true, 'the certified linked root proves its primary')
    assert.equal(await canAddressCheckout(deps, SID, cwd, 'auto', other), false, 'another repository with the same basename is not owned')
    assert.equal(await canAddressCheckout(deps, SID, cwd, 'auto', child), false, 'a subdirectory is not a primary checkout')
    assert.equal(await canAddressCheckout(deps, SID, cwd, 'off', primary), false, 'disabling certification withdraws that proof')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a certified linked anchor still refuses a primary pool symlinked outside its repository', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-primary-pool-escape-'))
  try {
    const cwd = join(base, 'ws')
    mkdirSync(cwd)
    const primary = realpathSync.native(await repoAt(join(base, 'main-a')))
    await runGit(primary, ['worktree', 'add', '-q', '-b', 'topic', join(base, 'main-a-wt')])
    writeFileSync(join(cwd, 'dev.code-workspace'), JSON.stringify({ folders: [{ path: '../main-a-wt' }] }))
    const outside = join(base, 'outside')
    mkdirSync(outside)
    if (!linkOrSkip(t, outside, join(primary, '.agents'), 'dir')) return
    const started = await runFlowAction(depsAt(cwd), normalizeConfig({ codeWorkspace: 'auto' }), {
      sessionId: SID, repo: '../main-a-wt',
      action: { kind: 'flow-start', flow: 'feature', branch: 'feature/escape', base: 'main', worktree: true },
    })
    assert.equal(started.ok, false, JSON.stringify(started))
    assert.equal(started.error.code, 'invalid-path', 'a reachable primary does not authorize an escaping pool')
    assert.deepEqual(readdirSync(outside), [], 'nothing is written outside the repository')
    for (const ref of ['refs/heads/develop', 'refs/heads/feature/escape']) {
      const exists = await runGit(primary, ['rev-parse', '--verify', '--quiet', ref]).then(() => true, () => false)
      assert.equal(exists, false, 'the refusal leaves no branch: ' + ref)
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

for (const nested of [false, true]) {
  test(`a worktree start clears a prior inward refusal (${nested ? 'nested repository' : 'session repository'})`, async () => {
    const base = mkdtempSync(join(tmpdir(), 'gp-multi-inward-neg-'))
    try {
      const cwd = nested ? base : realpathSync.native(await repoAt(base))
      if (nested) await repoAt(join(cwd, 'repo-a'))
      const repo = nested ? 'repo-a' : ''
      const selector = repo === '' ? '.agents/worktrees/feature/login' : `${repo}/.agents/worktrees/feature/login`
      const deps = depsAt(cwd)
      const config = normalizeConfig({})
      const refused = await resolveWorkspace(deps, SID, selector)
      assert.equal(refused.ok, false, 'the checkout does not yet exist')
      assert.equal(refused.failure.error.code, 'invalid-repo')
      assert.equal(deps.rootNegCache.size, 1, 'warm the inward negative cache with this selector')
      const refusedKey = [...deps.rootNegCache.keys()][0]

      const started = await runFlowAction(deps, config, {
        sessionId: SID, repo,
        action: { kind: 'flow-start', flow: 'feature', branch: 'feature/login', base: 'main', worktree: true },
      })
      assert.equal(started.ok, true, JSON.stringify(started))
      assert.equal(started.createdCheckout?.selector, selector, 'the action announces the previously refused selector')
      assert.equal(deps.rootNegCache.size, 0, 'creation invalidates inward refusals as well as family membership')
      const listed = await listSessionRepos(deps, SID, true)
      const row = rowsOf(listed).find((row) => row.path === selector)
      assert.ok(row, 'the new checkout is listed')
      assert.equal(row.disabled, undefined)
      // Resolve before the 15 s window ends, with the same deps a real click
      // uses; a fresh family list cannot invalidate a refusal on its own.
      const resolved = await resolveWorkspace(deps, SID, selector)
      assert.equal(resolved.ok, true, 'the created checkout must not read the earlier refusal: ' + JSON.stringify(resolved))
      // Listing a hub may cache a new refusal for its non-repository cwd. That
      // unrelated key is legitimate; only this checkout's old key must stay gone.
      assert.equal(deps.rootNegCache.has(refusedKey), false)
      const sample = await snapshotForSession(deps, config, SID, { repo: selector })
      assert.equal(sample.ok, true, JSON.stringify(sample))
      assert.equal(sample.value.checkoutRole, 'linked')
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
}

test('a linked session with detection disabled does not invent a Git Flow repository context', async () => {
  const base = mkdtempSync(join(tmpdir(), 'gp-multi-unknown-role-'))
  try {
    const primary = realpathSync.native(await repoAt(join(base, 'repo-a')))
    const linked = join(primary, '.agents', 'worktrees', 'feat', 'multirepo-worktree')
    await runGit(primary, ['worktree', 'add', '-q', '-b', 'topic', linked])
    const deps = depsAt(linked)
    const disabled = await listSessionRepos(deps, SID, false)
    assert.equal(disabled.ok, true)
    assert.equal(disabled.value.repos[0].role, undefined)
    assert.equal(disabled.value.repos[0].primaryRoot, undefined)
    assert.equal(flowRepoContext(disabled.value.repos, ''), null,
      'the directory name is not evidence of the repository name or pool prefix')
    const detected = await listSessionRepos(deps, SID, true)
    assert.equal(detected.ok, true)
    assert.deepEqual(flowRepoContext(detected.value.repos, ''), { name: 'repo-a', poolBase: primary })
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
