/**
 * File-browser blame: the porcelain parser, the binding of an answer to the
 * displayed text, and the query's refusals. Repositories are real (temporary
 * directories); only the subprocess service is a stand-in.
 */
import './_tmp-ceiling.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DEFAULT_CONFIG, normalizeConfig, runQuery, snapshotForSession } from '../../lib/host/index.js'
import { createFsDeps } from '../../lib/host/fs-deps.js'
import { BLAME_MAX_LINES } from '../../lib/host/types.js'
import { blameContentHash, blameTextLines, parseBlamePorcelain, unquoteGitPath } from '../../lib/host/file-blame.js'
import { gitRunner } from './_git-fixture.mjs'
import { linkOrSkip } from './_fs-helpers.mjs'

const SID = 'file-blame'
const ZERO = '0'.repeat(40)
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)

/**
 * One porcelain run: its header line, the commit's fields, the content. Git
 * prints a commit's fields with the first run that names it only, so a later
 * run of the same commit passes `bare`. After the first line, every further
 * line of the run repeats a 3-field header of its own before its content.
 */
function run(oid, final, lines, fields = {}) {
  const head = `${oid} 1 ${final} ${lines.length}\n`
  const body = fields.bare ? '' : `${[
    `author ${fields.author ?? 'Ann'}`,
    'author-mail <ann@example.invalid>',
    'author-time 1700000000',
    'author-tz +0000',
    'committer Ann',
    'committer-mail <ann@example.invalid>',
    'committer-time 1700000000',
    'committer-tz +0000',
    `summary ${fields.summary ?? 'subject'}`,
    ...(fields.boundary ? ['boundary'] : []),
    ...(fields.previous ? [`previous ${A} old.txt`] : []),
    `filename ${fields.filename ?? 'file.txt'}`,
  ].join('\n')}\n`
  return `${head}${body}${lines.map((line, n) => (n === 0 ? '' : `${oid} 1 ${final + n}\n`) + `\t${line}\n`).join('')}`
}
/** The header of a run's second and later lines: three fields, no commit facts. */
const continuation = (oid, final, line) => `${oid} 1 ${final}\n\t${line}\n`

function fixture(t, { repo = true, empty = false } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'gp-file-blame-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const root = realpathSync.native(tmp)
  const git = (...argv) => execFileSync('git', argv, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const calls = []
  const runner = gitRunner()
  const deps = {
    run: { run: (argv, opts) => { calls.push({ argv, opts }); return runner.run(argv, opts) } },
    fs: createFsDeps(), sessions: { liveCwd: () => root, persistedMeta: async () => undefined },
  }
  if (repo) {
    git('init', '-q', '-b', 'main')
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'git-blame@example.invalid')
    git('config', 'core.autocrlf', 'false')
    git('config', 'commit.gpgsign', 'false')
  }
  const commit = (message = 'commit') => { git('add', '--all'); git('commit', '-qm', message); return git('rev-parse', 'HEAD') }
  const read = async (path) => {
    const res = await runQuery(deps, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path } })
    assert.equal(res.ok, true, JSON.stringify(res))
    return res.value
  }
  const blame = (path, expectedSha256, options = {}, config = DEFAULT_CONFIG) =>
    runQuery(deps, config, { sessionId: SID, query: { kind: 'blame', path, expectedSha256, ...options } })
  /** Blame a file for exactly the text the preview would be showing. */
  const blameOf = async (path, options, config) => blame(path, (await read(path)).contentSha256, options, config)
  const gitCalls = () => calls.filter(({ argv }) => argv.includes('blame'))
  return { root, git, write, commit, read, blame, blameOf, calls, gitCalls, deps }
}

// ── parser ────────────────────────────────────────────────────────────────

