import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import './_tmp-ceiling.mjs'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { createFsDeps } from '../../lib/host/fs-deps.js'
import { DEFAULT_CONFIG, resolveWorkspace } from '../../lib/host/core.js'
import { runQuery } from '../../lib/host/queries.js'
import { gitRunner, runGit } from './_git-fixture.mjs'

const normal = gitRunner()
let tmp, hub, a, b
before(async () => {
  tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'gp-workspace-partial-')))
  hub = join(tmp, 'hub'); a = join(tmp, 'a'); b = join(tmp, 'b')
  for (const dir of [hub, a, b]) mkdirSync(dir)
  for (const dir of [a, b]) await runGit(dir, ['init', '-q'])
  writeFileSync(join(hub, 'lab.code-workspace'), JSON.stringify({ folders: [{ path: '../a' }, { path: '../b' }] }))
})
after(() => {
  assert.ok(basename(tmp).startsWith('gp-workspace-partial-'))
  assert.equal(realpathSync.native(tmp), tmp)
  rmSync(tmp, { recursive: true, force: true })
})

function depsAt(run) {
  return {
    run, fs: createFsDeps(),
    sessions: { liveCwd: () => hub, persistedMeta: async () => undefined },
    codeWorkspaceCache: new Map(), rootCache: new Map(), rootNegCache: new Map(), worktreeCache: new Map(),
  }
}
const config = { ...DEFAULT_CONFIG, codeWorkspace: 'auto' }
const request = (sessionId) => ({ sessionId, query: { kind: 'repo-list' } })
const failed = (mode) => ({ exitCode: null, stdout: '', stderr: '', timedOut: mode === 'timeout', cancelled: mode === 'cancelled', stdoutLossy: false })

for (const mode of ['timeout', 'cancelled', 'spawn-failure']) {
  test(`${mode}: incomplete allow-list is not cached or treated as a definitive refusal`, async () => {
    let faulty = true
    const deps = depsAt({ run: async (argv, opts) => {
      if (faulty && opts.cwd === b && argv[1] === 'rev-parse') {
        if (mode === 'spawn-failure') throw Object.assign(new Error('injected ENOENT'), { code: 'ENOENT' })
        return failed(mode)
      }
      return normal.run(argv, opts)
    } })
    const first = await runQuery(deps, config, request('first'))
    assert.equal(first.ok, true)
    assert.deepEqual(first.value.codeWorkspace, { state: 'applied', file: join(hub, 'lab.code-workspace'), roots: 1, partial: true })
    assert.deepEqual(first.value.repos.map((row) => row.path), ['../a'])
    assert.equal(deps.codeWorkspaceCache.size, 0)
    const denied = await resolveWorkspace(deps, 'first', '../b', 'auto')
    assert.equal(denied.ok, false)
    assert.equal(denied.failure.error.code, 'invalid-repo')
    assert.equal(denied.failure.error.unverified, true)
    assert.equal(deps.rootNegCache.has(hub + '\0../b'), false, 'unanswered folders must not arm the selector negative cache')
    const known = await resolveWorkspace(deps, 'first', '../a', 'auto')
    assert.equal(known.ok, true, 'partial does not disable already certified roots')
    faulty = false
    const next = await runQuery(deps, config, request('another-session-same-cwd'))
    assert.equal(next.value.codeWorkspace.roots, 2)
    assert.equal(next.value.codeWorkspace.partial, undefined)
    assert.deepEqual(next.value.repos.map((row) => row.path), ['../a', '../b'])
    const recovered = await resolveWorkspace(deps, 'first', '../b', 'auto')
    assert.equal(recovered.ok, true, 'healthy recovery needs no TTL wait or negative-cache clearing')
    assert.equal(recovered.root, b)
  })
}

test('a cancelled request cannot seed the shared scan cache for the next request', async () => {
  const abort = new AbortController()
  const deps = depsAt({ run: async (argv, opts) => {
    if (opts.cwd === b && argv[1] === 'rev-parse') {
      abort.abort()
      return failed('cancelled')
    }
    return normal.run(argv, opts)
  } })
  const cancelled = await runQuery({ ...deps, signal: abort.signal }, config, request('cancelled'))
  assert.deepEqual(cancelled, { ok: false, error: { code: 'cancelled' } })
  assert.equal(deps.codeWorkspaceCache.size, 0)
  const healthy = await runQuery({ ...deps, run: normal }, config, request('fresh'))
  assert.equal(healthy.value.codeWorkspace.roots, 2)
  assert.equal(healthy.value.codeWorkspace.partial, undefined)
})

for (const code of ['EACCES', 'EIO']) {
  test(`${code}: an unreadable existing root stays unverified and recovers without negative-cache delay`, async () => {
    const deps = depsAt(normal)
    const base = deps.fs
    let unreadable = true
    deps.fs = { ...base, realpath: async (path) => {
      if (unreadable && path === b) throw Object.assign(new Error('unreadable'), { code })
      return base.realpath(path)
    } }
    const listed = await runQuery(deps, config, request('permissions'))
    assert.equal(listed.value.codeWorkspace.partial, true)
    const denied = await resolveWorkspace(deps, 'permissions', '../b', 'auto')
    assert.equal(denied.ok, false)
    assert.equal(denied.failure.error.unverified, true)
    assert.equal(deps.rootNegCache.has(hub + '\0../b'), false)
    const absent = await resolveWorkspace(deps, 'permissions', '../absent', 'auto')
    assert.equal(absent.ok, false)
    assert.equal(absent.failure.error.unverified, undefined, 'ENOENT is definitive even during a partial scan')
    unreadable = false
    const recovered = await resolveWorkspace(deps, 'permissions', '../b', 'auto')
    assert.equal(recovered.ok, true)
    assert.equal(recovered.root, b)
  })
}

for (const stderr of [
  'fatal: detected dubious ownership in repository at \'/tmp/b\'\n',
  'fatal: cannot chdir to \'/tmp/b\': Permission denied\n',
]) {
  test(`git refusing for a reason other than "not a repository" stays partial: ${stderr.slice(0, 32)}`, async () => {
    const cache = new Map()
    const deps = depsAt({ run: async (argv, opts) => {
      if (opts.cwd === b && argv[1] === 'rev-parse') {
        return { exitCode: 128, stdout: '', stderr, timedOut: false, cancelled: false, stdoutLossy: false }
      }
      return normal.run(argv, opts)
    } })
    deps.codeWorkspaceCache = cache
    const listed = await runQuery(deps, config, request('git-refusal'))
    assert.equal(listed.value.codeWorkspace.partial, true)
    assert.equal(cache.size, 0, 'an unexplained git failure is never cached as a complete scan')
    const denied = await resolveWorkspace(deps, 'git-refusal', '../b', 'auto')
    assert.equal(denied.failure.error.unverified, true)
    assert.equal(deps.rootNegCache.has(hub + '\0../b'), false)
  })
}

test('git answering "not a git repository" is definitive and cacheable', async () => {
  const cache = new Map()
  const deps = depsAt({ run: async (argv, opts) => {
    if (opts.cwd === b && argv[1] === 'rev-parse') {
      return { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository (or any of the parent directories): .git\n', timedOut: false, cancelled: false, stdoutLossy: false }
    }
    return normal.run(argv, opts)
  } })
  deps.codeWorkspaceCache = cache
  const listed = await runQuery(deps, config, request('not-repo'))
  assert.equal(listed.value.codeWorkspace.partial, undefined)
  assert.equal(cache.size, 1)
  const denied = await resolveWorkspace(deps, 'not-repo', '../b', 'auto')
  assert.equal(denied.failure.error.unverified, undefined)
})
