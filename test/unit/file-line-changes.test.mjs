import './_tmp-ceiling.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CONFIG, runQuery } from '../../lib/host/index.js'
import { createFsDeps } from '../../lib/host/fs-deps.js'
import { FILE_LINE_CHANGES_MAX_BYTES, FILE_LINE_CHANGES_MAX_LINES } from '../../lib/host/types.js'
import { isWorktreePathAlias } from '../../lib/host/worktree-path-aliases.js'
import { gitRunner } from './_git-fixture.mjs'
import { linkOrSkip } from './_fs-helpers.mjs'

function fixture(t, init = true) {
  const tmp = mkdtempSync(join(tmpdir(), 'gp-file-gutter-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const root = realpathSync.native(tmp)
  const git = (...argv) => execFileSync('git', argv, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const write = (path, bytes) => writeFileSync(join(root, path), bytes)
  const calls = []
  const runner = gitRunner()
  const deps = { run: { run: (argv, opts) => { calls.push({ argv, opts }); return runner.run(argv, opts) } },
    fs: createFsDeps(), sessions: { liveCwd: () => root, persistedMeta: async () => undefined } }
  if (init) {
    git('init', '-q', '-b', 'main')
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'git-gutter@example.invalid')
    git('config', 'core.autocrlf', 'false')
    git('config', 'commit.gpgsign', 'false')
  }
  const query = (path, options = { includeLineChanges: true }) => runQuery(deps, DEFAULT_CONFIG, {
    sessionId: 'file-gutter', query: { kind: 'file-content', path, ...options },
  })
  const read = async (...args) => {
    const result = await query(...args)
    assert.equal(result.ok, true, JSON.stringify(result))
    return result.value
  }
  const commit = () => { git('add', '--all'); git('commit', '-qm', 'baseline'); return git('rev-parse', 'HEAD') }
  return { root, git, write, commit, read, query, calls, deps }
}

test('file-content opts in and compares one returned buffer against HEAD, not the index', async (t) => {
  const f = fixture(t)
  const path = '[notes].txt'
  f.write(path, 'a\nb\nc\nd\ne\n')
  const head = f.commit()
  f.write(path, 'a\nstaged\nc\nd\ne\n')
  f.git('add', '--', path)
  f.write(path, 'a\nb\nunstaged\nd\ne\n')
  const plain = await f.read(path, {})
  assert.equal(plain.lineChanges, undefined)
  assert.equal(plain.lineChangesUnavailable, undefined)
  assert.ok(f.calls.every(({ argv }) => !argv.includes('ls-tree')))
  const inReply = 'a\nb\nunstaged\nd\ne\n'
  let reads = 0
  const realRead = f.deps.fs.readFile
  f.deps.fs.readFile = async (file) => {
    const bytes = await realRead(file)
    if (file === join(f.root, path)) {
      reads++
      f.write(path, 'after the read\n')
    }
    return bytes
  }
  const value = await f.read(path)
  assert.equal(value.content, inReply)
  assert.equal(reads, 1)
  assert.equal(value.lineChangesHead, head)
  assert.equal(value.lineChangesUnavailable, undefined)
  assert.deepEqual(value.lineChanges, [{ kind: 'modified', start: 3, count: 1 }])
  const blob = f.calls.find(({ argv }) => argv.includes('cat-file'))
  assert.equal(blob.opts.cwd, f.root)
  assert.equal(blob.opts.env.GIT_NO_LAZY_FETCH, '1')
  assert.equal(blob.opts.spill, false)
  assert.equal(blob.opts.collectMaxBytes, Buffer.byteLength('a\nb\nc\nd\ne\n') + 1)
})

test('a precomposed Git record can mark the verified native spelling', async (t) => {
  const f = fixture(t)
  f.git('config', 'core.precomposeunicode', 'true')
  const gitPath = 'Café.md'
  const path = gitPath.normalize('NFD')
  f.write(path, 'before\n')
  const head = f.commit()
  if (f.git('ls-files', '-z', '--', path) !== `${gitPath}\0`) {
    t.skip('Git/filesystem do not precompose this path'); return
  }
  f.write(path, 'after\n')
  const value = await f.read(path)
  assert.equal(value.content, 'after\n')
  assert.equal(value.lineChangesHead, head)
  assert.deepEqual(value.lineChanges, [{ kind: 'modified', start: 1, count: 1 }])
  f.git('rm', '--cached', '--', gitPath)
  f.write('.gitignore', `${gitPath}\n`)
  const ignored = await f.read(path)
  assert.equal(ignored.content, 'after\n')
  assert.equal(ignored.lineChanges, undefined)
  f.write('.gitignore', '')
  const nativeRealpath = f.deps.fs.realpath
  let aliasLookup = false
  f.deps.fs.realpath = (target) => {
    if (target !== join(f.root, gitPath)) return nativeRealpath(target)
    aliasLookup = true
    return new Promise(() => {})
  }
  let guard
  try {
    const timed = await Promise.race([f.read(path), new Promise((_, reject) => {
      guard = setTimeout(() => reject(new Error('alias lookup held the preview past its deadline')), 5000)
    })])
    assert.equal(aliasLookup, true)
    assert.equal(timed.content, 'after\n')
    assert.equal(timed.lineChangesUnavailable, true)
  } finally { clearTimeout(guard) }
})

test('spelling proof rejects distinct entries and folding-equivalent links', async (t) => {
  const f = fixture(t)
  const gitPath = 'Café.md'
  const path = gitPath.normalize('NFD')
  const actual = join(f.root, path)
  const distinct = { fs: { realpath: async (input) => input,
    lstat: async () => ({ isSymbolicLink: () => false, isDirectory: () => false }) } }
  assert.equal(await isWorktreePathAlias(distinct, f.root, gitPath, path), false)
  const alias = { fs: { ...distinct.fs, realpath: async () => actual } }
  assert.equal(await isWorktreePathAlias(alias, f.root, gitPath, path), true)
  const link = { fs: { ...alias.fs, lstat: async () => ({ isSymbolicLink: () => true, isDirectory: () => false }) } }
  assert.equal(await isWorktreePathAlias(link, f.root, gitPath, path), false)
})

test('source ranges include start, middle, and end deletion anchors without phantom final rows', async (t) => {
  const f = fixture(t)
  f.write('notes.txt', 'top\na\nmid\nb\nend\n')
  f.commit()
  f.write('notes.txt', 'a\nb\n')
  assert.deepEqual((await f.read('notes.txt')).lineChanges, [
    { kind: 'deleted', after: 0, count: 1 },
    { kind: 'deleted', after: 1, count: 1 },
    { kind: 'deleted', after: 2, count: 1 },
  ])
  f.write('notes.txt', '')
  assert.deepEqual((await f.read('notes.txt')).lineChanges, [{ kind: 'deleted', after: 0, count: 5 }])
  f.write('notes.txt', 'top\na\nmid\nb\nend')
  assert.deepEqual((await f.read('notes.txt')).lineChanges, [{ kind: 'modified', start: 5, count: 1 }])
  f.write('notes.txt', 'top\r\na\r\nmid\r\nb\r\nend\r\n')
  assert.deepEqual((await f.read('notes.txt')).lineChanges, [])
})

test('a commit during the read does not change the sampled baseline or its token', async (t) => {
  const f = fixture(t)
  f.write('notes.txt', 'base\n')
  const head = f.commit()
  f.write('notes.txt', 'next\n')
  const next = f.commit()
  assert.notEqual(next, head)
  f.git('update-ref', 'refs/heads/main', head, next)
  const run = f.deps.run.run
  f.deps.run.run = (argv, opts) => {
    // Move the fixture's ref after HEAD was sampled without starting multiple
    // Git commands inside the optional comparison's short real-time budget.
    if (argv.includes('ls-tree')) f.write('.git/refs/heads/main', `${next}\n`)
    return run(argv, opts)
  }
  const value = await f.read('notes.txt')
  assert.equal(f.git('rev-parse', 'HEAD'), next)
  assert.equal(value.content, 'next\n')
  assert.equal(value.lineChangesHead, head)
  assert.deepEqual(value.lineChanges, [{ kind: 'modified', start: 1, count: 1 }])
})

test('an unresponsive optional Git read times out and still returns the exact content', async (t) => {
  const f = fixture(t)
  f.write('notes.txt', 'base\n')
  f.commit()
  f.write('notes.txt', 'current\n')
  const run = f.deps.run.run
  let reachedRead = false
  let aborted = false
  f.deps.run.run = (argv, opts) => {
    if (!argv.includes('cat-file')) return run(argv, opts)
    reachedRead = true
    return new Promise((_, reject) => {
      // Keep the fixture alive until the unref'ed optional budget fires.
      const guard = setTimeout(() => reject(new Error('comparison did not abort')), 4000)
      opts.signal.addEventListener('abort', () => {
        aborted = true
        clearTimeout(guard)
        reject(opts.signal.reason)
      }, { once: true })
    })
  }
  const value = await f.read('notes.txt')
  assert.ok(reachedRead)
  assert.ok(aborted)
  assert.equal(value.content, 'current\n')
  assert.equal(value.lineChanges, undefined)
  assert.equal(value.lineChangesHead, undefined)
})

test('only staged additions get an empty baseline, also on a verified unborn HEAD', async (t) => {
  const f = fixture(t)
  f.write('new.txt', 'first\n')
  assert.equal((await f.read('new.txt')).lineChanges, undefined)
  f.git('add', '-N', '--', 'new.txt')
  assert.equal((await f.read('new.txt')).lineChanges, undefined)
  f.git('add', '--', 'new.txt')
  f.write('new.txt', 'first\nsecond\n')
  const unborn = await f.read('new.txt')
  assert.deepEqual(unborn.lineChanges, [{ kind: 'added', start: 1, count: 2 }])
  assert.equal(unborn.lineChangesHead, null)
  const head = f.commit()
  f.write('staged.txt', 'staged\n')
  f.git('add', '--', 'staged.txt')
  f.write('ignored.txt', 'private\n')
  f.write('.gitignore', 'ignored.txt\n')
  const staged = await f.read('staged.txt')
  assert.deepEqual(staged.lineChanges, [{ kind: 'added', start: 1, count: 1 }])
  assert.equal(staged.lineChangesHead, head)
  assert.equal((await f.read('ignored.txt')).lineChanges, undefined)

  f.git('rm', '--cached', '--', 'new.txt')
  f.write('new.txt', 'written again\n')
  assert.deepEqual((await f.read('new.txt')).lineChanges, [{ kind: 'modified', start: 1, count: 1 }])
  f.write('.gitignore', 'ignored.txt\nnew.txt\n')
  assert.equal((await f.read('new.txt')).lineChanges, undefined)
})

test('missing blob, broken HEAD, and unmerged index leave the text reply intact', async (t) => {
  const f = fixture(t)
  const path = 'conflict.txt'
  f.write(path, 'base\n')
  f.commit()
  const oid = f.git('rev-parse', `HEAD:${path}`)
  f.git('update-index', '--force-remove', '--', path)
  execFileSync('git', ['update-index', '--index-info'], { cwd: f.root, input: `100644 ${oid} 1\t${path}\n100644 ${oid} 2\t${path}\n` })
  f.write(path, 'resolved-looking text\n')
  assert.equal((await f.read(path)).lineChanges, undefined)
  f.git('add', '--', path)
  rmSync(join(f.root, '.git', 'objects', oid.slice(0, 2), oid.slice(2)))
  const missing = await f.read(path)
  assert.equal(missing.content, 'resolved-looking text\n')
  assert.equal(missing.lineChanges, undefined)
  const missingCommit = 'a'.repeat(oid.length)
  f.write('.git/refs/heads/main', `${missingCommit}\n`)
  f.write('new.txt', 'new\n')
  f.git('add', '--', 'new.txt')
  assert.equal((await f.read('new.txt')).lineChanges, undefined)
  f.write('.git/refs/heads/main', 'not an object name\n')
  assert.equal((await f.read('new.txt')).lineChanges, undefined)
})

test('authorized roots and realpaths are still required; a plain directory never asks Git for marks', async (t) => {
  const repo = fixture(t)
  const plain = fixture(t, false)
  plain.write('outside.txt', 'outside\n')
  repo.write('inside.txt', 'inside\n')
  repo.commit()
  assert.equal((await plain.read('outside.txt')).lineChanges, undefined)
  assert.ok(plain.calls.every(({ argv }) => !argv.includes('ls-files')))
  for (const [path, options, error] of [
    ['inside.txt', { includeLineChanges: true, expectedRoot: plain.root }, 'invalid-repo'],
    ['../outside.txt', { includeLineChanges: true }, 'invalid-path'],
    ['.git/config', { includeLineChanges: true }, 'invalid-path'],
  ]) {
    const result = await repo.query(path, options)
    assert.equal(result.ok, false)
    assert.equal(result.error.code, error)
  }
})

test('ambient repository, index and object overrides cannot redirect the optional baseline', async (t) => {
  const repo = fixture(t)
  const other = fixture(t)
  repo.write('notes.txt', 'right\n')
  const head = repo.commit()
  other.write('notes.txt', 'wrong\n')
  other.commit()
  const env = {
    GIT_DIR: join(other.root, '.git'), GIT_WORK_TREE: repo.root,
    GIT_COMMON_DIR: join(other.root, '.git'), GIT_INDEX_FILE: join(other.root, '.git', 'index'),
    GIT_OBJECT_DIRECTORY: join(other.root, '.git', 'objects'),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: join(other.root, '.git', 'objects'),
    GIT_ATTR_SOURCE: 'does-not-exist',
  }
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name]
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous })
    process.env[name] = value
  }
  const value = await repo.read('notes.txt')
  assert.deepEqual(value.lineChanges, [])
  assert.equal(value.lineChangesHead, head)
})