test('the parser keeps line runs and commits and drops every other header field', () => {
  const parsed = parseBlamePorcelain(run(A, 1, ['one', 'two'], { summary: 'first <commit> & things', boundary: true })
    + run(ZERO, 3, ['three'])
    + run(B, 4, ['four']))
  assert.deepEqual(parsed.ranges, [
    { start: 1, count: 2, commit: A, origPath: 'file.txt' },
    { start: 3, count: 1, commit: null, origPath: 'file.txt' },
    { start: 4, count: 1, commit: B, origPath: 'file.txt' },
  ])
  assert.deepEqual(parsed.commits, [
    { hash: A, author: 'Ann', time: 1700000000, subject: 'first <commit> & things' },
    { hash: B, author: 'Ann', time: 1700000000, subject: 'subject' },
  ])
  // The blamed text comes back line for line, tab prefix removed.
  assert.deepEqual(parsed.lines, ['one', 'two', 'three', 'four'])
})

test('a run keeps one commit\'s path, and a commit named again carries no facts of its own', () => {
  const parsed = parseBlamePorcelain(run(A, 1, ['one', 'two', 'three'], { filename: 'old name.txt', previous: true })
    + run(B, 4, ['four'])
    + run(A, 5, ['five again'], { bare: true })
    + run(ZERO, 6, ['six'])
    + run(B, 7, ['seven'], { bare: true }))
  assert.deepEqual(parsed.ranges, [
    { start: 1, count: 3, commit: A, origPath: 'old name.txt' },
    { start: 4, count: 1, commit: B, origPath: 'file.txt' },
    { start: 5, count: 1, commit: A, origPath: 'old name.txt' },
    { start: 6, count: 1, commit: null, origPath: 'file.txt' },
    { start: 7, count: 1, commit: B, origPath: 'file.txt' },
  ])
  // The same commit is listed once, wherever its runs are, with the facts of
  // its first run.
  assert.deepEqual(parsed.commits, [
    { hash: A, author: 'Ann', time: 1700000000, subject: 'subject' },
    { hash: B, author: 'Ann', time: 1700000000, subject: 'subject' },
  ])
  // A bare run is only valid for a commit the answer already described.
  assert.equal(parseBlamePorcelain(run(B, 1, ['one'], { bare: true })), null)
  assert.equal(parseBlamePorcelain(run(ZERO, 1, ['one'], { bare: true })), null)
})

test('the parser reads content literally, including empty lines and leading tabs', () => {
  const parsed = parseBlamePorcelain(run(A, 1, ['', '\tindented', '  spaced  ']))
  assert.deepEqual(parsed.lines, ['', '\tindented', '  spaced  '])
})

test('an empty answer is an empty file', () => {
  assert.deepEqual(parseBlamePorcelain(''), { ranges: [], commits: [], lines: [] })
})

test('an incomplete or inconsistent stream is rejected rather than partly used', () => {
  const good = run(A, 1, ['one', 'two'])
  const rejects = (name, output) => assert.equal(parseBlamePorcelain(output), null, name)
  rejects('cut inside the last line', good.slice(0, -1))
  rejects('cut after a header', run(A, 1, ['one']).split('\n').slice(0, 5).join('\n') + '\n')
  rejects('missing content line', `${A} 1 1 1\nauthor Ann\n`)
  rejects('final line numbers must count from one', run(A, 2, ['one']))
  rejects('a run must hold the number of lines it announced', `${A} 1 1 2\nauthor Ann\nauthor-time 1\nsummary s\nfilename f\n\tonly\n`)
  rejects('a continuation cannot open the answer', continuation(A, 1, 'one'))
  rejects('a continuation cannot follow a closed run', run(A, 1, ['one']) + continuation(A, 2, 'two'))
  rejects('a continuation must repeat the open run\'s commit', run(A, 1, ['one']) + continuation(B, 2, 'two'))
  rejects('an uncommitted run has no continuation from a commit', run(ZERO, 1, ['one']) + continuation(A, 2, 'two'))
  rejects('final line numbers count every line', run(A, 1, ['one']) + `${A} 1 3\n\ttwo\n`)
  rejects('a hash is 40 or 64 hex characters', run('zz'.repeat(20), 1, ['one']))
  rejects('a run announces at least one line', `${A} 1 1 0\nauthor Ann\nauthor-time 1\nsummary s\nfilename f\n`)
  rejects('a commit run needs its author', `${A} 1 1 1\nauthor-time 1\nsummary s\nfilename f\n\tx\n`)
  rejects('a commit run needs a numeric author time', `${A} 1 1 1\nauthor Ann\nauthor-time yesterday\nsummary s\nfilename f\n\tx\n`)
  rejects('a run needs its file name', `${A} 1 1 1\nauthor Ann\nauthor-time 1\nsummary s\n\tx\n`)
})

