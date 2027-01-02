/**
 * Regression coverage for a session inside DSH's ssh:// workspace bridge.
 *
 * The bridge runs Git on the remote host (which prints bare POSIX paths) but
 * only accepts canonical ssh:// spellings for filesystem calls. A worktree
 * family must still be listed as healthy: its real directories are not stale,
 * and failing to translate Git's paths must not turn the list into "failed".
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fsPromises from 'node:fs/promises'
import './_tmp-ceiling.mjs'
import { createFsDeps } from '../../lib/host/fs-deps.js'
import { listSessionRepos } from '../../lib/host/index.js'

const SID = 'ssh-session'
const ALIAS = 'devbox'
const MAIN_BARE = '/srv/projects/marker'
const LINKED_BARE = [
  '/srv/projects/marker-cross-dataset-move',
  '/srv/projects/marker-docs-backends-single-source',
]
const LINKED_BRANCHES = ['feat/cross-dataset-move', 'docs-backends-single-source']
const REMOTE = `ssh://${ALIAS}`
const MAIN = `${REMOTE}${MAIN_BARE}`
const LINKED = LINKED_BARE.map((path) => `${REMOTE}${path}`)

function enoent(path) {
  return Object.assign(new Error(`ENOENT: no such file or directory, '${path}'`), { code: 'ENOENT' })
}

/** A virtual remote filesystem. Bare /media paths deliberately fail: node:fs
 * only routes canonical ssh:// spellings to this host's SFTP bridge. */
function remoteFs({ missing = [] } = {}) {
  const dirs = new Set([MAIN, `${MAIN}/.git`, `${MAIN}/.git/worktrees`])
  const files = new Map([
    [`${MAIN}/.git/HEAD`, 'ref: refs/heads/main\n'],
    [`${MAIN}/.git/commondir`, '../..\n'],
  ])
  for (let i = 0; i < LINKED.length; i++) {
    const root = LINKED[i]
    if (missing.includes(root)) continue
    const id = root.slice(MAIN.length + 1)
    const record = `${MAIN}/.git/worktrees/${id}`
    dirs.add(root)
    dirs.add(record)
    files.set(`${root}/.git`, `gitdir: ${MAIN_BARE}/.git/worktrees/${id}\n`)
    files.set(`${record}/gitdir`, `${root}/.git\n`)
    files.set(`${record}/HEAD`, 'ref: refs/heads/main\n')
    files.set(`${record}/commondir`, '../..\n')
  }
  const entry = (path, isDirectory) => ({
    isDirectory: () => isDirectory,
    isFile: () => !isDirectory,
    isSymbolicLink: () => false,
  })
  return {
    realpath: async (path) => {
      if (!dirs.has(path) && !files.has(path)) throw enoent(path)
      return path
    },
    stat: async (path) => {
      if (dirs.has(path)) return entry(path, true)
      if (files.has(path)) return entry(path, false)
      throw enoent(path)
    },
    lstat: async (path) => {
      if (dirs.has(path)) return entry(path, true)
      if (files.has(path)) return entry(path, false)
      throw enoent(path)
    },
    readdir: async (path) => {
      if (!dirs.has(path)) throw enoent(path)
      return []
    },
    readFile: async (path) => {
      const text = files.get(path)
      if (text === undefined) throw enoent(path)
      return new TextEncoder().encode(text)
    },
    symlinkTarget: async () => null,
    remove: async () => { throw new Error('unused in repo-list') },
    writeExclusive: async () => { throw new Error('unused in repo-list') },
    rename: async () => { throw new Error('unused in repo-list') },
    unlink: async () => { throw new Error('unused in repo-list') },
    writable: async () => true,
  }
}

/** Older remote Git (2.34.1): no `-z` support and no `prunable` annotation in
 * the newline porcelain output. */
