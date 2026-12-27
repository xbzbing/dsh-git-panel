/** Build the plugin source against pinned real providers; this is not a tarball/profile acceptance test. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { execFileSync, spawn as nodeSpawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { mock } from 'node:test'
import { build } from 'esbuild'
import { dshLanesFor, dshVersions } from './dsh-lanes.mjs'
import '../unit/_tmp-ceiling.mjs'

const DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(DIR, '../..')
const lanes = dshLanesFor(process.argv[2])
const temporary = mkdtempSync(join(tmpdir(), 'git-panel-host-compat-'))

async function beforeDeadline(promise, label) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} did not complete`)), 5000) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

// A real child connects only after both output writes drain. No delay guesses readiness.
async function waitingCommand(runner, cwd, afterReady, signal) {
  const server = createServer()
  const sockets = new Set()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const connected = once(server, 'connection')
    const code = `process.stdout.write("x".repeat(80), () => process.stderr.write("中中", () => require("node:net").connect(${server.address().port}, "127.0.0.1").end("ready")));setInterval(() => {}, 60000)`
    const running = runner.run([process.execPath, '-e', code], { cwd, signal })
    // Observe a premature exit as failure rather than waiting for a missing handshake.
    await beforeDeadline(Promise.race([connected, running.then(() => { throw new Error('child exited before readiness handshake') })]), 'readiness handshake')
    afterReady?.()
    return await beforeDeadline(running, 'aborted child')
  } finally {
    for (const socket of sockets) socket.destroy()
    await new Promise((resolveClose) => server.close(resolveClose))
  }
}

try {
  for (const { name } of lanes) {
    const require = createRequire(resolve(DIR, `dsh-${name}`, 'package.json'))
    const version = require('@deepseek-ai/dsh-subprocess-local/package.json').version
    assert.equal(version, dshVersions[name])
    const { Context } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href)
    // The client layout gate trusts __DSH_BOOT__.release.version, so pin that
    // the real host registry of every lane publishes its package version.
    const releaseCtx = new Context()
    try {
      releaseCtx.provide('loader', { entries: () => [], on: () => () => {} })
      const { ClientModuleRegistry } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-client-modules')).href)
      const registry = new ClientModuleRegistry(releaseCtx)
      assert.equal(registry.graph().release?.version, version, 'the host registry publishes its release version in every boot graph')
    } finally {
      await releaseCtx.fiber.dispose()
    }
    const { default: Local } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-subprocess-local')).href)
    const moduleFile = join(temporary, `${name}.mjs`)
    await build({
      entryPoints: [resolve(ROOT, 'src/host/index.ts')], outfile: moduleFile,
      bundle: true, platform: 'node', format: 'esm', target: 'es2022', minify: false,
      plugins: [{ name: 'pinned-host', setup(builder) {
        builder.onResolve({ filter: /^@deepseek-ai\// }, (args) => ({ path: require.resolve(args.path), external: true }))
      } }],
    })
    const plugin = await import(pathToFileURL(moduleFile).href)
    const ctx = new Context()
    const repoPath = join(temporary, `repo-${name}`)
    mkdirSync(repoPath)
    const repo = realpathSync.native(repoPath)
    const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    git('init', '-q')
    git('config', 'user.name', 'Compatibility Test')
    git('config', 'user.email', 'compat@example.invalid')
    writeFileSync(join(repo, 'notes.md'), 'original\n')
    writeFileSync(join(repo, 'source.txt'), 'first\noriginal\nlast\n')
    git('add', '--', 'notes.md', 'source.txt')
    git('commit', '-qm', 'fixture')
    const sessionId = `compat-${name}`
    ctx.provide('sessions')
    ctx.provide('sessionPersistence')
    ctx.set('sessions', { get: (id) => id === sessionId ? { header: { cwd: repo } } : undefined })
    ctx.set('sessionPersistence', { stat: async () => undefined })
    const provider = await ctx.plugin(Local)
    const spillDirectory = join(temporary, `spill-${name}`)
    mkdirSync(spillDirectory, { mode: 0o700 })
    ctx.subprocess.internals.spillDir = spillDirectory
    let service
    try {
      const spawns = []
      const subprocess = { spawn(spec) {
        const handle = ctx.subprocess.spawn(spec)
        spawns.push({ spec, handle })
        return handle
      } }
      const runner = plugin.createGitRunner(subprocess, 5000, 4)
      const command = (code, options = {}) => runner.run([process.execPath, '-e', code], { cwd: repo, ...options })
      const ordinary = await command('process.stdout.write("abc");process.stderr.write("bad")')
      assert.equal(ordinary.stdout, 'abc')
      assert.equal(ordinary.stderr, 'bad')
      assert.equal(ordinary.stdoutLossy, false)
      const beforeSpill = readdirSync(spillDirectory)
      const spill = await command('process.stdout.write("abcdefghijklmnop");process.stderr.write("abcdefghijklmnop")')
      assert.equal(spill.stdout, 'abcdefghijklmnop', 'complete spill is recovered')
      assert.equal(spill.stdoutLossy, false)
      assert.equal(spill.stderr, 'mnop', 'diagnostic stderr stays tail-bounded')
      assert.deepEqual(spawns.at(-1).spec.stdio.stderr, { maxBytes: 4 })
      assert.equal(spawns.at(-1).handle.collected.stderr.readFrom(0).spillPath, undefined)
      assert.equal(readdirSync(spillDirectory).length - beforeSpill.length, 1, 'only stdout produces a completed spill artifact')
      const beforeStderr = readdirSync(spillDirectory)
      const utf8Stderr = await command('process.stderr.write("中中")')
      assert.equal(utf8Stderr.stderr, '�中', 'stderr is a byte tail, not a character cap')
      assert.equal(spawns.at(-1).handle.collected.stderr.readFrom(0).spillPath, undefined)
      assert.deepEqual(readdirSync(spillDirectory), beforeStderr, 'overflow stderr alone creates no artifact')
      const exactSpill = await command('process.stdout.write("a".repeat(64))')
      assert.equal(exactSpill.stdout, 'a'.repeat(64), 'the configured 16x stdout spill boundary remains complete')
      assert.equal(exactSpill.stdoutLossy, false)
      const pastSpill = await command('process.stdout.write("a".repeat(65))')
      assert.equal(pastSpill.stdout, 'aaaa')
      assert.equal(pastSpill.stdoutLossy, true, 'one byte past 16x falls back to the bounded tail')
      const overflow = await command('process.stdout.write("x".repeat(80))')
      assert.equal(overflow.stdout, 'xxxx')
      assert.equal(overflow.stdoutLossy, true, 'over-spill output is explicitly incomplete')
      const beforeBounded = readdirSync(spillDirectory)
      const bounded = await command('process.stdout.write("x".repeat(8))', { spill: false })
      assert.equal(bounded.stdoutLossy, true)
      assert.equal(spawns.at(-1).handle.collected.stdout.readFrom(0).spillPath, undefined)
      assert.deepEqual(readdirSync(spillDirectory).sort(), beforeBounded.sort(), 'bounded optional reads never spill file bytes')
      const widened = await command('process.stdout.write("a".repeat(32))', { collectMaxBytes: 32 })
      assert.equal(widened.stdout.length, 32)
      assert.equal(widened.stdoutLossy, false)
      const preAborted = new AbortController()
      preAborted.abort()
      let launches = 0
      const originalSpawn = ctx.subprocess.internals.spawn
      ctx.subprocess.internals.spawn = (...args) => { launches++; return nodeSpawn(...args) }
      try {
        assert.throws(() => ctx.subprocess.spawn({
          argv: [process.execPath, '-e', 'process.exit(0)'], cwd: repo, graceMs: 200, signal: preAborted.signal,
          stdio: { stdin: 'ignore', stdout: { maxBytes: 4 }, stderr: { maxBytes: 4 } },
        }), { name: 'AbortError', message: /aborted before spawn/ })
        const cancelled = await command('process.exit(0)', { signal: preAborted.signal })
        assert.deepEqual(cancelled, { exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: true, stdoutLossy: false })
        assert.equal(launches, 0, 'pre-aborted provider and runner never launch a process')
      } finally {
        ctx.subprocess.internals.spawn = originalSpawn
      }
      const cancellation = new AbortController()
      const cancelled = await waitingCommand(runner, repo, () => cancellation.abort(), cancellation.signal)
      assert.equal(cancelled.cancelled, true)
      assert.equal(cancelled.timedOut, false)
      assert.equal(cancelled.exitCode, null)
      assert.equal(cancelled.stdout, 'xxxx')
      assert.equal(cancelled.stdoutLossy, true)
      assert.equal(await spawns.at(-1).handle.waitForExit(AbortSignal.timeout(5000)), true, 'cancelled managed range actually exits')
      const schedule = mock.method(globalThis, 'setTimeout')
      const clear = mock.method(globalThis, 'clearTimeout')
      try {
        const timeoutRunner = plugin.createGitRunner(subprocess, 60000, 4)
        let runnerTimer
        const timedOut = await waitingCommand(timeoutRunner, repo, () => {
          const { arguments: [onTimeout, timeoutMs], result: timer } = schedule.mock.calls[0]
          assert.equal(timeoutMs, 60000)
          runnerTimer = timer
          onTimeout()
        })
        assert.equal(timedOut.timedOut, true)
        assert.equal(timedOut.cancelled, false)
        assert.equal(timedOut.exitCode, null)
        assert.equal(timedOut.stdout, 'xxxx')
        assert.equal(timedOut.stdoutLossy, true)
        assert.equal(timedOut.stderr, '�中')
        assert.equal(spawns.at(-1).handle.collected.stderr.readFrom(0).spillPath, undefined)
        assert.ok(clear.mock.calls.some(({ arguments: args }) => args[0] === runnerTimer), 'runner finally clears its real deadline timer')
        assert.equal(await spawns.at(-1).handle.waitForExit(AbortSignal.timeout(5000)), true, 'timed-out managed range actually exits')
      } finally {
        schedule.mock.restore()
        clear.mock.restore()
      }
      service = await ctx.plugin(plugin.default)
      assert.ok(ctx.get('dbGitPanel'), 'actual Cordis plugin activates')
      const snapshot = await ctx.get('dbGitPanel').snapshot({ sessionId }, new AbortController().signal)
      assert.equal(snapshot.ok, true)
      assert.equal(snapshot.value.root, repo)
      const query = await ctx.get('dbGitPanel').query({ sessionId, query: { kind: 'last-commit-message' } }, new AbortController().signal)
      assert.equal(query.ok, true)
      assert.equal(query.value.message.trim(), 'fixture')
      writeFileSync(join(repo, 'source.txt'), 'first\nstaged\nlast\n')
      git('add', '--', 'source.txt')
      writeFileSync(join(repo, 'source.txt'), 'inserted\nfirst\nstaged\nlast\n')
      const source = await ctx.get('dbGitPanel').query({ sessionId, query: {
        kind: 'file-content', path: 'source.txt', expectedRoot: repo, includeLineChanges: true,
      } }, new AbortController().signal)
      assert.equal(source.ok, true)
      assert.equal(source.value.root, repo)
      assert.equal(source.value.content, 'inserted\nfirst\nstaged\nlast\n')
      assert.equal(source.value.lineChangesHead, git('rev-parse', 'HEAD').trim())
      assert.deepEqual(source.value.lineChanges, [
        { kind: 'added', start: 1, count: 1 }, { kind: 'modified', start: 3, count: 1 },
      ])
      const invalid = await ctx.get('dbGitPanel').writeFile({ sessionId, path: '../outside.md', content: 'bad', baseSha256: '0'.repeat(64) })
      assert.equal(invalid.ok, false)
      assert.equal(invalid.error.code, 'invalid-path')
      console.log(`DSH ${version}: real output/16x spill/no stderr artifacts/pre-abort/cancel/timeout, managed exit, plugin activation, snapshot/query, source markers and path rejection PASS`)
    } finally {
      await service?.dispose()
      await provider.dispose()
    }
  }
} finally {
  assert.ok(temporary.startsWith(join(tmpdir(), 'git-panel-host-compat-')))
  rmSync(temporary, { recursive: true, force: true })
}