test('a file path the browser could not hand back to a diff is refused', () => {
  for (const filename of ['.git/config', '../outside.txt', '/etc/passwd']) {
    assert.equal(parseBlamePorcelain(run(A, 1, ['one'], { filename })), null, filename)
  }
  // A path that merely contains the letters is fine.
  assert.equal(parseBlamePorcelain(run(A, 1, ['one'], { filename: 'src/github.ts' })).ranges[0].origPath, 'src/github.ts')
})

test('a quoted path is unquoted, octal escapes being the bytes of a UTF-8 name', () => {
  assert.equal(unquoteGitPath('plain/dir/file.txt'), 'plain/dir/file.txt')
  assert.equal(unquoteGitPath('"caf\\303\\251 dir/na me.txt"'), 'café dir/na me.txt')
  assert.equal(unquoteGitPath('"we\\"ird\\\\name.txt"'), 'we"ird\\name.txt')
  assert.equal(unquoteGitPath('"tab\\tand\\177.txt"'), 'tab\tand\x7f.txt')
  assert.equal(unquoteGitPath('"emoji \\360\\237\\232\\200.txt"'), 'emoji 🚀.txt')
  // A name Git leaves unescaped beside a quoted character (core.quotePath=false).
  assert.equal(unquoteGitPath('"café \\"q\\".txt"'), 'café "q".txt')
  for (const broken of ['"unterminated', '"trailing" junk', '"bad\\qescape"', '"\\9"', '"']) {
    assert.equal(unquoteGitPath(broken), null, broken)
  }
  const parsed = parseBlamePorcelain(run(A, 1, ['one'], { filename: '"caf\\303\\251.txt"' }))
  assert.equal(parsed.ranges[0].origPath, 'café.txt')
})

test('the displayed text splits into lines the way the preview does', () => {
  assert.deepEqual(blameTextLines('a\nb\n'), ['a', 'b'])
  assert.deepEqual(blameTextLines('a\nb'), ['a', 'b'])
  assert.deepEqual(blameTextLines(''), [])
  assert.deepEqual(blameTextLines('\n'), [''])
  assert.deepEqual(blameTextLines('\n\n'), ['', ''])
  // The CR of a CRLF ending is not part of the line; one elsewhere stays.
  assert.deepEqual(blameTextLines('a\r\nb\r\n'), ['a', 'b'])
  assert.deepEqual(blameTextLines('a\rb\r\n'), ['a\rb'])
})

test('the text hash names the displayed text', () => {
  assert.equal(blameContentHash('héllo\n'), sha256('héllo\n'))
  assert.notEqual(blameContentHash('a\n'), blameContentHash('a\n\n'))
})

// ── the query against a real repository ───────────────────────────────────