test('both direct and ancestor symlinks are ineligible, and a link outside remains forbidden', async (t) => {
  const repo = fixture(t)
  const outside = fixture(t, false)
  mkdirSync(join(repo.root, 'dir'))
  repo.write('dir/inside.txt', 'inside\n')
  outside.write('file.txt', 'outside\n')
  if (!linkOrSkip(t, join(repo.root, 'dir', 'inside.txt'), join(repo.root, 'alias.txt'), 'file')) return
  if (!linkOrSkip(t, join(repo.root, 'dir'), join(repo.root, 'via-dir'), 'dir')) return
  if (!linkOrSkip(t, join(outside.root, 'file.txt'), join(repo.root, 'out.txt'), 'file')) return
  repo.commit()
  for (const path of ['alias.txt', 'via-dir/inside.txt']) {
    const value = await repo.read(path)
    assert.equal(value.content, 'inside\n')
    assert.equal(value.lineChanges, undefined)
  }
  const denied = await repo.query('out.txt')
  assert.equal(denied.ok, false)
  assert.equal(denied.error.code, 'invalid-path')
})

test('a staged attribute removal does not make the transformed HEAD blob comparable', async (t) => {
  const f = fixture(t)
  const help = spawnSync('git', ['check-attr', '-h'], { cwd: f.root, encoding: 'utf8' })
  if (!`${help.stdout}${help.stderr}`.includes('--source')) return t.skip('Git does not support historical attributes')
  f.write('.gitattributes', 'filtered.txt filter=fake\n')
  f.write('filtered.txt', 'pointer\n')
  const head = f.commit()
  f.write('.gitattributes', '')
  f.git('add', '--', '.gitattributes')
  f.write('filtered.txt', 'smudged\n')
  assert.match(f.git('check-attr', `--source=${head}`, 'filter', '--', 'filtered.txt'), /: filter: fake$/)
  assert.match(f.git('check-attr', 'filter', '--', 'filtered.txt'), /: filter: unspecified$/)
  const value = await f.read('filtered.txt')
  assert.equal(value.content, 'smudged\n')
  assert.equal(value.lineChanges, undefined)
})

