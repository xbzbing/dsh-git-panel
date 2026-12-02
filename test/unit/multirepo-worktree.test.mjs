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
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CONFIG, listSessionRepos, normalizeConfig, resolveWorkspace, runFlowAction, snapshotForSession } from '../../lib/host/index.js'
import { createFsDeps } from '../../lib/host/fs-deps.js'
import { gitRunner, runGit } from './_git-fixture.mjs'
import { linkOrSkip } from './_fs-helpers.mjs'

const SID = 'multi-repo'

function depsAt(dir, runner = gitRunner()) {
  return {
    run: runner,
    fs: createFsDeps(),
    sessions: { liveCwd: () => dir, persistedMeta: async () => undefined },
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
    const deps = {
      ...depsAt(cwd, {
        run: async (argv, options) => {
          if (argv[1] === 'worktree' && argv[2] === 'list' && options.cwd === broken) {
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
  const listed = await listAt(cwd, config)
  const rows = rowsOf(listed)
  assert.ok(rows.length > 0, 'the list is not empty')
  for (const row of rows) {
    // `outside` is a row with no relative selector (another Windows drive): the
    // door is never asked, so there is nothing to compare.
    if (row.disabled === 'outside') continue
    const resolved = await resolveWorkspace(depsAt(cwd), SID, row.path, config.codeWorkspace)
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
    const main = await repoAt(join(base, 'main-a'))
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