test('blame reports each line\'s commit, with uncommitted lines marked and no mail address', async (t) => {
  const f = fixture(t)
  f.write('src/app.txt', 'one\ntwo\nthree\nfour\n')
  const first = f.commit('add app')
  f.write('src/app.txt', 'ONE\ntwo\nthree\nfour\n')
  const second = f.commit('uppercase the first line')
  f.write('src/app.txt', 'ONE\ntwo\nCHANGED\nfour\n')
  const fc = await f.read('src/app.txt')
  const res = await f.blame('src/app.txt', fc.contentSha256)
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.value.kind, 'blame')
  assert.equal(res.value.path, 'src/app.txt')
  assert.equal(res.value.contentSha256, fc.contentSha256)
  assert.equal(res.value.lines, 4)
  assert.deepEqual(res.value.ranges, [
    { start: 1, count: 1, commit: second, origPath: 'src/app.txt' },
    { start: 2, count: 1, commit: first, origPath: 'src/app.txt' },
    { start: 3, count: 1, commit: null, origPath: 'src/app.txt' },
    { start: 4, count: 1, commit: first, origPath: 'src/app.txt' },
  ])
  assert.deepEqual(res.value.commits, [
    { hash: second, author: 'Test', subject: 'uppercase the first line', time: res.value.commits[0].time },
    { hash: first, author: 'Test', subject: 'add app', time: res.value.commits[1].time },
  ])
  assert.ok(res.value.commits.every(({ time }) => Number.isInteger(time) && time > 0))
  // The author's mail address is read past in the host.
  assert.ok(!JSON.stringify(res.value).includes('@'))
})

test('blame runs one local git command for the authorized path and nothing else', async (t) => {
  const f = fixture(t)
  f.write('app.txt', 'one\n')
  f.commit()
  const res = await f.blameOf('app.txt')
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(f.gitCalls().length, 1)
  const [{ argv, opts }] = f.gitCalls()
  assert.deepEqual(argv, ['git', '-c', 'core.quotePath=false', 'blame', '--porcelain', '--no-textconv', '--', 'app.txt'])
  assert.equal(opts.cwd, f.root)
  // A hover never reaches the network for a missing object of a partial clone.
  assert.equal(opts.env.GIT_NO_LAZY_FETCH, '1')
  assert.equal(opts.env.GIT_ALLOW_PROTOCOL, '')
})

test('the blame answer is bound to the text the browser hashed', async (t) => {
  const f = fixture(t)
  f.write('app.txt', 'one\ntwo\n')
  f.commit()
  // A hash of other text (the file changed since the preview read it).
  const stale = await f.blame('app.txt', sha256('something else\n'))
  assert.deepEqual(stale, { ok: false, error: { code: 'blame-stale' } })
  assert.equal(f.gitCalls().length, 0, 'a stale request does not start git')
  for (const malformed of ['', 'abc', 'A'.repeat(64), 42, undefined]) {
    assert.equal((await f.blame('app.txt', malformed)).error.code, 'invalid-name')
  }
})

test('a file that changes while git runs is reported stale, not blamed against the old text', async (t) => {
  const f = fixture(t)
  f.write('app.txt', 'one\ntwo\n')
  f.commit()
  const fc = await f.read('app.txt')
  const real = f.deps.run.run
  f.deps.run.run = (argv, opts) => { f.write('app.txt', 'one\nTWO\n'); return real(argv, opts) }
  assert.deepEqual(await f.blame('app.txt', fc.contentSha256), { ok: false, error: { code: 'blame-stale' } })
})

test('lines git would not compare as displayed make blame unavailable, not wrong', async (t) => {
  const f = fixture(t)
  f.write('app.txt', 'one\ntwo\n')
  f.commit()
  const fc = await f.read('app.txt')
  // A clean filter or a working-tree encoding would make git compare a
  // different text; the same length is not the same file.
  const real = f.deps.run.run
  // Only the blame command answers with the transformed text.
  const transformed = (lines) => async (argv, opts) => argv.includes('blame')
    ? { exitCode: 0, stdout: run('c'.repeat(40), 1, lines), stderr: '', timedOut: false, cancelled: false, stdoutLossy: false }
    : real(argv, opts)
  f.deps.run.run = transformed(['one', 'TRANSFORMED'])
  assert.deepEqual(await f.blame('app.txt', fc.contentSha256), { ok: false, error: { code: 'blame-unavailable' } })
  f.deps.run.run = transformed(['only one'])
  assert.deepEqual(await f.blame('app.txt', fc.contentSha256), { ok: false, error: { code: 'blame-unavailable' } })
  f.deps.run.run = real
  assert.equal((await f.blame('app.txt', fc.contentSha256)).ok, true, 'the untransformed answer is accepted again')
})

