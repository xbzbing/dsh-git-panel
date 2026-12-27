/**
 * Regressions for the findings in docs/local/code-review-2026-12-26.md.
 * Every case here is a failure mode of an older implementation, kept next to
 * the production host modules that own the invariant.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './_tmp-ceiling.mjs'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFsDeps } from '../../lib/host/fs-deps.js'
import { DEFAULT_CONFIG, openWithSystem, runAction, runFlowAction, runQuery, snapshotForSession } from '../../lib/host/index.js'
import { gitRunner, runGit } from './_git-fixture.mjs'
import { linkOrSkip } from './_fs-helpers.mjs'

const SID = 'review-fixes'

const out = (dir, args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
const write = (dir, name, text) => writeFileSync(join(dir, name), text)
const branchExists = (dir, name) => {
  try { execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], { cwd: dir, stdio: 'ignore' }); return true } catch { return false }
}
const tagExists = (dir, name) => {
  try { execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${name}`], { cwd: dir, stdio: 'ignore' }); return true } catch { return false }
}

async function repo(prefix, files = { 'a.txt': 'base\n', 'other.txt': 'base\n' }) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  await runGit(dir, ['init', '-q', '-b', 'main'])
  await runGit(dir, ['config', 'user.email', 'fixture@example.invalid'])
  await runGit(dir, ['config', 'user.name', 'Fixture'])
  for (const [name, content] of Object.entries(files)) write(dir, name, content)
  await runGit(dir, ['add', '--', ...Object.keys(files)])
  await runGit(dir, ['commit', '-qm', 'base'])
  return dir
}

function depsAt(dir, runner = gitRunner()) {
  return {
    run: runner,
    fs: createFsDeps(),
    sessions: { liveCwd: () => dir, persistedMeta: async () => undefined },
  }
}

const commitAction = (overrides = {}) => ({ kind: 'commit', message: 'selection', ...overrides })
const flowAction = (dir, runner, action) => runFlowAction(depsAt(dir, runner), DEFAULT_CONFIG, { sessionId: SID, action })
const actionOn = (dir, runner, action) => runAction(depsAt(dir, runner), DEFAULT_CONFIG, { sessionId: SID, action })

/** A real Git runner reporting an older version, or refusing `git hook run` like pre-2.36 Git. */
function versionedRunner(version, { rejectHookRun = false } = {}) {
  const base = gitRunner()
  return {
    run(argv, opts) {
      if (argv[0] === 'git' && argv[1] === 'version') {
        return Promise.resolve({ exitCode: 0, stdout: `git version ${version}\n`, stderr: '', timedOut: false, cancelled: false, stdoutLossy: false })
      }
      if (rejectHookRun && argv[0] === 'git' && argv[1] === 'hook') {
        return Promise.resolve({ exitCode: 1, stdout: '', stderr: "git: 'hook' is not a git command. See 'git --help'.\n", timedOut: false, cancelled: false, stdoutLossy: false })
      }
      return base.run(argv, opts)
    },
  }
}