test('older Git falls back to current attributes only for an explicit unknown --source option', async (t) => {
  const f = fixture(t)
  f.write('notes.txt', 'base\n')
  const head = f.commit()
  f.write('notes.txt', 'current\n')
  const run = f.deps.run.run
  let stderr = `error: unknown option \`source=${head}'\nusage: git check-attr …`
  f.deps.run.run = (argv, opts) => argv.includes(`--source=${head}`)
    ? Promise.resolve({ exitCode: 129, stdout: '', stderr, timedOut: false, cancelled: false, stdoutLossy: false })
    : run(argv, opts)
  assert.deepEqual((await f.read('notes.txt')).lineChanges, [{ kind: 'modified', start: 1, count: 1 }])
  stderr = 'some other usage error'
  assert.equal((await f.read('notes.txt')).lineChanges, undefined)
})

test('binary, transformed, oversized and too-complex inputs omit the gutter without dropping the preview', async (t) => {
  const f = fixture(t)
  const many = FILE_LINE_CHANGES_MAX_LINES + 1
  const long = FILE_LINE_CHANGES_MAX_BYTES + 1
  f.write('binary.txt', Buffer.from([0, 1, 2]))
  f.write('bad-utf8.txt', Buffer.from([0xed, 0xa0, 0x80]))
  f.write('late-nul.txt', Buffer.concat([Buffer.alloc(8193, 0x61), Buffer.from([0])]))
  f.write('long-baseline.txt', 'b'.repeat(long))
  f.write('long-preview.txt', 'b')
  f.write('many-lines.txt', 'b')
  f.write('dense.txt', 'b\n'.repeat(1100))
  for (const path of ['filtered.txt', 'encoded.txt', 'ident.txt', 'attr-binary.txt', 'custom-diff.txt', 'no-text.txt']) f.write(path, 'b\n')
  f.commit()
  f.write('.gitattributes', 'filtered.txt filter=unspecified\nencoded.txt working-tree-encoding=UTF-16\nident.txt ident\nattr-binary.txt -diff\ncustom-diff.txt diff=unspecified\nno-text.txt -text\n')
  f.write('long-baseline.txt', 'a')
  f.write('long-preview.txt', 'a'.repeat(long))
  f.write('many-lines.txt', 'a\n'.repeat(many))
  f.write('dense.txt', 'a\n'.repeat(1100))
  for (const path of ['filtered.txt', 'encoded.txt', 'ident.txt', 'attr-binary.txt', 'custom-diff.txt', 'no-text.txt', 'binary.txt', 'bad-utf8.txt', 'late-nul.txt',
    'long-baseline.txt', 'long-preview.txt', 'many-lines.txt', 'dense.txt']) {
    f.calls.length = 0
    const value = await f.read(path)
    assert.equal(value.lineChanges, undefined, path)
    assert.equal(value.lineChangesHead, undefined, path)
    if (path === 'long-preview.txt' || path === 'many-lines.txt' || path === 'bad-utf8.txt' || path === 'late-nul.txt') {
      assert.equal(value.content, readFileSync(join(f.root, path), 'utf8'), path)
      assert.ok(f.calls.every(({ argv }) => !argv.includes('ls-files')), path)
    }
    if (path === 'long-baseline.txt') assert.ok(f.calls.every(({ argv }) => !argv.includes('cat-file')))
  }
})
