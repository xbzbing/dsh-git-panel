/**
 * DSH workspace environment as a repository source (ADR-0049).
 *
 * The environment is read by the host (workspaceRegistry) and certified with
 * the same realpath + `git rev-parse --show-toplevel` rule the `.code-workspace`
 * folders use. Its directories are an extra explicit source of repository
 * anchors — they do not move the session and are not a follow target.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import './_tmp-ceiling.mjs'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFsDeps } from '../../lib/host/fs-deps.js'
import { canAddressCheckout, listSessionRepos, resolveWorkspace } from '../../lib/host/core.js'
import { workspaceEnvironmentReader } from '../../lib/host/environment.js'
import { repoDirEnvironment } from '../../lib/host/repos.js'
import { gitRunner, runGit } from './_git-fixture.mjs'

const SID = 'environment-session'
let tmp
let hub
let repoA
let repoB
let repoC
let repoD
let wtA
let plain

async function initRepo(dir) {
  mkdirSync(dir, { recursive: true })
  await runGit(dir, ['init', '-q', '-b', 'main'])
  await runGit(dir, ['config', 'user.email', 't@t.co'])
  await runGit(dir, ['config', 'user.name', 'Tester'])
  await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
}

before(async () => {
  tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'gp-env-repos-')))
  hub = join(tmp, 'hub')
  repoA = join(tmp, 'repo-a')
  repoB = join(tmp, 'repo-b')
  repoC = join(tmp, 'repo-c')
  repoD = join(tmp, 'repo-d')
  wtA = join(tmp, 'wt-a')
  plain = join(tmp, 'plain')
  mkdirSync(hub)
  mkdirSync(plain)
  await initRepo(repoA)
  await initRepo(repoB)
  await initRepo(repoC)
  await initRepo(repoD)
  // A worktree pool makes the family probe run for the external anchor, as it
  // does for a `.code-workspace` root (ADR-0035).
  mkdirSync(join(repoA, '.agents', 'worktrees'), { recursive: true })
  await runGit(repoA, ['worktree', 'add', '-q', '-b', 'wt-a', wtA])
})

after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

/** A deps face locked to the hub cwd with the environment reader under test. */
function depsAt(environment, cwd = hub) {
  return {
    run: gitRunner(),
    fs: createFsDeps(),
    sessions: { liveCwd: () => cwd, persistedMeta: async () => undefined },
    workspaceEnvironment: () => environment,
    environmentCache: new Map(),
    rootCache: new Map(),
    rootNegCache: new Map(),
    worktreeCache: new Map(),
  }
}

const env = (updatedAt, directories) => ({ environmentId: 'env-1', updatedAt, directories })

test('an environment lists its work-tree tops and their worktree families', async () => {
  const deps = depsAt(env('t1', [repoA, repoB]))
  const listed = await listSessionRepos(deps, SID, true)
  assert.equal(listed.ok, true)
  assert.deepEqual(
    listed.value.repos.map((row) => [row.path, row.kind, row.role]),
    [
      ['../repo-a', 'environment', 'repo'],
      ['../wt-a', 'nested', 'linked'],
      ['../repo-b', 'environment', 'repo'],
    ],
  )
  assert.equal(listed.value.repos[1].anchorPath, '../repo-a')
  assert.equal(listed.value.repos[1].disabled, undefined, 'the environment anchor certifies its own family')
  assert.deepEqual(listed.value.workspaceEnvironment, { roots: 2 })
  assert.equal(listed.value.repos.some((row) => row.path === '../repo-c'), false, 'an unlisted sibling is not a row')
})

test('the environment door admits only the listed roots', async () => {
  const deps = depsAt(env('t1', [repoA, repoB]))
  assert.deepEqual(await resolveWorkspace(deps, SID, '../repo-a'), { ok: true, root: repoA })
  assert.deepEqual(await resolveWorkspace(deps, SID, '../repo-b'), { ok: true, root: repoB })
  assert.deepEqual(await resolveWorkspace(deps, SID, '../wt-a'), { ok: true, root: wtA }, 'a certified family checkout is reachable')
  const refused = await resolveWorkspace(deps, SID, '../repo-c')
  assert.equal(refused.ok, false)
  assert.equal(refused.failure.error.code, 'invalid-repo')
  assert.equal(refused.failure.error.unverified, undefined, 'a complete environment makes the refusal definitive')
})

