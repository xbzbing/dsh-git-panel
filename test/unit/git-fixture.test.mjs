/** The shared fixture must not silently turn a flat host output cap into Infinity. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { getEventListeners, once } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { createGitRunner } from '../../lib/host/index.js'
import { subprocess } from './_git-fixture.mjs'

const specFor = (code, signal) => ({
  argv: [process.execPath, '-e', code], cwd: process.cwd(), signal, graceMs: 25,
  stdio: { stdin: 'ignore', stdout: { maxBytes: 4 }, stderr: { maxBytes: 4 } },
})

// Observe the real child without adding a test-only hook to the subprocess face.
function observeSpawn(t) {
  const original = childProcess.spawn
  const children = []
  t.mock.method(childProcess, 'spawn', (...args) => {
    const child = original(...args)
    children.push(child)
    return child
  })
  syncBuiltinESMExports()
  t.after(() => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  return children
}

async function beforeDeadline(promise) {
  // Failure protection only: assertions inspect termination facts, not elapsed time.
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('child did not terminate after abort')), 1500) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

test('shared subprocess fixture retains bounded byte tails and flags both streams', async () => {
  const handle = subprocess.spawn({
    argv: [process.execPath, '-e', 'process.stdout.write("abcdefghijklmnop");process.stderr.write("abcdefghijklmnop")'],
    cwd: process.cwd(),
    stdio: { stdin: 'ignore', stdout: { maxBytes: 4 }, stderr: { maxBytes: 4 } },
  })
  assert.equal((await handle.done).exitCode, 0)
  assert.deepEqual(handle.collected.stdout.readFrom(0), { text: 'mnop', lossy: true })
  assert.deepEqual(handle.collected.stderr.readFrom(0), { text: 'mnop', lossy: true })
})

test('shared fixture refuses the obsolete collect wrapper before starting a process', () => {
  assert.throws(() => subprocess.spawn({
    stdio: { stdout: { collect: { maxBytes: 4 } }, stderr: { maxBytes: 4 } },
  }), /flat finite byte cap/)
})

test('shared fixture rejects a pre-aborted signal without starting a child', (t) => {
  const children = observeSpawn(t)
  const controller = new AbortController()
  controller.abort()
  assert.throws(() => subprocess.spawn(specFor('process.exit(0)', controller.signal)), { name: 'AbortError' })
  assert.equal(children.length, 0)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})

test('shared fixture terminates after a running abort and removes its signal listener', { timeout: 5000 }, async (t) => {
  const children = observeSpawn(t)
  const controller = new AbortController()
  const handle = subprocess.spawn(specFor('process.stdout.write("ready");setInterval(() => {}, 60000)', controller.signal))
  await once(children[0].stdout, 'data')
  const schedule = t.mock.method(globalThis, 'setTimeout')
  const clear = t.mock.method(globalThis, 'clearTimeout')
  controller.abort()
  const graceTimer = schedule.mock.calls[0].result
  const outcome = await beforeDeadline(handle.done)
  assert.equal(outcome.exitCode, null)
  assert.equal(outcome.signal, 'SIGTERM')
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  assert.ok(clear.mock.calls.some(({ arguments: args }) => args[0] === graceTimer), 'close clears the pending grace timer')
  assert.equal(children[0].listenerCount('close'), 0)
  assert.equal(children[0].listenerCount('error'), 0)
})

test('shared fixture escalates a TERM-resistant child after grace', { timeout: 5000 }, async (t) => {
  const children = observeSpawn(t)
  const controller = new AbortController()
  const handle = subprocess.spawn(specFor('process.on("SIGTERM", () => {});process.stdout.write("ready");setInterval(() => {}, 60000)', controller.signal))
  await once(children[0].stdout, 'data')
  controller.abort()
  const outcome = await beforeDeadline(handle.done)
  assert.equal(outcome.exitCode, null)
  assert.equal(outcome.signal, process.platform === 'win32' ? 'SIGTERM' : 'SIGKILL')
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})

test('shared fixture timeout terminates a child that overflows then keeps running', { timeout: 5000 }, async (t) => {
  const children = observeSpawn(t)
  const schedule = t.mock.method(globalThis, 'setTimeout')
  const clear = t.mock.method(globalThis, 'clearTimeout')
  const runner = createGitRunner(subprocess, 60000, 4)
  const running = runner.run([process.execPath, '-e', 'process.stdout.write("abcdefghijklmnop");setInterval(() => {}, 60000)'], { cwd: process.cwd() })
  const { arguments: [onTimeout, timeoutMs], result: runnerTimer } = schedule.mock.calls[0]
  assert.equal(timeoutMs, 60000)
  await once(children[0].stdout, 'data')
  // Fire the observed deadline only after the overflow handshake, not during startup.
  onTimeout()
  const result = await beforeDeadline(running)
  assert.equal(result.exitCode, null)
  assert.equal(result.timedOut, true)
  assert.equal(result.cancelled, false)
  assert.equal(result.stdout, 'mnop')
  assert.equal(result.stdoutLossy, true)
  assert.notEqual(children[0].signalCode, null, 'child actually exited, not just a timeout flag')
  assert.ok(clear.mock.calls.some(({ arguments: args }) => args[0] === runnerTimer), 'runner finally clears its real deadline timer')
})

test('shared fixture caller cancellation retains output and is not timeout', { timeout: 5000 }, async (t) => {
  const children = observeSpawn(t)
  const controller = new AbortController()
  const runner = createGitRunner(subprocess, 5000, 4)
  const running = runner.run([process.execPath, '-e', 'process.stdout.write("abcdefghijklmnop");setInterval(() => {}, 60000)'], { cwd: process.cwd(), signal: controller.signal })
  await once(children[0].stdout, 'data')
  controller.abort()
  const result = await beforeDeadline(running)
  assert.equal(result.exitCode, null)
  assert.equal(result.cancelled, true)
  assert.equal(result.timedOut, false)
  assert.equal(result.stdout, 'mnop')
  assert.equal(result.stdoutLossy, true)
})

test('shared fixture normal exit retains UTF-8 byte tails and cleans signal listeners', async (t) => {
  observeSpawn(t)
  const controller = new AbortController()
  const handle = subprocess.spawn(specFor('process.stdout.write("中中");process.stderr.write("中中")', controller.signal))
  assert.equal((await handle.done).exitCode, 0)
  assert.deepEqual(handle.collected.stdout.readFrom(0), { text: '�中', lossy: true })
  assert.deepEqual(handle.collected.stderr.readFrom(0), { text: '�中', lossy: true })
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  controller.abort()
})

test('shared fixture spawn failure rejects and cleans its signal listener', async (t) => {
  const children = observeSpawn(t)
  const controller = new AbortController()
  const spec = specFor('', controller.signal)
  spec.argv = ['git-panel-intentionally-missing-executable']
  const handle = subprocess.spawn(spec)
  const schedule = t.mock.method(globalThis, 'setTimeout')
  const clear = t.mock.method(globalThis, 'clearTimeout')
  controller.abort()
  const graceTimer = schedule.mock.calls[0].result
  await assert.rejects(handle.done, { code: 'ENOENT' })
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  assert.ok(clear.mock.calls.some(({ arguments: args }) => args[0] === graceTimer), 'error clears the pending grace timer')
  assert.equal(children[0].listenerCount('close'), 0)
  assert.equal(children[0].listenerCount('error'), 0)
})
