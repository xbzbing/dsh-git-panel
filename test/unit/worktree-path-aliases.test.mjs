import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import './_tmp-ceiling.mjs'
import { DEFAULT_CONFIG, snapshotForSession } from '../../lib/host/core.js'
import { createFsDeps } from '../../lib/host/fs-deps.js'
import { resolveWorktreePathAliases } from '../../lib/host/worktree-path-aliases.js'

const root = resolve('/repo')
const abs = (path) => join(root, path)
const change = (path, status = 'modified', extra) => ({ path, status, staged: false, isDirectory: false, ...extra })
const pair = (gitPath, worktreePath) => ({ gitPath, worktreePath })
const missing = () => Object.assign(new Error('no path'), { code: 'ENOENT' })
const directory = { isSymbolicLink: () => false, isDirectory: () => true }

function filesystem(spellings) {
  const lookup = new Map(Object.entries(spellings).map(([requested, disk]) => [abs(requested), abs(disk)]))
  const paths = []
  return {
    paths,
    realpath: async (path) => {
      paths.push(path)
      if (!lookup.has(path)) throw missing()
      return lookup.get(path)
    },
    lstat: async () => directory,
  }
}

test('native proof maps NFC/case changes and the ancestors of missing and renamed files', async () => {
  const fs = filesystem({
    'Src/Café/To.ts': 'src/Café/TO.ts',
    'Src/Café': 'src/Café',
    'Old': 'OLD',
    'Nested': 'nested',
  })
  const aliases = await resolveWorktreePathAliases({ fs }, root, [
    change('Src/Café/To.ts', 'renamed', { oldPath: 'Old/removed.ts' }),
    change('Src/Café/Gone.ts', 'deleted'),
    change('Src/Café/missing.ts', 'conflicted'),
    change('Nested', 'untracked', { isDirectory: true }),
    change('Hidden/ignored-copy-source.ts', 'added', { oldPath: 'Other/not-removed.ts' }),
  ])
  assert.deepEqual(aliases, [pair('Src', 'src'), pair('Src/Café', 'src/Café'), pair('Src/Café/To.ts', 'src/Café/TO.ts'), pair('Old', 'OLD'), pair('Nested', 'nested')])
  assert.ok(!fs.paths.includes(abs('Old/removed.ts')) && !fs.paths.includes(abs('Src/Café/Gone.ts')))
  assert.ok(!fs.paths.includes(abs('Other')))
})

test('coexisting case and Unicode spellings keep native exact identity, including hard links', async () => {
  const fs = filesystem({ 'Case.ts': 'Case.ts', 'CASE.ts': 'CASE.ts', 'Café.ts': 'Café.ts', 'Café.ts': 'Café.ts' })
  fs.lstat = async () => assert.fail('exact paths must not pay for lstat or inode checks')
  assert.deepEqual(await resolveWorktreePathAliases({ fs }, root, [
    change('Case.ts'), change('CASE.ts'), change('Café.ts'), change('Café.ts'),
    change('case.ts'), change('CAFÉ.ts'),
  ]), [])
})

test('outside paths, incompatible names, symlink hops and changed proof are never aliases', async () => {
  const fs = filesystem({ 'Foo/link/file': 'foo/link/file', 'DanglingLink': 'danglinglink', 'Short': 'Long', 'Racy': 'racy', 'Away': '../elsewhere/AWAY' })
  const realpath = fs.realpath
  let racy = 0
  const lstatPaths = []
  fs.realpath = async (path) => path === abs('Racy') && racy++ === 1 ? abs('RACY') : realpath(path)
  fs.lstat = async (path) => {
    lstatPaths.push(path)
    return path === abs('Foo/link') || path === abs('DanglingLink')
      ? { ...directory, isSymbolicLink: () => true } : directory
  }
  assert.deepEqual(await resolveWorktreePathAliases({ fs }, root, [
    change('Foo/link/file'), change('DanglingLink'), change('Short'), change('Racy'), change('Away'),
    change('../escape'), change('inside/../back'), change('some//empty'), change('some\\file'), change('.gIt/config'), change('N\0UL'),
  ]), [])
  assert.ok(lstatPaths.includes(abs('Foo/link')), 'the hop with unchanged spelling can be a link')
  assert.ok(!lstatPaths.includes(abs('Away')), 'an outside realpath is rejected before any stats')
  assert.ok(!lstatPaths.includes(abs('Short')), 'a native result with unrelated spelling is not a decoration alias')
  assert.equal(fs.paths.length, 5, 'unsafe Git paths never reach the filesystem')
})

test('a directory prefix replaced by a file cannot lend it a stale directory alias', async () => {
  const fs = filesystem({ Old: 'OLD' })
  fs.lstat = async () => ({ ...directory, isDirectory: () => false })
  assert.deepEqual(await resolveWorktreePathAliases({ fs }, root, [change('Old/removed.ts', 'deleted')]), [])
})