test('a textconv driver never rewrites the blamed lines', async (t) => {
  const f = fixture(t)
  f.write('.gitattributes', '*.md diff=up\n')
  // Git hands the driver a path to read, not a pipe.
  // Git runs the driver through a shell, on Windows too: the path is quoted
  // and spelled with forward slashes, which that shell leaves intact.
  const node = JSON.stringify(process.execPath.replace(/\\/g, '/'))
  f.git('config', 'diff.up.textconv', `${node} -e "process.stdout.write(require('fs').readFileSync(process.argv[1],'utf8').toUpperCase())"`)
  f.write('doc.md', 'hello world\nsecond line\n')
  const commit = f.commit('add doc')
  // The fixture is effective: left to itself, git blames the converted text.
  const plain = execFileSync('git', ['blame', '--porcelain', '--', 'doc.md'], { cwd: f.root, encoding: 'utf8' })
  assert.ok(plain.includes('\tHELLO WORLD'), plain)
  const res = await f.blameOf('doc.md')
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.value.ranges, [{ start: 1, count: 2, commit, origPath: 'doc.md' }])
})

test('a renamed file names each line\'s path in its own commit', async (t) => {
  const f = fixture(t)
  f.write('old.txt', 'one\ntwo\n')
  const first = f.commit('add old')
  f.git('mv', 'old.txt', 'new.txt')
  f.write('new.txt', 'ONE\ntwo\n')
  const second = f.commit('rename and edit')
  const fc = await f.read('new.txt')
  const res = await f.blame('new.txt', fc.contentSha256)
  assert.deepEqual(res.value.ranges, [
    { start: 1, count: 1, commit: second, origPath: 'new.txt' },
    { start: 2, count: 1, commit: first, origPath: 'old.txt' },
  ])
})

test('a file whose name holds glob metacharacters or non-ASCII characters is blamed itself', async (t) => {
  const f = fixture(t)
  f.write('[notes].txt', 'real one\nreal two\n')
  f.write('n.txt', 'decoy one\ndecoy two\n')
  f.write('café dir/na me.txt', 'unicode one\n')
  f.commit()
  const notes = await f.blameOf('[notes].txt')
  assert.equal(notes.ok, true, JSON.stringify(notes))
  assert.equal(notes.value.lines, 2)
  assert.deepEqual(notes.value.ranges[0], { start: 1, count: 2, commit: notes.value.commits[0].hash, origPath: '[notes].txt' })
  const unicode = await f.blameOf('café dir/na me.txt')
  assert.equal(unicode.ok, true, JSON.stringify(unicode))
  assert.equal(unicode.value.ranges[0].origPath, 'café dir/na me.txt')
})

test('a CRLF file is blamed line for line against its displayed text', async (t) => {
  const f = fixture(t)
  f.write('crlf.txt', 'one\r\ntwo\r\n')
  f.commit()
  const res = await f.blameOf('crlf.txt')
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.value.lines, 2)
  f.write('tail.txt', 'a\nb')
  f.commit()
  assert.equal((await f.blameOf('tail.txt')).value.lines, 2, 'a last line without a newline still counts')
})

test('an empty committed file has no lines to blame', async (t) => {
  const f = fixture(t)
  f.write('empty.txt', '')
  f.commit()
  const res = await f.blameOf('empty.txt')
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.value, { kind: 'blame', path: 'empty.txt', contentSha256: sha256(''), lines: 0, ranges: [], commits: [] })
})

test('a file added to the index but not committed is all uncommitted lines', async (t) => {
  const f = fixture(t)
  f.write('base.txt', 'base\n')
  f.commit()
  f.write('staged.txt', 'new one\nnew two\n')
  f.git('add', '--', 'staged.txt')
  const res = await f.blameOf('staged.txt')
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.value.ranges, [{ start: 1, count: 2, commit: null, origPath: 'staged.txt' }])
  assert.deepEqual(res.value.commits, [])
})

