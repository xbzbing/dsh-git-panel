/**
 * Shared git test scaffolding: a child_process-backed `subprocess` service
 * matching the host's `SubprocessLike` face, a `git` runner for building
 * fixture repositories, and the configured `GitRunner` the host would build
 * from the same face.
 *
 * Repositories are real (temporary directories); only the subprocess service is
 * a stand-in. Callers that create fixtures under a temp dir still import
 * `_tmp-ceiling.mjs` themselves — this module starts no git process on import.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { createGitRunner, DEFAULT_CONFIG } from '../../lib/host/index.js'

/** child_process-backed subprocess service matching SubprocessLike.
 * Keeps the same byte-bounded tail as a provider with unavailable spill storage.
 * Full spill recovery is exercised separately against the pinned real providers. */
export const subprocess = {
  spawn(spec) {
    const maxOut = spec.stdio.stdout.maxBytes
    const maxErr = spec.stdio.stderr.maxBytes
    assert.ok(Number.isSafeInteger(maxOut) && maxOut > 0, 'stdout needs a flat finite byte cap')
    assert.ok(Number.isSafeInteger(maxErr) && maxErr > 0, 'stderr needs a flat finite byte cap')
    if (spec.signal?.aborted) {
      const error = new Error('aborted before spawn')
      error.name = 'AbortError'
      throw error
    }
    const child = nodeSpawn(spec.argv[0], spec.argv.slice(1), {
      cwd: spec.cwd,
      env: { ...process.env, ...(spec.env ?? {}) },
    })
    let out = Buffer.alloc(0)
    let err = Buffer.alloc(0)
    let outLossy = false
    let errLossy = false
    child.stdout.on('data', (d) => {
      outLossy ||= out.length + d.length > maxOut
      out = Buffer.concat([out, d]).subarray(-maxOut)
    })
    child.stderr.on('data', (d) => {
      errLossy ||= err.length + d.length > maxErr
      err = Buffer.concat([err, d]).subarray(-maxErr)
    })
    const done = new Promise((resolve, reject) => {
      let settled = false
      let aborting = false
      let killTimer
      const cleanup = () => {
        settled = true
        clearTimeout(killTimer)
        spec.signal?.removeEventListener('abort', onAbort)
        child.removeListener('error', onError)
        child.removeListener('close', onClose)
      }
      const onError = (error) => { cleanup(); reject(error) }
      const onClose = (code, signal) => { cleanup(); resolve({ exitCode: code, signal }) }
      const onAbort = () => {
        if (settled || aborting) return
        aborting = true
        // Node terminates Windows children immediately; POSIX gets TERM then KILL.
        killTimer = setTimeout(() => { if (!settled) child.kill('SIGKILL') }, spec.graceMs ?? 200)
        child.kill('SIGTERM')
      }
      child.once('error', onError)
      child.once('close', onClose)
      spec.signal?.addEventListener('abort', onAbort, { once: true })
      if (spec.signal?.aborted) onAbort()
    })
    if (typeof spec.stdio.stdin === 'object') child.stdin.end(spec.stdio.stdin.data)
    else child.stdin.end()
    return {
      done,
      collected: {
        stdout: { readFrom: () => ({ text: out.toString('utf8'), lossy: outLossy }) },
        stderr: { readFrom: () => ({ text: err.toString('utf8'), lossy: errLossy }) },
      },
    }
  },
}

/** Run one git command in `cwd`; rejects with its stderr on a non-zero exit. */
export function runGit(cwd, args) {
  return new Promise((resolve, reject) => {
    const c = nodeSpawn('git', args, { cwd })
    let err = ''
    c.stderr.on('data', (d) => { err += d })
    c.on('close', (code) => (code === 0 ? resolve() : reject(new Error('git ' + args.join(' ') + ': ' + err))))
  })
}

/** The git runner the host builds: same subprocess face, same configured limits. */
export function gitRunner() {
  return createGitRunner(subprocess, DEFAULT_CONFIG.timeoutMs, DEFAULT_CONFIG.maxBytes)
}