test('clean, cancelled, duplicated and large snapshots have bounded metadata fan-out', async () => {
  let calls = 0, running = 0, maxRunning = 0
  const fs = {
    lstat: async () => assert.fail('exact paths need only the native spelling check'),
    realpath: async (path) => {
      calls += 1
      maxRunning = Math.max(maxRunning, ++running)
      await Promise.resolve()
      running -= 1
      return path
    },
  }
  assert.deepEqual(await resolveWorktreePathAliases({ fs }, root, []), [])
  assert.deepEqual(await resolveWorktreePathAliases({ fs, signal: AbortSignal.abort() }, root, [change('a')]), [])
  assert.equal(calls, 0)
  await resolveWorktreePathAliases({ fs }, root, [change('a'), change('a', 'added'), change('a', 'modified')])
  assert.equal(calls, 1)

  calls = 0
  const many = Array.from({ length: 1000 }, (_, i) => change(`test${i}.ts`))
  assert.deepEqual(await resolveWorktreePathAliases({ fs }, root, many), [])
  assert.equal(calls, 96)
  assert.equal(maxRunning, 8)

  calls = 0
  const deep = Array.from({ length: 100 }, () => 'Mixed').join('/')
  const incomplete = {
    realpath: async () => { calls += 1; return abs(deep.toLowerCase()) },
    lstat: async () => { calls += 1; return directory },
  }
  assert.deepEqual(await resolveWorktreePathAliases({ fs: incomplete }, root, [change(deep)]), [])
  assert.equal(calls, 96, 'lstat consumes the same allowance; never publish a partly verified chain')

  const controller = new AbortController()
  calls = 0
  const cancel = { ...fs, realpath: async (path) => { controller.abort(); return fs.realpath(path) } }
  assert.deepEqual(await resolveWorktreePathAliases({ fs: cancel, signal: controller.signal }, root, many), [])
  assert.equal(calls, 1, 'abort does not schedule the rest of the batch')
})

test('real host snapshot follows Git’s spelling without changing Git paths or commands', async () => {
  const repo = realpathSync.native(mkdtempSync(join(tmpdir(), 'gp-path-aliases-')))
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  try {
    git('init', '-q')
    git('config', 'user.name', 'Tester')
    git('config', 'user.email', 'test@example.invalid')
    writeFileSync(join(repo, 'Case.txt'), 'initial\n')
    git('add', 'Case.txt')
    git('commit', '-qm', 'initial')
    // A two-step filesystem rename also works when source and target refer to
    // one directory entry. Do not use `git mv`: we need the index's old case.
    renameSync(join(repo, 'Case.txt'), join(repo, 'middle.txt'))
    renameSync(join(repo, 'middle.txt'), join(repo, 'CASE.txt'))
    writeFileSync(join(repo, 'CASE.txt'), 'changed content\n')
    writeFileSync(join(repo, 'Café.txt'), 'unicode\n')
    const commands = []
    const deps = {
      fs: createFsDeps(),
      sessions: { liveCwd: () => repo, persistedMeta: async () => undefined },
      run: { run: async (argv, options) => {
        commands.push(argv[1])
        try {
          const stdout = execFileSync(argv[0], argv.slice(1), { cwd: options.cwd, encoding: 'utf8', env: { ...process.env, ...options.env }, stdio: ['ignore', 'pipe', 'pipe'] })
          return { stdout, stderr: '', exitCode: 0, stdoutLossy: false, timedOut: false, cancelled: false }
        } catch (error) {
          return { stdout: error.stdout || '', stderr: error.stderr || '', exitCode: error.status, stdoutLossy: false, timedOut: false, cancelled: false }
        }
      } },
    }
    const sample = await snapshotForSession(deps, DEFAULT_CONFIG, 'session')
    assert.equal(sample.ok, true)
    const disk = readdirSync(repo)
    const porcelain = git('status', '--porcelain=v1', '-z', '--untracked-files=all')
    const expected = []
    if (porcelain.includes(' M Case.txt\0') && disk.includes('CASE.txt')) {
      expected.push(pair('Case.txt', 'CASE.txt'))
      assert.ok(sample.value.changes.some((item) => item.path === 'Case.txt' && item.status === 'modified'))
    }
    if (porcelain.includes('?? Café.txt\0') && disk.includes('Café.txt')) {
      expected.unshift(pair('Café.txt', 'Café.txt'))
      assert.ok(sample.value.changes.some((item) => item.path === 'Café.txt'))
    }
    assert.deepEqual(sample.value.worktreePathAliases, expected.length === 0 ? undefined : expected)
    assert.equal(commands.filter((command) => command === 'status').length, 1)
    assert.ok(commands.every((command) => ['rev-parse', 'symbolic-ref', 'status', 'rev-list', 'log', 'diff', 'remote'].includes(command)))
    if (expected.length > 0) {
      const sameGitPaths = await snapshotForSession({
        ...deps, fs: { ...deps.fs, realpath: async (path) => path },
      }, DEFAULT_CONFIG, 'session')
      assert.equal(sameGitPaths.ok, true)
      assert.deepEqual(sameGitPaths.value.changes, sample.value.changes)
      assert.equal(sameGitPaths.value.worktreePathAliases, undefined)
      assert.notEqual(sameGitPaths.value.stateFingerprint, sample.value.stateFingerprint, 'the controller must see an alias-only spelling change')
    }
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})