test('a path without history in HEAD is not tracked', async (t) => {
  const f = fixture(t)
  f.write('tracked.txt', 'one\n')
  f.commit()
  f.write('untracked.txt', 'never added\n')
  const untracked = await f.blameOf('untracked.txt')
  assert.equal(untracked.ok, false)
  assert.equal(untracked.error.code, 'not-tracked')
})

test('a repository without commits has nothing to blame', async (t) => {
  const f = fixture(t, { empty: true })
  f.write('fresh.txt', 'one\n')
  const res = await f.blameOf('fresh.txt')
  assert.equal(res.error.code, 'not-tracked')
})

test('a deleted or non-file path is refused', async (t) => {
  const f = fixture(t)
  f.write('gone.txt', 'one\n')
  f.commit()
  f.git('rm', '-q', '--', 'gone.txt')
  f.commit()
  const hash = sha256('one\n')
  assert.equal((await f.blame('gone.txt', hash)).error.code, 'file-not-found')
  f.write('dir/inner.txt', 'x\n')
  assert.equal((await f.blame('dir', hash)).error.code, 'invalid-path')
})

test('paths that leave the work tree or enter .git are refused', async (t) => {
  const f = fixture(t)
  f.write('app.txt', 'one\n')
  f.commit()
  const hash = sha256('one\n')
  for (const path of ['.git/config', '.GIT/config', '../outside.txt', 'a/../../b.txt']) {
    assert.equal((await f.blame(path, hash)).error.code, 'invalid-path', path)
  }
  assert.equal(f.gitCalls().length, 0)
  const outside = mkdtempSync(join(tmpdir(), 'gp-file-blame-outside-'))
  t.after(() => rmSync(outside, { recursive: true, force: true }))
  writeFileSync(join(outside, 'secret.txt'), 'outside\n')
  if (!linkOrSkip(t, join(outside, 'secret.txt'), join(f.root, 'escape.txt'))) return
  assert.equal((await f.blame('escape.txt', sha256('outside\n'))).error.code, 'invalid-path')
})

test('blame refuses outside a git repository and for another root than the browser\'s', async (t) => {
  const plain = fixture(t, { repo: false })
  plain.write('note.txt', 'one\n')
  assert.equal((await plain.blameOf('note.txt')).error.code, 'not-a-git-repo')
  const f = fixture(t)
  f.write('app.txt', 'one\n')
  f.commit()
  const hash = sha256('one\n')
  assert.equal((await f.blame('app.txt', hash, { expectedRoot: '/somewhere/else' })).error.code, 'invalid-repo')
  assert.equal((await f.blame('app.txt', hash, { expectedRoot: f.root })).ok, true)
})

test('turning blame off in the config refuses the query before git runs', async (t) => {
  const f = fixture(t)
  f.write('app.txt', 'one\n')
  f.commit()
  const res = await f.blameOf('app.txt', {}, { ...DEFAULT_CONFIG, filesBlame: false })
  assert.deepEqual(res, { ok: false, error: { code: 'blame-disabled' } })
  assert.equal(f.gitCalls().length, 0)
})

test('a file past the line limit is too large, and git is not started for it', async (t) => {
  const f = fixture(t)
  const path = 'big.txt'
  f.write(path, `${'line\n'.repeat(BLAME_MAX_LINES)}`)
  f.commit()
  assert.equal((await f.blameOf(path)).value.lines, BLAME_MAX_LINES, 'the limit itself is still blamed')
  f.write(path, `${'line\n'.repeat(BLAME_MAX_LINES + 1)}`)
  const res = await f.blameOf(path)
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'blame-too-large')
  assert.equal(f.gitCalls().length, 1)
})

test('a binary file cannot be blamed as displayed', async (t) => {
  const f = fixture(t)
  const bytes = Buffer.from('text\0with a NUL\n')
  f.write('blob.txt', bytes)
  f.commit()
  assert.equal((await f.read('blob.txt')).variant, 'binary')
  // Even for a hash of the file's decoded text: the browser shows no lines.
  assert.equal((await f.blame('blob.txt', sha256(bytes.toString('utf8')))).error.code, 'blame-unavailable')
})