test('the door is separate from the .code-workspace allow-list', async () => {
  const fs = createFsDeps()
  assert.deepEqual(await repoDirEnvironment(fs, hub, '../repo-a', [repoA]), { ok: true, dir: repoA })
  assert.deepEqual(await repoDirEnvironment(fs, hub, '../repo-c', [repoA]), { ok: false })
  for (const bad of ['', 'repo-a', '..', '../repo-a/.git', repoA]) {
    assert.deepEqual(await repoDirEnvironment(fs, hub, bad, [repoA]), { ok: false }, 'must refuse ' + JSON.stringify(bad))
  }
})

test('an environment directory that is not a work-tree top contributes no row', async () => {
  const deps = depsAt(env('t1', [repoA, plain]))
  const listed = await listSessionRepos(deps, SID, true)
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.value.repos.map((row) => row.path), ['../repo-a', '../wt-a'])
  assert.deepEqual(listed.value.workspaceEnvironment, { roots: 1 })
})

test('editing the environment invalidates the list and the doors at once', async () => {
  let current = env('t1', [repoA, repoB])
  const deps = depsAt(undefined)
  deps.workspaceEnvironment = () => current
  const first = await listSessionRepos(deps, SID, true)
  assert.equal(first.ok, true)
  assert.equal(first.value.repos.some((row) => row.path === '../repo-b'), true)

  current = env('t2', [repoA, repoC])
  const second = await listSessionRepos(deps, SID, true)
  assert.equal(second.ok, true)
  assert.equal(second.value.repos.some((row) => row.path === '../repo-b'), false)
  assert.equal(second.value.repos.some((row) => row.path === '../repo-c'), true)
  assert.equal(second.value.repos.some((row) => row.path === '../wt-a'), true, 'the unchanged anchor keeps its family')

  const refused = await resolveWorkspace(deps, SID, '../repo-b')
  assert.equal(refused.ok, false)
  assert.equal(refused.failure.error.code, 'invalid-repo')
})

test('an unanswered environment directory makes the source partial, not authoritative', async () => {
  const normal = gitRunner()
  const deps = depsAt(env('t1', [repoA, repoD]))
  let missingProbes = 0
  deps.run = { run: async (argv, opts) => {
    if (opts.cwd === repoD && argv.includes('rev-parse') && argv.includes('--show-toplevel')) {
      missingProbes += 1
      return { exitCode: null, stdout: '', stderr: '', timedOut: true, cancelled: false, stdoutLossy: false }
    }
    return normal.run(argv, opts)
  } }
  const listed = await listSessionRepos(deps, SID, true)
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.value.workspaceEnvironment, { roots: 1, partial: true })
  assert.equal(listed.value.repos.some((row) => row.path === '../repo-a'), true)
  assert.equal(deps.environmentCache.size, 1, 'an unanswered scan is cached briefly')
  assert.equal(deps.environmentCache.values().next().value.partial, true)
  const cached = await listSessionRepos(deps, SID, true)
  assert.deepEqual(cached.value.workspaceEnvironment, { roots: 1, partial: true })
  assert.equal(missingProbes, 1, 'the short-lived partial cache does not respawn git')

  const refused = await resolveWorkspace(deps, SID, '../repo-c')
  assert.equal(refused.ok, false)
  assert.equal(refused.failure.error.code, 'invalid-repo')
  assert.equal(refused.failure.error.unverified, true, 'the environment door did not get to answer')
})

test('a directory that no longer exists is a definitive absence', async () => {
  const deps = depsAt(env('t1', [repoA, join(tmp, 'gone')]))
  const listed = await listSessionRepos(deps, SID, true)
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.value.workspaceEnvironment, { roots: 1 })
  assert.equal(listed.value.repos.some((row) => row.path === '../repo-a'), true)
  const refused = await resolveWorkspace(deps, SID, '../repo-c')
  assert.equal(refused.ok, false)
  assert.equal(refused.failure.error.unverified, undefined)
})

test('a cached environment root is revalidated before its window ends', async () => {
  const base = join(tmp, 'cache-case')
  const root = join(base, 'first')
  await initRepo(root)
  const deps = depsAt(env('t1', [root]))
  const first = await listSessionRepos(deps, SID, true)
  assert.equal(first.ok, true)
  assert.equal(first.value.repos.some((row) => row.kind === 'environment'), true)
  assert.equal(deps.environmentCache.size, 1)
  rmSync(root, { recursive: true, force: true })
  const second = await listSessionRepos(deps, SID, true)
  assert.equal(second.ok, true)
  assert.equal(second.value.repos.some((row) => row.kind === 'environment'), false, 'the cache hit re-checks realpath')
  assert.deepEqual(second.value.workspaceEnvironment, { roots: 0 })
  const refused = await resolveWorkspace(deps, SID, '../cache-case/first')
  assert.equal(refused.ok, false)
  assert.equal(refused.failure.error.unverified, undefined)
})