function oldRemoteGit() {
  const infos = [
    { path: MAIN_BARE, branch: 'main', sha: '1111111111111111111111111111111111111111' },
    ...LINKED.map((path, index) => ({
      path: LINKED_BARE[index],
      branch: LINKED_BRANCHES[index],
      sha: '2222222222222222222222222222222222222222',
    })),
  ]
  const porcelain = infos.map((info) => [
    `worktree ${info.path}`,
    `HEAD ${info.sha}`,
    `branch refs/heads/${info.branch}`,
    '',
  ].join('\n')).join('\n') + '\n'
  const ok = (stdout) => ({ exitCode: 0, stdout, stderr: '', cancelled: false, timedOut: false, stdoutLossy: false })
  const fail = (stderr, exitCode = 1) => ({ exitCode, stdout: '', stderr, cancelled: false, timedOut: false, stdoutLossy: false })
  const bareCwd = (cwd) => {
    if (cwd.startsWith(`${REMOTE}/`)) return cwd.slice(REMOTE.length)
    if (cwd.startsWith('/')) return cwd
    return null
  }
  const topOf = (cwd) => {
    const match = [MAIN_BARE, ...LINKED_BARE].find((top) => cwd === top || cwd.startsWith(`${top}/`))
    return match === undefined ? null : match
  }
  return {
    run: async (argv, options) => {
      const cwd = bareCwd(options.cwd)
      if (cwd === null) return fail('fatal: not a git repository (or any of the parent directories): .git', 128)
      const top = topOf(cwd)
      if (top === null) return fail('fatal: not a git repository (or any of the parent directories): .git', 128)
      if (argv[1] === 'rev-parse' && argv[2] === '--show-toplevel') return ok(`${top}\n`)
      if (argv[1] === 'rev-parse' && argv[2] === '--git-common-dir') return ok('.git\n')
      if (argv[1] === 'worktree' && argv[2] === 'list' && argv.includes('-z')) {
        return fail("error: unknown switch `z'\nusage: git worktree list [<options>]", 129)
      }
      if (argv[1] === 'worktree' && argv[2] === 'list') {
        return ok(porcelain)
      }
      return fail(`unexpected git command in repo-list test: ${argv.join(' ')}`)
    },
  }
}

function depsFor(fs, run) {
  return {
    run,
    fs,
    sessions: { liveCwd: () => MAIN, persistedMeta: async () => undefined },
    worktreeCache: new Map(),
    rootNegCache: new Map(),
    codeWorkspaceCache: new Map(),
    environmentCache: new Map(),
  }
}

test('filesystem deps resolve bridge helpers installed after the module loaded', async () => {
  const fs = createFsDeps()
  const originalRealpath = fsPromises.realpath
  const originalStat = fsPromises.stat
  try {
    fsPromises.realpath = async (path) => path === MAIN ? `${REMOTE}/bridged` : originalRealpath(path)
    fsPromises.stat = async (path) => path === MAIN ? { bridged: true } : originalStat(path)
    assert.equal(await fs.realpath(MAIN), `${REMOTE}/bridged`, 'realpath follows the live bridge, even when the factory ran earlier')
    assert.deepEqual(await fs.stat(MAIN), { bridged: true }, 'stat follows the live bridge after a late install')
  } finally {
    fsPromises.realpath = originalRealpath
    fsPromises.stat = originalStat
  }
})

test('ssh:// worktrees Git reports as bare remote paths are live, not stale', async () => {
  const listed = await listSessionRepos(depsFor(remoteFs(), oldRemoteGit()), SID, true, undefined, 'off')
  assert.equal(listed.ok, true, JSON.stringify(listed))
  assert.equal(listed.value.worktrees, 'ok', 'the common-dir probe answered; no checkouts are unconfirmed')
  assert.equal(listed.value.cwd, MAIN, 'the list keeps the canonical ssh:// cwd')
  assert.deepEqual(listed.value.repos.map((repo) => ({ path: repo.path, role: repo.role, branch: repo.branch, disabled: repo.disabled })), [
    { path: '', role: 'main', branch: 'main', disabled: undefined },
    { path: '../marker-cross-dataset-move', role: 'linked', branch: 'feat/cross-dataset-move', disabled: undefined },
    { path: '../marker-docs-backends-single-source', role: 'linked', branch: 'docs-backends-single-source', disabled: undefined },
  ])
  for (const repo of listed.value.repos) assert.ok(repo.root.startsWith(`${REMOTE}/`), `root is canonical: ${repo.root}`)
})

test('a remote worktree whose directory is really gone still says stale without failing the list', async () => {
  const gone = LINKED[1]
  const listed = await listSessionRepos(depsFor(remoteFs({ missing: [gone] }), oldRemoteGit()), SID, true, undefined, 'off')
  assert.equal(listed.ok, true, JSON.stringify(listed))
  assert.equal(listed.value.worktrees, 'ok', 'one genuinely missing checkout does not make every family unconfirmed')
  const rows = listed.value.repos
  const live = rows.find((repo) => repo.root === LINKED[0])
  const stale = rows.find((repo) => repo.root === gone)
  assert.ok(live, 'the existing linked worktree stays listed')
  assert.equal(live.disabled, undefined, 'the existing linked worktree stays selectable')
  assert.ok(stale, 'the missing linked worktree stays listed')
  assert.equal(stale.disabled, 'stale', 'only the missing directory is marked stale')
})