test('a git failure is reported by its kind', async (t) => {
  const f = fixture(t)
  f.write('app.txt', 'one\n')
  f.commit()
  const fc = await f.read('app.txt')
  // Only the blame command is replaced: finding the repository still runs git.
  const answer = (over) => async (argv, opts) => argv.includes('blame')
    ? { exitCode: 0, stdout: '', stderr: '', timedOut: false, cancelled: false, stdoutLossy: false, ...over }
    : real(argv, opts)
  const real = f.deps.run.run
  for (const [over, code] of [
    [{ timedOut: true }, 'timeout'],
    [{ cancelled: true }, 'cancelled'],
    [{ exitCode: null }, 'git-error'],
    [{ exitCode: 128, stderr: 'fatal: not a git repository\n' }, 'git-error'],
    [{ exitCode: 129, stderr: 'usage: git blame …\nerror: unknown option\n' }, 'git-error'],
    // Output past the cap is a tail that still parses: never a partial answer.
    [{ stdoutLossy: true, stdout: run(A, 1, ['one']) }, 'blame-too-large'],
  ]) {
    f.deps.run.run = answer(over)
    assert.equal((await f.blame('app.txt', fc.contentSha256)).error.code, code, JSON.stringify(over))
  }
  f.deps.run.run = async (argv, opts) => {
    if (!argv.includes('blame')) return real(argv, opts)
    throw new Error('spawn git ENOENT')
  }
  assert.equal((await f.blame('app.txt', fc.contentSha256)).error.code, 'git-unavailable')
})

// ── the text identity and the switch ──────────────────────────────────────

test('file-content names the displayed text for text files and an SVG\'s markup only', async (t) => {
  const f = fixture(t)
  f.write('code.ts', 'export const a = 1\n')
  f.write('doc.md', '# Title\n')
  f.write('logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>\n')
  f.write('image.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))
  f.commit()
  const code = await f.read('code.ts')
  assert.equal(code.contentSha256, sha256(code.content))
  // The same bytes as the edit base where both exist.
  const doc = await f.read('doc.md')
  assert.equal(doc.contentSha256, doc.sha256)
  const svg = await f.read('logo.svg')
  assert.equal(svg.variant, 'image')
  assert.equal(svg.contentSha256, sha256(svg.content))
  // Nothing is displayed, so there is no text to name.
  const png = await f.read('image.png')
  assert.equal(png.variant, 'image')
  assert.equal(png.content, undefined)
  assert.equal(png.contentSha256, undefined)
  assert.equal((await runQuery(f.deps, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path: 'missing.ts' } })).ok, false)
})

test('blame text survives a lossy UTF-8 decode identically on both reads', async (t) => {
  const f = fixture(t)
  f.write('latin.txt', Buffer.from([0x61, 0xff, 0xfe, 0x0a, 0x62, 0x0a]))
  f.commit()
  const fc = await f.read('latin.txt')
  assert.equal(fc.variant, 'text')
  const res = await f.blame('latin.txt', fc.contentSha256)
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.value.lines, 2)
})

test('the blame switch defaults on, unwraps a live config ref and rides the snapshot', async (t) => {
  const f = fixture(t)
  assert.equal(normalizeConfig({}).filesBlame, true)
  assert.equal(normalizeConfig({ filesBlame: false }).filesBlame, false)
  assert.equal(normalizeConfig({ filesBlame: { get: () => false } }).filesBlame, false)
  const on = await snapshotForSession(f.deps, DEFAULT_CONFIG, SID)
  assert.equal(on.ok, true)
  assert.equal(on.value.filesBlame, true)
  assert.equal(on.value.capabilities.blame, true)
  const off = await snapshotForSession(f.deps, { ...DEFAULT_CONFIG, filesBlame: false }, SID)
  assert.equal(off.value.filesBlame, false)
  // The switch is business state: the browser drops its blame entries when it
  // flips, which only a fingerprint change can deliver.
  assert.notEqual(off.value.stateFingerprint, on.value.stateFingerprint)
})