test('a host without an environment source keeps the old list', async () => {
  const deps = depsAt(undefined)
  const listed = await listSessionRepos(deps, SID, true)
  assert.equal(listed.ok, true)
  assert.equal(listed.value.workspaceEnvironment, undefined)
  assert.equal(listed.value.repos.some((row) => row.kind === 'environment'), false)
})

test('a workspace environment reader filters resources and follows a subagent creator', () => {
  const registry = {
    resolveBySession: (id) => (id === 'parent' ? { defaultEnvironmentId: 'env-1' } : undefined),
    environments: {
      get: (id) => id === 'env-1'
        ? {
          id,
          updatedAt: 't1',
          resources: [
            { kind: 'dir', path: repoA },
            { kind: 'dir', path: repoA },
            { kind: 'other', path: repoC },
            { kind: 'dir', path: '' },
            { kind: 'dir', path: repoB },
          ],
        }
        : undefined,
    },
  }
  const sessions = {
    get: (id) => id === 'parent' ? { header: {} } : id === 'child' || id === 'grandchild'
      ? { header: { origin: 'subagent', parentSession: id === 'child' ? 'parent' : 'child' } }
      : id === 'orphan'
        ? { header: { origin: 'subagent', parentSession: 'missing' } }
        : undefined,
  }
  const read = workspaceEnvironmentReader((key) => (key === 'workspaceRegistry' ? registry : undefined), sessions)
  assert.deepEqual(read('parent'), { environmentId: 'env-1', updatedAt: 't1', directories: [repoA, repoB] })
  assert.deepEqual(read('child'), { environmentId: 'env-1', updatedAt: 't1', directories: [repoA, repoB] })
  assert.deepEqual(read('grandchild'), { environmentId: 'env-1', updatedAt: 't1', directories: [repoA, repoB] })
  assert.equal(read('orphan'), undefined)
  assert.equal(read('unknown'), undefined)
  assert.equal(workspaceEnvironmentReader(() => undefined, sessions)('parent'), undefined)
})

test('the reader uses the recorded environment instead of a moved workspace default', () => {
  const environments = new Map([
    ['env-old', { id: 'env-old', updatedAt: 't1', resources: [{ kind: 'dir', path: repoA }] }],
    ['env-new', { id: 'env-new', updatedAt: 't2', resources: [{ kind: 'dir', path: repoB }] }],
  ])
  const registry = {
    resolveBySession: (id) => (id === 'moved' || id === 'fork' ? { defaultEnvironmentId: 'env-new' } : undefined),
    environments: { get: (id) => environments.get(id) },
  }
  const recorded = (value) => ({
    header: { origin: 'subagent', parentSession: 'creator' },
    readonlyView: () => ({ getState: (key) => key === 'environment' ? { value } : undefined }),
  })
  const sessions = {
    get: (id) => id === 'moved' || id === 'fork' ? recorded({ id: 'env-old' }) : undefined,
  }
  const read = workspaceEnvironmentReader((key) => key === 'workspaceRegistry' ? registry : undefined, sessions)
  assert.equal(read('moved')?.environmentId, 'env-old')
  assert.equal(read('fork')?.environmentId, 'env-old', 'a fork inherits the copied record')

  // A recorded environment that no longer exists is not replaced by the
  // workspace's current default.
  const missing = workspaceEnvironmentReader(
    (key) => key === 'workspaceRegistry' ? { ...registry, environments: { get: () => undefined } } : undefined,
    sessions,
  )
  assert.equal(missing('moved'), undefined)

  // A failed projection is unknown, not permission to guess.
  const broken = {
    get: (id) => id === 'moved' ? { header: {}, readonlyView: () => ({ getState: () => ({ value: null, meta: { error: true } }) }) } : undefined,
  }
  assert.equal(workspaceEnvironmentReader((key) => key === 'workspaceRegistry' ? registry : undefined, broken)('moved'), undefined)
})

