/**
 * Unit: the GitRunner env contract — GIT_LITERAL_PATHSPECS is injected only for
 * the whitelisted subcommands that receive a work-tree path list after `--`.
 * A glob metacharacter in a work-tree name (`app/[id].tsx`) must stay literal
 * for those commands, while pathspec consumers (`check-ignore`, `stash push`)
 * must never see the flag: it makes them go fatal.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGitRunner } from '../../lib/host/index.js'
import { FILE_COPY_MAX_BYTES } from '../../lib/host/types.js'

/** Recording fake subprocess: captures each spawn spec, answers empty output. */
function recordingSubprocess() {
  const specs = []
  return {
    specs,
    spawn(spec) {
      specs.push(spec)
      const output = { readFrom: () => ({ text: '', lossy: false }) }
      return {
        done: Promise.resolve({ exitCode: 0, signal: null }),
        collected: { stdout: output, stderr: output },
      }
    },
  }
}

const runner = (subprocess) => createGitRunner(subprocess, 5000, 1024)

async function envFor(argv, opts) {
  const subprocess = recordingSubprocess()
  await runner(subprocess).run(argv, { cwd: '/repo', ...opts })
  assert.equal(subprocess.specs.length, 1, `one spawn for ${argv.join(' ')}`)
  return subprocess.specs[0].env
}

test('a whitelisted subcommand with a -- path list runs literal', async () => {
  const env = await envFor(['git', 'diff', '--', 'app/[id].tsx'])
  assert.equal(env.GIT_LITERAL_PATHSPECS, '1')
})

test('mutating whitelisted subcommands run literal too', async () => {
  for (const argv of [
    ['git', 'restore', '--', 'app/[id].tsx'],
    ['git', 'rm', '--cached', '--', 'app/[id].tsx'],
    ['git', 'update-index', '--add', '--', 'app/[id].tsx'],
  ]) {
    assert.equal((await envFor(argv)).GIT_LITERAL_PATHSPECS, '1', argv.join(' '))
  }
})

test('pathspec consumers keep expansion even after a --', async () => {
  for (const argv of [
    ['git', 'check-ignore', '--', 'app/[id].tsx'],
    ['git', 'stash', 'push', '-u', '--', 'app/[id].tsx'],
  ]) {
    assert.equal((await envFor(argv)).GIT_LITERAL_PATHSPECS, undefined, argv.join(' '))
  }
})

test('pattern-composing subcommands pin the default expansion on', async () => {
  // The history search builds `:(top,icase)*<escaped>*`, whose meaning depends on
  // git's default wildmatch. Leaving these unset would inherit a GIT_*PATHSPECS
  // setting from the shell and turn a correct pattern into an empty result.
  for (const argv of [
    ['git', 'log', '--oneline', '--'],
    ['git', 'rev-list', 'HEAD', '--'],
    ['git', 'log', '--format=%H'],
  ]) {
    const env = await envFor(argv)
    assert.equal(env.GIT_LITERAL_PATHSPECS, '0', argv.join(' '))
    assert.equal(env.GIT_NOGLOB_PATHSPECS, '0', argv.join(' '))
    assert.equal(env.GIT_GLOB_PATHSPECS, '0', argv.join(' '))
  }
})

test('a whitelisted subcommand without -- keeps the default expansion', async () => {
  const env = await envFor(['git', 'diff', 'HEAD'])
  assert.equal(env.GIT_LITERAL_PATHSPECS, undefined)
})

test('the prompt and optional-locks env is always on', async () => {
  const env = await envFor(['git', 'status', '--porcelain=v1', '-z'])
  assert.equal(env.GIT_TERMINAL_PROMPT, '0')
  assert.equal(env.GIT_OPTIONAL_LOCKS, '0')
})

test('caller-supplied env overrides the pinned pathspec mode', async () => {
  // opts.env spreads last, so a caller can still force a mode the runner pins.
  const env = await envFor(['git', 'log', '--format=%H'], { env: { GIT_LITERAL_PATHSPECS: '1' } })
  assert.equal(env.GIT_LITERAL_PATHSPECS, '1')
})

test('a per-run collect ceiling can be raised for one read and is clamped', async () => {
  // The commit file view promises the shared copy envelope even when the
  // profile's maxBytes is lower; only that read may opt into the wider collect.
  const subprocess = recordingSubprocess()
  await runner(subprocess).run(['git', 'cat-file', 'blob', 'HEAD:a.txt'], {
    cwd: '/repo',
    collectMaxBytes: 4096,
  })
  assert.equal(subprocess.specs[0].stdio.stdout.maxBytes, 4096, 'stdout uses the per-run ceiling')
  assert.equal(subprocess.specs[0].stdio.stderr.maxBytes, 1024, 'stderr keeps the configured ceiling')
  assert.equal('collect' in subprocess.specs[0].stdio.stdout, false, 'host output mode is flat')
  assert.equal('collect' in subprocess.specs[0].stdio.stderr, false, 'host output mode is flat')
  assert.deepEqual(subprocess.specs[0].stdio.stdout, { maxBytes: 4096, spill: { maxBytes: 1024 * 16 } }, 'stdout keeps the configured 16x complete spill budget')
  assert.deepEqual(subprocess.specs[0].stdio.stderr, { maxBytes: 1024 }, 'stderr never requests an unused spill artifact')

  const huge = recordingSubprocess()
  await runner(huge).run(['git', 'cat-file', 'blob', 'HEAD:a.txt'], {
    cwd: '/repo',
    collectMaxBytes: 64 * 1024 * 1024,
  })
  const cap = huge.specs[0].stdio.stdout.maxBytes
  assert.ok(cap <= FILE_COPY_MAX_BYTES + 64 * 1024, `an arbitrary request is clamped (${cap})`)
})

test('pre-aborted spawn is classified as cancellation, not a spawn failure', async () => {
  const controller = new AbortController()
  controller.abort()
  const subprocess = {
    spawn(spec) {
      assert.equal(spec.signal.aborted, true)
      const error = new Error('aborted before spawn')
      error.name = 'AbortError'
      throw error
    },
  }
  assert.deepEqual(await runner(subprocess).run(['git', 'status'], { cwd: '/repo', signal: controller.signal }), {
    exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: true, stdoutLossy: false,
  })
})

test('non-aborted synchronous spawn failures still reject', async () => {
  const error = new Error('missing executable')
  const subprocess = { spawn() { throw error } }
  await assert.rejects(runner(subprocess).run(['git', 'status'], { cwd: '/repo' }), (actual) => actual === error)
})

test('caller cancellation of done preserves cancellation classification', async () => {
  const controller = new AbortController()
  const subprocess = {
    spawn(spec) {
      return { done: new Promise((_, reject) => {
        spec.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      }) }
    },
  }
  const running = runner(subprocess).run(['git', 'status'], { cwd: '/repo', signal: controller.signal })
  controller.abort()
  const result = await running
  assert.equal(result.cancelled, true)
  assert.equal(result.timedOut, false)
})

test('timeout retains precedence when caller and runner signals both abort', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const controller = new AbortController()
  let rejectDone
  const subprocess = { spawn() { return { done: new Promise((_, reject) => { rejectDone = reject }) } } }
  const running = createGitRunner(subprocess, 20, 4).run(['git', 'status'], { cwd: '/repo', signal: controller.signal })
  controller.abort()
  t.mock.timers.tick(20)
  rejectDone(new Error('aborted'))
  const result = await running
  assert.equal(result.cancelled, false)
  assert.equal(result.timedOut, true)
})