test('openFile validates the resolved file extension and stays inside the root', async (t) => {
  const dir = await repo('gp-open-review-')
  try {
    write(dir, 'payload.command', '#!/bin/sh\nexit 1\n')
    write(dir, 'real.html', '<p>ok</p>')
    await runGit(dir, ['add', '--', 'payload.command', 'real.html'])
    const linked = linkOrSkip(t, join(dir, 'payload.command'), join(dir, 'preview.html'))
    if (!linked) return
    if (!linkOrSkip(t, join(dir, 'real.html'), join(dir, 'alias.html'))) return
    const opened = []
    const spawn = async (argv) => { opened.push(argv); return 0 }
    const deps = depsAt(dir)
    const refused = await openWithSystem(deps, dir, 'preview.html', spawn, 'darwin')
    assert.equal(refused.ok, false)
    assert.equal(refused.error.code, 'invalid-path')
    assert.deepEqual(opened, [], 'an executable target behind an HTML symlink never reaches the opener')
    const allowed = await openWithSystem(deps, dir, 'alias.html', spawn, 'darwin')
    assert.equal(allowed.ok, true)
    const real = realpathSync.native(join(dir, 'real.html'))
    assert.deepEqual(opened, [['open', real]])
    assert.equal(allowed.absolutePath, real)
    assert.equal((await openWithSystem(deps, dir, 'missing.html', spawn, 'darwin')).error.code, 'file-not-found')
    assert.equal((await openWithSystem(deps, dir, 'payload.command', spawn, 'darwin')).error.code, 'invalid-path')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('unknown HEAD probe refuses unstage-all and mixed commits without touching index or refs', async () => {
  const dir = await repo('gp-head-probe-')
  try {
    write(dir, 'a.txt', 'staged\n')
    await runGit(dir, ['add', '--', 'a.txt'])
    write(dir, 'a.txt', 'worktree\n')
    const beforeIndex = out(dir, ['ls-files', '-s'])
    const beforeHead = out(dir, ['rev-parse', 'HEAD'])
    const base = gitRunner()
    const runner = {
      run: async (argv, opts) => argv.join(' ') === 'git rev-parse --verify --quiet HEAD'
        ? { exitCode: null, stdout: '', stderr: '', timedOut: true, cancelled: false, stdoutLossy: false }
        : base.run(argv, opts),
    }
    const unstaged = await actionOn(dir, runner, { kind: 'unstage-all' })
    assert.equal(unstaged.ok, false)
    assert.equal(unstaged.error.code, 'timeout')
    const mixed = await actionOn(dir, runner, commitAction({ indexOnly: ['a.txt'], paths: [] }))
    assert.equal(mixed.ok, false)
    assert.equal(mixed.error.code, 'timeout')
    assert.equal(out(dir, ['ls-files', '-s']), beforeIndex, 'the real index is unchanged')
    assert.equal(out(dir, ['rev-parse', 'HEAD']), beforeHead)
    // A real unborn repository still uses the cached-removal path.
    const empty = mkdtempSync(join(tmpdir(), 'gp-head-unborn-'))
    try {
      await runGit(empty, ['init', '-q', '-b', 'main'])
      write(empty, 'new.txt', 'new\n')
      await runGit(empty, ['add', '--', 'new.txt'])
      const unstage = await actionOn(empty, undefined, { kind: 'unstage', paths: ['new.txt'] })
      assert.equal(unstage.ok, true, JSON.stringify(unstage))
      assert.equal(out(empty, ['ls-files']), '')
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('mixed commit loses the branch update when another actor commits during preparation', async () => {
  const dir = await repo('gp-mixed-race-')
  try {
    write(dir, 'a.txt', 'staged\n')
    await runGit(dir, ['add', '--', 'a.txt'])
    const base = gitRunner()
    let external = null
    let injected = false
    const runner = {
      run: async (argv, opts) => {
        if (!injected && argv[1] === 'update-index' && argv.includes('--index-info')) {
          injected = true
          write(dir, 'other.txt', 'parallel\n')
          await runGit(dir, ['commit', '-qm', 'parallel commit', '--', 'other.txt'])
          external = out(dir, ['rev-parse', 'HEAD'])
        }
        return base.run(argv, opts)
      },
    }
    const res = await actionOn(dir, runner, commitAction({ indexOnly: ['a.txt'], paths: [] }))
    assert.equal(injected, true)
    assert.equal(res.ok, false, 'a stale temporary index must not become a commit')
    assert.equal(out(dir, ['rev-parse', 'HEAD']), external, 'the external commit remains the branch tip')
    assert.equal(out(dir, ['show', 'HEAD:other.txt']), 'parallel')
    assert.equal(out(dir, ['show', 'HEAD:a.txt']), 'base')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('mixed commit runs commit hooks against the temporary index and supports amend and unborn', async () => {
  const dir = await repo('gp-mixed-contract-')
  const logDir = mkdtempSync(join(tmpdir(), 'gp-mixed-hooks-'))
  try {
    const log = join(logDir, 'hooks.log')
    const hook = join(dir, '.git', 'hooks')
    for (const name of ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit']) {
      writeFileSync(join(hook, name), `#!/bin/sh\nprintf '%s\\n' '${name}' >> '${log}'\n`)
      chmodSync(join(hook, name), 0o755)
    }
    writeFileSync(join(hook, 'commit-msg'), `#!/bin/sh\nprintf '%s\\n' 'commit-msg' >> '${log}'\nprintf '\\n\\nhook body\\n' >> "$1"\n`)
    writeFileSync(join(hook, 'pre-commit'), `#!/bin/sh\nprintf '%s\\n' 'pre-commit' >> '${log}'\ncase "$GIT_INDEX_FILE" in *.index) ;; *) exit 9;; esac\n`)
    chmodSync(join(hook, 'pre-commit'), 0o755)
    chmodSync(join(hook, 'commit-msg'), 0o755)
    write(dir, 'a.txt', 'staged\n')
    await runGit(dir, ['add', '--', 'a.txt'])
    write(dir, 'a.txt', 'worktree\n')
    const res = await actionOn(dir, undefined, commitAction({ indexOnly: ['a.txt'], paths: [] }))
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(out(dir, ['show', 'HEAD:a.txt']), 'staged')
    assert.match(out(dir, ['log', '-1', '--format=%B']), /hook body/)
    // Order is native: pre-commit, prepare-commit-msg, commit-msg, post-commit.
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit'])
    // A malformed hook (commit-msg above accepted); amend keeps author and parent.
    const before = out(dir, ['rev-parse', 'HEAD'])
    const author = out(dir, ['show', '-s', '--format=%an%x00%ae%x00%aI', 'HEAD']).split('\0')
    const parent = out(dir, ['rev-parse', 'HEAD^'])
    write(dir, 'a.txt', 'amended\n')
    await runGit(dir, ['add', '--', 'a.txt'])
    const amended = await actionOn(dir, undefined, commitAction({ indexOnly: ['a.txt'], paths: [], amend: true, message: '' }))
    assert.equal(amended.ok, true, JSON.stringify(amended))
    assert.notEqual(out(dir, ['rev-parse', 'HEAD']), before)
    assert.equal(out(dir, ['rev-parse', 'HEAD^']), parent)
    assert.deepEqual(out(dir, ['show', '-s', '--format=%an%x00%ae%x00%aI', 'HEAD']).split('\0'), author)
    assert.equal(out(dir, ['show', 'HEAD:a.txt']), 'amended')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(logDir, { recursive: true, force: true })
  }
})

test('mixed commit can create the first commit on an unborn branch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-mixed-unborn-'))
  try {
    await runGit(dir, ['init', '-q', '-b', 'main'])
    await runGit(dir, ['config', 'user.email', 'fixture@example.invalid'])
    await runGit(dir, ['config', 'user.name', 'Fixture'])
    write(dir, 'first.txt', 'first\n')
    await runGit(dir, ['add', '--', 'first.txt'])
    const res = await actionOn(dir, undefined, commitAction({ indexOnly: ['first.txt'], paths: [] }))
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(out(dir, ['rev-parse', '--abbrev-ref', 'HEAD']), 'main')
    assert.equal(out(dir, ['show', 'HEAD:first.txt']), 'first')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('mixed commit works on detached HEAD without moving a branch', async () => {
  const dir = await repo('gp-mixed-detached-')
  try {
    await runGit(dir, ['checkout', '-q', '--detach'])
    const branchBefore = out(dir, ['rev-parse', 'main'])
    const oldHead = out(dir, ['rev-parse', 'HEAD'])
    write(dir, 'a.txt', 'detached-edit\n')
    await runGit(dir, ['add', '--', 'a.txt'])
    const res = await actionOn(dir, undefined, commitAction({ indexOnly: ['a.txt'], paths: [] }))
    assert.equal(res.ok, true, JSON.stringify(res))
    let detached = false
    try { out(dir, ['symbolic-ref', '--quiet', 'HEAD']) } catch { detached = true }
    assert.equal(detached, true, 'still detached')
    assert.notEqual(out(dir, ['rev-parse', 'HEAD']), oldHead)
    assert.equal(out(dir, ['rev-parse', 'HEAD^']), oldHead)
    assert.equal(out(dir, ['rev-parse', 'main']), branchBefore, 'main is untouched')
    assert.equal(out(dir, ['show', 'HEAD:a.txt']), 'detached-edit')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('flow-start rollback keeps a concurrently advanced develop and reports partial', async () => {
  for (const worktree of [false, true]) {
    const dir = await repo(`gp-flow-race-${worktree}-`)
    const remote = mkdtempSync(join(tmpdir(), 'gp-flow-race-bare-'))
    const actorParent = mkdtempSync(join(tmpdir(), 'gp-flow-race-actor-'))
    const actor = join(actorParent, 'linked')
    try {
      await runGit(remote, ['init', '-q', '--bare'])
      await runGit(dir, ['remote', 'add', 'origin', remote])
      writeFileSync(join(remote, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n')
      chmodSync(join(remote, 'hooks', 'pre-receive'), 0o755)
      const base = gitRunner()
      let advanced = null
      const runner = {
        run: async (argv, opts) => {
          if (argv[1] === 'push' && argv.some((arg) => arg.includes('refs/heads/feature/race:'))) {
            await runGit(dir, ['worktree', 'add', '-q', actor, 'develop'])
            write(actor, 'actor.txt', 'concurrent commit\n')
            await runGit(actor, ['add', '--', 'actor.txt'])
            await runGit(actor, ['commit', '-qm', 'actor on develop'])
            advanced = out(actor, ['rev-parse', 'develop'])
            await runGit(actor, ['checkout', '-q', '--detach', 'main'])
          }
          return base.run(argv, opts)
        },
      }
      const res = await flowAction(dir, runner, {
        kind: 'flow-start', flow: 'feature', branch: 'feature/race', base: 'main', pushRemote: 'origin', worktree,
      })
      assert.equal(res.ok, false)
      assert.equal(res.error.code, 'flow-partial', 'an advanced develop was not rolled back')
      assert.notEqual(advanced, null)
      assert.equal(out(dir, ['rev-parse', 'develop']), advanced, 'the concurrent commit remains reachable by develop')
      assert.equal(out(dir, ['show', `${advanced}:actor.txt`]), 'concurrent commit')
      assert.equal(out(dir, ['rev-parse', '--abbrev-ref', 'HEAD']), 'main')
      assert.equal(branchExists(dir, 'feature/race'), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(remote, { recursive: true, force: true })
      rmSync(actorParent, { recursive: true, force: true })
    }
  }
})

test('flow-start keeps every local branch when ls-remote cannot answer after a failed push', async () => {
  const dir = await repo('gp-flow-lsremote-')
  const remote = mkdtempSync(join(tmpdir(), 'gp-flow-lsremote-bare-'))
  try {
    await runGit(remote, ['init', '-q', '--bare'])
    await runGit(dir, ['remote', 'add', 'origin', remote])
    writeFileSync(join(remote, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n')
    chmodSync(join(remote, 'hooks', 'pre-receive'), 0o755)
    const base = gitRunner()
    const runner = {
      run: async (argv, opts) => argv[1] === 'ls-remote'
        ? { exitCode: 128, stdout: '', stderr: 'simulated remote outage', timedOut: false, cancelled: false, stdoutLossy: false }
        : base.run(argv, opts),
    }
    const res = await flowAction(dir, runner, {
      kind: 'flow-start', flow: 'feature', branch: 'feature/unanswered', base: 'main', pushRemote: 'origin',
    })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'flow-partial', 'an unanswered remote probe is not proof of a missing remote branch')
    assert.ok(branchExists(dir, 'feature/unanswered'))
    assert.ok(branchExists(dir, 'develop'))
    assert.equal(out(dir, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/unanswered')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(remote, { recursive: true, force: true })
  }
})

test('flow-finish remote probe failure refuses before moving the target or creating a tag', async () => {
  const dir = await repo('gp-flow-finish-probe-')
  const remote = mkdtempSync(join(tmpdir(), 'gp-flow-finish-probe-bare-'))
  try {
    await runGit(dir, ['branch', 'develop'])
    await runGit(dir, ['checkout', '-q', '-b', 'release/1.0.0', 'develop'])
    write(dir, 'release.txt', '1.0.0\n')
    await runGit(dir, ['add', '--', 'release.txt'])
    await runGit(dir, ['commit', '-qm', 'release candidate'])
    await runGit(remote, ['init', '-q', '--bare'])
    await runGit(dir, ['remote', 'add', 'origin', remote])
    const mainBefore = out(dir, ['rev-parse', 'main'])
    const releaseBefore = out(dir, ['rev-parse', 'release/1.0.0'])
    const base = gitRunner()
    const runner = {
      run: async (argv, opts) => argv[1] === 'ls-remote'
        ? { exitCode: 128, stdout: '', stderr: 'simulated remote outage', timedOut: false, cancelled: false, stdoutLossy: false }
        : base.run(argv, opts),
    }
    const res = await flowAction(dir, runner, {
      kind: 'flow-finish', flow: 'release', branch: 'release/1.0.0', target: 'main',
      strategy: 'merge', message: 'release 1.0.0', tag: 'v1.0.0', pushRemote: 'origin',
    })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'git-error')
    assert.equal(out(dir, ['rev-parse', 'main']), mainBefore)
    assert.equal(out(dir, ['rev-parse', 'release/1.0.0']), releaseBefore)
    assert.equal(tagExists(dir, 'v1.0.0'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(remote, { recursive: true, force: true })
  }
})

test('staged queries resolve digit-colon file names to their own blobs', { skip: process.platform === 'win32' }, async () => {
  const dir = await repo('gp-index-spec-', { 'note.txt': 'plain\n', '0:note.txt': 'zero-colon\n', '1:icon.png': 'png-one\n' })
  try {
    const deps = depsAt(dir)
    const query = (q) => runQuery(deps, DEFAULT_CONFIG, { sessionId: SID, query: q })
    const version = await query({ kind: 'file-version', path: '0:note.txt', base: 'staged' })
    assert.equal(version.ok, true, JSON.stringify(version))
    assert.equal(version.value.content, 'zero-colon\n')
    const lines = await query({ kind: 'file-lines', path: '0:note.txt', base: 'staged', start: 1, end: 2 })
    assert.equal(lines.ok, true, JSON.stringify(lines))
    assert.deepEqual(lines.value.lines, ['zero-colon'])
    const image = await query({ kind: 'image-diff', path: '1:icon.png', base: 'staged' })
    assert.equal(image.ok, true, JSON.stringify(image))
    assert.equal(Buffer.from(image.value.old.split(',')[1], 'base64').toString('utf8'), 'png-one\n')
    // The ordinary path still reads itself rather than the prefix-named sibling.
    const plain = await query({ kind: 'file-version', path: 'note.txt', base: 'staged' })
    assert.equal(plain.ok, true)
    assert.equal(plain.value.content, 'plain\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('unknown query bases, query kinds and action kinds are typed refusals', async () => {
  const dir = await repo('gp-invalid-kinds-')
  try {
    const deps = depsAt(dir)
    for (const q of [
      { kind: 'file-lines', path: 'a.txt', base: 'future', start: 1, end: 1 },
      { kind: 'image-diff', path: 'a.txt', base: 'future' },
      { kind: 'unknown-query' },
    ]) {
      const res = await runQuery(deps, DEFAULT_CONFIG, { sessionId: SID, query: q })
      assert.equal(res.ok, false, JSON.stringify(q))
      assert.equal(res.error.code, 'invalid-name')
    }
    const res = await actionOn(dir, undefined, { kind: 'unknown-action' })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'invalid-name')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('snapshot refuses to report clean/unborn/no-upstream/no-remote on probe timeouts', async () => {
  const dir = await repo('gp-snapshot-probes-')
  const remote = mkdtempSync(join(tmpdir(), 'gp-snapshot-bare-'))
  try {
    await runGit(remote, ['init', '-q', '--bare'])
    await runGit(dir, ['remote', 'add', 'origin', remote])
    await runGit(dir, ['push', '-q', '-u', 'origin', 'main'])
    write(dir, 'a.txt', 'changed\n')
    const base = gitRunner()
    const healthy = await snapshotForSession(depsAt(dir), DEFAULT_CONFIG, SID)
    assert.equal(healthy.ok, true, JSON.stringify(healthy))
    assert.equal(healthy.value.dirty, true)
    assert.equal(healthy.value.hasUpstream, true)
    const timedOut = (argv) =>
      argv.join(' ') === 'git status --porcelain=v1 -z --untracked-files=all'
      || argv.join(' ') === 'git rev-parse --verify --quiet --short HEAD'
      || argv.join(' ') === 'git rev-list --count --left-right @{upstream}...HEAD'
      || argv.join(' ') === 'git remote -v'
    const runner = {
      run: async (argv, opts) => timedOut(argv)
        ? { exitCode: null, stdout: '', stderr: '', timedOut: true, cancelled: false, stdoutLossy: false }
        : base.run(argv, opts),
    }
    const res = await snapshotForSession(depsAt(dir, runner), DEFAULT_CONFIG, SID)
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'timeout')
    // A non-zero upstream probe that is not a known no-upstream answer is also an error.
    const upstreamError = {
      run: async (argv, opts) => argv[1] === 'rev-list' && argv.includes('--count') && argv.some((a) => a.includes('@{upstream}'))
        ? { exitCode: 128, stdout: '', stderr: 'fatal: unable to read upstream ref', timedOut: false, cancelled: false, stdoutLossy: false }
        : base.run(argv, opts),
    }
    const upstreamRes = await snapshotForSession(depsAt(dir, upstreamError), DEFAULT_CONFIG, SID)
    assert.equal(upstreamRes.ok, false)
    assert.equal(upstreamRes.error.code, 'git-error')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(remote, { recursive: true, force: true })
  }
})

test('snapshot bounds remote candidate probes and preserves every eligible candidate', async () => {
  const dir = await repo('gp-remote-fanout-')
  try {
    for (let i = 0; i < 20; i += 1) await runGit(dir, ['remote', 'add', `r${i}`, join(tmpdir(), `gp-unused-remote-${i}`)])
    const base = gitRunner()
    let active = 0
    let peak = 0
    let calls = 0
    const runner = {
      run: async (argv, opts) => {
        if (argv[1] === 'rev-list' && argv.includes('--max-count=1')) {
          calls += 1
          active += 1
          peak = Math.max(peak, active)
          try { return await base.run(argv, opts) } finally { active -= 1 }
        }
        return base.run(argv, opts)
      },
    }
    const res = await snapshotForSession(depsAt(dir, runner), DEFAULT_CONFIG, SID)
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(calls, 20, 'every eligible remote is still examined')
    assert.ok(peak <= 8, `concurrency stayed bounded, observed peak ${peak}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('flow-finish refuses hotfix targeting develop even when remote HEAD points there', async () => {
  const dir = await repo('gp-hotfix-target-')
  try {
    await runGit(dir, ['branch', 'develop'])
    await runGit(dir, ['checkout', '-q', '-b', 'hotfix/x', 'develop'])
    write(dir, 'fix.txt', 'fix\n')
    await runGit(dir, ['add', '--', 'fix.txt'])
    await runGit(dir, ['commit', '-qm', 'hotfix'])
    await runGit(dir, ['remote', 'add', 'origin', join(tmpdir(), 'gp-unused-origin')])
    await runGit(dir, ['update-ref', 'refs/remotes/origin/develop', out(dir, ['rev-parse', 'develop'])])
    await runGit(dir, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop'])
    const mainBefore = out(dir, ['rev-parse', 'main'])
    const res = await flowAction(dir, undefined, {
      kind: 'flow-finish', flow: 'hotfix', branch: 'hotfix/x', target: 'develop',
      strategy: 'merge', message: 'finish hotfix', tag: 'v1.0.0',
    })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'invalid-name')
    assert.equal(out(dir, ['rev-parse', 'main']), mainBefore)
    assert.equal(tagExists(dir, 'v1.0.0'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function busyRepo(kind) {
  const dir = await repo(`gp-mixed-${kind}-`)
  if (kind === 'revert') {
    write(dir, 'a.txt', 'change\n')
    await runGit(dir, ['commit', '-qam', 'change'])
    const reverted = out(dir, ['rev-parse', 'HEAD'])
    write(dir, 'a.txt', 'later\n')
    await runGit(dir, ['commit', '-qam', 'later'])
    let conflicted = false
    try { await runGit(dir, ['revert', '--no-edit', reverted]) } catch { conflicted = true }
    assert.equal(conflicted, true, 'fixture must create a revert conflict')
    assert.equal(existsSync(join(dir, '.git', 'REVERT_HEAD')), true)
  } else {
    await runGit(dir, ['checkout', '-q', '-b', 'side'])
    write(dir, 'a.txt', 'side\n')
    await runGit(dir, ['commit', '-qam', 'side'])
    await runGit(dir, ['checkout', '-q', 'main'])
    write(dir, 'a.txt', 'main\n')
    await runGit(dir, ['commit', '-qam', 'main'])
    let conflicted = false
    try {
      await runGit(dir, kind === 'merge' ? ['merge', 'side'] : ['cherry-pick', 'side'])
    } catch { conflicted = true }
    assert.equal(conflicted, true, `fixture must create a ${kind} conflict`)
    assert.equal(existsSync(join(dir, '.git', kind === 'merge' ? 'MERGE_HEAD' : 'CHERRY_PICK_HEAD')), true)
  }
  await runGit(dir, ['add', '--', 'a.txt'])
  return dir
}

for (const [kind, marker] of [['merge', 'MERGE_HEAD'], ['cherry-pick', 'CHERRY_PICK_HEAD'], ['revert', 'REVERT_HEAD']]) {
  test(`mixed commit refuses while a ${kind} is in progress`, async () => {
    const dir = await busyRepo(kind)
    try {
      const headBefore = out(dir, ['rev-parse', 'HEAD'])
      const statusBefore = out(dir, ['status', '--porcelain=v1'])
      const res = await actionOn(dir, undefined, commitAction({ indexOnly: ['a.txt'], paths: [] }))
      assert.equal(res.ok, false, JSON.stringify(res))
      assert.equal(res.error.code, 'operation-in-progress')
      assert.equal(out(dir, ['rev-parse', 'HEAD']), headBefore)
      assert.equal(out(dir, ['status', '--porcelain=v1']), statusBefore)
      assert.equal(existsSync(join(dir, '.git', marker)), true, `${marker} remains for the operation's owner`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

test('mixed commit refuses an empty tree instead of creating a same-tree commit', async () => {
  const dir = await repo('gp-mixed-empty-')
  try {
    const headBefore = out(dir, ['rev-parse', 'HEAD'])
    const countBefore = out(dir, ['rev-list', '--count', 'HEAD'])
    write(dir, 'a.txt', 'staged\n')
    await runGit(dir, ['add', '--', 'a.txt'])
    // A pre-commit hook can still rewrite the temporary index; the resulting
    // tree must be compared with HEAD before publishing a new commit.
    writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\ngit read-tree HEAD\n')
    chmodSync(join(dir, '.git', 'hooks', 'pre-commit'), 0o755)
    const res = await actionOn(dir, undefined, commitAction({ indexOnly: ['a.txt'], paths: [] }))
    assert.equal(res.ok, false, JSON.stringify(res))
    assert.equal(res.error.code, 'nothing-to-commit')
    assert.equal(out(dir, ['rev-parse', 'HEAD']), headBefore)
    assert.equal(out(dir, ['rev-list', '--count', 'HEAD']), countBefore)
    assert.equal(out(dir, ['show', ':./a.txt']), 'staged', 'the real index keeps the staged change')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('mixed amend runs post-rewrite with the old and new commit ids', async () => {
  const dir = await repo('gp-mixed-post-rewrite-')
  try {
    const old = out(dir, ['rev-parse', 'HEAD'])
    const hook = join(dir, '.git', 'hooks', 'post-rewrite')
    writeFileSync(hook, `#!/bin/sh\nprintf '%s' "$1" > '${dir}/rewrite.args'\ncat > '${dir}/rewrite.stdin'\n`)
    chmodSync(hook, 0o755)
    write(dir, 'a.txt', 'amended\n')
    await runGit(dir, ['add', '--', 'a.txt'])
    const res = await actionOn(dir, undefined, commitAction({ indexOnly: ['a.txt'], paths: [], amend: true, message: 'amended subject' }))
    assert.equal(res.ok, true, JSON.stringify(res))
    const next = out(dir, ['rev-parse', 'HEAD'])
    assert.notEqual(next, old)
    assert.equal(readFileSync(join(dir, 'rewrite.args'), 'utf8'), 'amend')
    assert.equal(readFileSync(join(dir, 'rewrite.stdin'), 'utf8'), `${old} ${next}\n`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('mixed commit resolves configured hooks and runs them without git hook run', { skip: process.platform === 'win32' }, async () => {
  const dir = await repo('gp-mixed-old-git-')
  try {
    await runGit(dir, ['config', 'core.hooksPath', '.githooks'])
    mkdirSync(join(dir, '.githooks'))
    const log = join(dir, 'hooks.log')
    const pre = join(dir, '.githooks', 'pre-commit')
    writeFileSync(pre, `#!/bin/sh\nprintf '%s\\n' pre-commit >> '${log}'\n`)
    chmodSync(pre, 0o755)
    write(dir, 'a.txt', 'staged\n')
    await runGit(dir, ['add', '--', 'a.txt'])
    const runner = versionedRunner('2.24.0', { rejectHookRun: true })
    const res = await actionOn(dir, runner, commitAction({ indexOnly: ['a.txt'], paths: [] }))
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(readFileSync(log, 'utf8').trim(), 'pre-commit')
    assert.equal(out(dir, ['show', 'HEAD:a.txt']), 'staged')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('mixed amend feeds post-rewrite stdin when git hook run lacks --to-stdin', { skip: process.platform === 'win32' }, async () => {
  const dir = await repo('gp-mixed-old-stdin-')
  try {
    const old = out(dir, ['rev-parse', 'HEAD'])
    const hook = join(dir, '.git', 'hooks', 'post-rewrite')
    writeFileSync(hook, `#!/bin/sh\nprintf '%s' "$1" > '${dir}/rewrite.args'\ncat > '${dir}/rewrite.stdin'\n`)
    chmodSync(hook, 0o755)
    write(dir, 'a.txt', 'amended\n')
    await runGit(dir, ['add', '--', 'a.txt'])
    const res = await actionOn(dir, versionedRunner('2.39.0'), commitAction({ indexOnly: ['a.txt'], paths: [], amend: true, message: 'amended' }))
    assert.equal(res.ok, true, JSON.stringify(res))
    const next = out(dir, ['rev-parse', 'HEAD'])
    assert.equal(readFileSync(join(dir, 'rewrite.args'), 'utf8'), 'amend')
    assert.equal(readFileSync(join(dir, 'rewrite.stdin'), 'utf8'), `${old} ${next}\n`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('mixed commit detects the empty tree in a SHA-256 repository', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-mixed-sha256-'))
  try {
    await runGit(dir, ['init', '-q', '-b', 'main', '--object-format=sha256'])
    await runGit(dir, ['config', 'user.email', 'fixture@example.invalid'])
    await runGit(dir, ['config', 'user.name', 'Fixture'])
    assert.equal(out(dir, ['rev-parse', '--show-object-format']), 'sha256')
    write(dir, 'first.txt', 'first\n')
    await runGit(dir, ['add', '--', 'first.txt'])
    // The hook leaves the temporary index empty, as a pre-commit hook can on
    // an unborn branch. Git's empty tree id differs between SHA-1 and SHA-256.
    const hook = join(dir, '.git', 'hooks', 'pre-commit')
    writeFileSync(hook, '#!/bin/sh\ngit read-tree --empty\n')
    chmodSync(hook, 0o755)
    const refused = await actionOn(dir, undefined, commitAction({ indexOnly: ['first.txt'], paths: [] }))
    assert.equal(refused.ok, false, JSON.stringify(refused))
    assert.equal(refused.error.code, 'nothing-to-commit')
    assert.equal(branchExists(dir, 'main'), false, 'no commit is published')
    assert.equal(out(dir, ['ls-files', '--', 'first.txt']), 'first.txt', 'the staged file is intact')

    // Without the hook the same SHA-256 repository still creates its first commit.
    rmSync(hook, { force: true })
    const created = await actionOn(dir, undefined, commitAction({ indexOnly: ['first.txt'], paths: [] }))
    assert.equal(created.ok, true, JSON.stringify(created))
    assert.equal(out(dir, ['show', 'HEAD:first.txt']), 'first')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