test('an unrecorded subagent inherits only from a live creator with a record', () => {
  const registry = {
    resolveBySession: () => undefined,
    environments: {
      get: (id) => id === 'env-1' ? { id, updatedAt: 't1', resources: [{ kind: 'dir', path: repoA }] } : undefined,
    },
  }
  const unrecorded = {
    header: { origin: 'subagent', parentSession: 'creator' },
    readonlyView: () => ({ getState: (key) => key === 'environment' ? { value: null } : undefined }),
  }
  const recorded = (value) => ({
    header: {},
    readonlyView: () => ({ getState: (key) => key === 'environment' ? { value } : undefined }),
  })
  const creator = recorded({ id: 'env-1' })
  let creatorLive = true
  const sessions = { get: (id) => id === 'child' ? unrecorded : id === 'creator' ? creator : undefined }
  const read = workspaceEnvironmentReader((key) => key === 'workspaceRegistry' ? registry
    : key === 'agents' ? { get: (id) => id === 'creator' && creatorLive ? { session: creator } : undefined } : undefined, sessions)
  assert.equal(read('child')?.environmentId, 'env-1')
  creatorLive = false
  assert.equal(read('child'), undefined, 'a creator without a live Agent does not grant its record')
})

test('an unrecorded workspace session falls back to the default, but a missing live session does not', () => {
  const registry = {
    resolveBySession: () => ({ defaultEnvironmentId: 'env-1' }),
    environments: {
      get: (id) => id === 'env-1' ? { id, updatedAt: 't1', resources: [{ kind: 'dir', path: repoA }] } : undefined,
    },
  }
  const fresh = {
    header: {},
    readonlyView: () => ({ getState: (key) => key === 'environment' ? { value: null } : undefined }),
  }
  const read = workspaceEnvironmentReader(
    (key) => key === 'workspaceRegistry' ? registry : undefined,
    { get: (id) => id === 'fresh' ? fresh : undefined },
  )
  assert.equal(read('fresh')?.environmentId, 'env-1')
  assert.equal(read('missing'), undefined, 'no live Session means the record cannot be checked')
})

test('a malformed non-null environment projection is no source, not an unrecorded one', () => {
  const registry = {
    resolveBySession: () => ({ defaultEnvironmentId: 'env-1' }),
    environments: {
      get: (id) => id === 'env-1' ? { id, updatedAt: 't1', resources: [{ kind: 'dir', path: repoA }] } : undefined,
    },
  }
  for (const malformed of [{}, { id: 123 }, { id: '' }, 'env-1', [], undefined]) {
    const broken = {
      header: {},
      readonlyView: () => ({ getState: (key) => key === 'environment' ? { value: malformed } : undefined }),
    }
    const read = workspaceEnvironmentReader(
      (key) => key === 'workspaceRegistry' ? registry : undefined,
      { get: (id) => id === 'broken' ? broken : undefined },
    )
    assert.equal(read('broken'), undefined, `must not fall back for ${JSON.stringify(malformed)}`)
  }
})

test('the environment can address a checkout only through a certified family', async () => {
  const deps = depsAt(env('t1', [repoA]))
  assert.equal(await canAddressCheckout(deps, SID, hub, 'off', wtA), true)
  assert.equal(await canAddressCheckout(deps, SID, hub, 'off', repoC), false)
})

test('an environment root already discovered as nested still certifies its family', async () => {
  const hub2 = join(tmp, 'overlap-hub')
  const inner = join(hub2, 'overlap-inner')
  const linked = join(tmp, 'overlap-wt')
  mkdirSync(hub2)
  await initRepo(inner)
  mkdirSync(join(inner, '.agents', 'worktrees'), { recursive: true })
  await runGit(inner, ['worktree', 'add', '-q', '-b', 'topic', linked])
  const deps = depsAt(env('t1', [inner]), hub2)
  const listed = await listSessionRepos(deps, SID, true)
  assert.equal(listed.ok, true)
  const anchor = listed.value.repos.find((row) => row.root === inner)
  assert.equal(anchor?.kind, 'nested', 'the earlier scan keeps its display provenance')
  const family = listed.value.repos.find((row) => row.root === linked)
  assert.ok(family, 'the environment anchor lists its linked worktree')
  assert.equal(family.disabled, undefined, 'the list and the door agree on certification')
  const resolved = await resolveWorkspace(deps, SID, '../overlap-wt')
  assert.equal(resolved.ok, true, JSON.stringify(resolved))
})

test('an unanswered environment family does not become a definitive refusal in a hub', async () => {
  const normal = gitRunner()
  const deps = depsAt(env('t1', [repoA]))
  deps.run = { run: async (argv, opts) => {
    if (opts.cwd === repoA && argv.includes('worktree')) {
      return { exitCode: null, stdout: '', stderr: '', timedOut: true, cancelled: false, stdoutLossy: false }
    }
    return normal.run(argv, opts)
  } }
  const listed = await listSessionRepos(deps, SID, true)
  assert.equal(listed.ok, true)
  assert.equal(listed.value.worktrees, 'failed')
  const refused = await resolveWorkspace(deps, SID, '../repo-c')
  assert.equal(refused.ok, false)
  assert.equal(refused.failure.error.code, 'invalid-repo')
  assert.equal(refused.failure.error.unverified, true, 'the environment family did not answer')
})

test('a cached root that loses its git marker is removed, not offered as selectable', async () => {
  const root = join(tmp, 'cache-marker')
  await initRepo(root)
  const deps = depsAt(env('t1', [root]))
  const first = await listSessionRepos(deps, SID, true)
  assert.equal(first.ok, true)
  assert.equal(first.value.repos.some((row) => row.root === root), true)
  rmSync(join(root, '.git'), { recursive: true, force: true })
  const second = await listSessionRepos(deps, SID, true)
  assert.equal(second.ok, true)
  assert.equal(second.value.repos.some((row) => row.root === root), false)
  assert.deepEqual(second.value.workspaceEnvironment, { roots: 0 })
  const refused = await resolveWorkspace(deps, SID, '../cache-marker')
  assert.equal(refused.ok, false)
  assert.equal(refused.failure.error.unverified, undefined)
})

test('the environment cache key includes the ordered directory list', async () => {
  let current = env('t1', [repoA])
  const deps = depsAt(undefined)
  deps.workspaceEnvironment = () => current
  const first = await listSessionRepos(deps, SID, true)
  assert.equal(first.ok, true)
  assert.equal(first.value.repos.some((row) => row.kind === 'environment' && row.root === repoA), true)
  current = env('t1', [repoB])
  const second = await listSessionRepos(deps, SID, true)
  assert.equal(second.ok, true)
  assert.equal(second.value.repos.some((row) => row.kind === 'environment' && row.root === repoB), true)
  assert.equal(second.value.repos.some((row) => row.root === repoA), false)
})

test('a cancelled request stops the environment scan and returns cancelled', async () => {
  const normal = gitRunner()
  const controller = new AbortController()
  let probes = 0
  const deps = depsAt(env('t1', Array(10).fill(repoA)))
  deps.signal = controller.signal
  deps.run = { run: async (argv, opts) => {
    if (argv.includes('rev-parse') && argv.includes('--show-toplevel') && opts.cwd === repoA) {
      probes += 1
      if (probes === 1) controller.abort()
    }
    return normal.run(argv, opts)
  } }
  const listed = await listSessionRepos(deps, SID, true)
  assert.equal(listed.ok, false)
  assert.equal(listed.error.code, 'cancelled')
  assert.ok(probes < 10, 'later batches were not started')
  assert.equal(deps.environmentCache.size, 0, 'a cancelled scan is not cached')
})

test('an environment resource list over the attempt ceiling stays partial', async () => {
  const missing = Array.from({ length: 201 }, (_, index) => join(tmp, `missing-env-${index}`))
  const deps = depsAt(env('t1', missing))
  const listed = await listSessionRepos(deps, SID, true)
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.value.workspaceEnvironment, { roots: 0, partial: true })
  assert.equal(deps.environmentCache.size, 1)
  assert.equal(deps.environmentCache.values().next().value.partial, true)
})

test('a partial environment cache expires after its short window', async () => {
  const missing = Array.from({ length: 201 }, (_, index) => join(tmp, `expire-env-${index}`))
  const deps = depsAt(env('t1', missing))
  const realpath = deps.fs.realpath
  let calls = 0
  deps.fs.realpath = async (path) => {
    if (missing.includes(path)) calls += 1
    return realpath(path)
  }
  const first = await listSessionRepos(deps, SID, true)
  assert.deepEqual(first.value.workspaceEnvironment, { roots: 0, partial: true })
  const afterFirst = calls
  const cached = await listSessionRepos(deps, SID, true)
  assert.deepEqual(cached.value.workspaceEnvironment, { roots: 0, partial: true })
  assert.equal(calls, afterFirst, 'a hit within the partial window does not re-probe environment directories')
  const [[key, entry]] = [...deps.environmentCache.entries()]
  deps.environmentCache.set(key, { ...entry, at: 0 })
  const expired = await listSessionRepos(deps, SID, true)
  assert.deepEqual(expired.value.workspaceEnvironment, { roots: 0, partial: true })
  assert.ok(calls > afterFirst, 'the expired partial cache rescans')
})
