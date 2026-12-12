/**
 * Git command execution over the host subprocess service.
 *
 * Only a tiny slice of the subprocess contract is needed; its types come from
 * the host so output dispositions cannot drift behind a structural cast.
 */
import { readFile } from 'node:fs/promises'
import type { SubprocessHandle, SubprocessOutputRead, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { FILE_COPY_MAX_BYTES } from './types.js'

type SpawnSpec = Pick<SubprocessSpawnSpec, 'argv' | 'cwd' | 'stdio' | 'graceMs' | 'signal' | 'env'>
type OutputRead = Pick<SubprocessOutputRead, 'text' | 'lossy' | 'spillPath'>
type SpawnHandle = Pick<SubprocessHandle, 'done' | 'collected'>

/** Minimal subprocess service face the adapter consumes. */
export interface SubprocessLike {
  spawn(spec: SpawnSpec): SpawnHandle
}

export interface GitRunResult {
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
  /** The caller's own signal aborted the run (navigation/reset), not our timeout. */
  readonly cancelled: boolean
  readonly stdoutLossy: boolean
}

export interface GitRunner {
  run(argv: readonly string[], opts: {
    readonly cwd: string
    readonly signal?: AbortSignal
    readonly stdinData?: string
    /** Extra child env entries, merged over the runner's own git env. */
    readonly env?: Readonly<Record<string, string | undefined>>
    /**
     * Per-run stdout collect ceiling for bounded reads of file bodies.
     * Clamped to the shared `FILE_COPY_MAX_BYTES` envelope plus slack.
     */
    readonly collectMaxBytes?: number
    /** A lossy answer is unusable for this bounded, optional query. */
    readonly spill?: false
  }): Promise<GitRunResult>
}

/** Reads above the profile cap are bounded by the copy/view envelope.
 * +64 KiB covers the trailing-newline and decoding slack
 * without letting an arbitrary caller raise the ceiling further. */
const MAX_COLLECT_BYTES = FILE_COPY_MAX_BYTES + 64 * 1024

function collectCap(requested: number | undefined, configured: number): number {
  if (requested === undefined || !Number.isFinite(requested)) return configured
  return Math.min(Math.max(1, Math.floor(requested)), MAX_COLLECT_BYTES)
}

/**
 * Adapt the subprocess service into a `GitRunner` with a per-command timeout.
 * A timed-out run resolves (never rejects) with `timedOut: true`; only
 * spawn-level failures (e.g. git not installed) reject.
 */
export function createGitRunner(subprocess: SubprocessLike, timeoutMs: number, maxBytes: number): GitRunner {
  const spillMaxBytes = maxBytes * 16
  return {
    async run(argv, opts) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      const stdoutMaxBytes = collectCap(opts.collectMaxBytes, maxBytes)
      try {
        const signal = opts.signal === undefined
          ? controller.signal
          : AbortSignal.any([controller.signal, opts.signal])
        let handle: SpawnHandle
        let outcome: Awaited<SpawnHandle['done']>
        try {
          handle = subprocess.spawn({
            argv,
            cwd: opts.cwd,
            env: {
              // Never let a network command (fetch/pull) block on an interactive
              // credential or host-key prompt: with stdin ignored git would hang
              // until the timeout. GIT_TERMINAL_PROMPT=0 makes it fail fast instead,
              // and is harmless for the non-network commands that share this runner.
              GIT_TERMINAL_PROMPT: '0',
              // Read-only commands (`status`, `diff`) refresh the stat cache and
              // write `.git/index` behind an `index.lock`; a user or agent running
              // `git add` at that moment then fails on the lock. Optional locks off
              // keeps those refresh writes out of the index; commands that must
              // write it (add/commit/restore) take their own lock as usual.
              GIT_OPTIONAL_LOCKS: '0',
              // Path arguments are work-tree paths from git's own output, never
              // patterns: with pathspec expansion on, a name containing glob
              // metacharacters (`app/[id].tsx`) or magic (`:/`) also matches other
              // files, so a discard would rewrite them. Commands that consume
              // pathspecs themselves (`check-ignore`, `stash -u`) reject or misread
              // the literal flag. The opposite case is `log` / `rev-list`, whose
              // pattern this plugin builds: a GIT_*PATHSPECS setting inherited from
              // the shell would silently change that pattern (literal or no-glob
              // finds nothing, glob stops `*` at a `/`), so their expansion mode is
              // pinned as well. See pathspecEnv.
              ...pathspecEnv(argv),
              ...opts.env,
            },
            stdio: {
              stdin: opts.stdinData === undefined ? 'ignore' : { data: opts.stdinData },
              stdout: { maxBytes: stdoutMaxBytes, ...(opts.spill === false ? {} : { spill: { maxBytes: spillMaxBytes } }) },
              stderr: { maxBytes },
            },
            graceMs: 200,
            signal,
          })
          outcome = await handle.done
        } catch (error) {
          const cancelled = opts.signal?.aborted === true && !controller.signal.aborted
          if (controller.signal.aborted || opts.signal?.aborted === true) {
            return { exitCode: null, stdout: '', stderr: '', timedOut: !cancelled, cancelled, stdoutLossy: false }
          }
          throw error
        }
        const stdout = handle.collected.stdout?.readFrom(0)
        const stderr = handle.collected.stderr?.readFrom(0)
        const resolved = await resolveStdout(stdout)
        // Distinguish our timeout from a caller-driven abort (navigation/reset):
        // the latter must not be surfaced as a `timeout` error state.
        const cancelled = opts.signal?.aborted === true && !controller.signal.aborted
        return {
          exitCode: outcome.exitCode,
          stdout: resolved.text,
          stderr: stderr?.text ?? '',
          timedOut: controller.signal.aborted,
          cancelled,
          stdoutLossy: resolved.lossy,
        }
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

/**
 * Subcommands that receive a work-tree path list after `--` from this plugin.
 * Only for those does pathspec expansion have to be off (a name containing glob
 * metacharacters, `app/[id].tsx`, must not match other files), and the list is
 * the guard: `git check-ignore` and `git stash push` consume pathspecs
 * themselves and go fatal under `GIT_LITERAL_PATHSPECS`, so adding a `--` to
 * either must not turn the flag on for them. Subcommands absent from both sets
 * keep the inherited environment whatever their argv looks like.
 */
const LITERAL_PATHSPEC_COMMANDS: ReadonlySet<string> = new Set([
  'add', 'commit', 'checkout', 'diff', 'ls-files', 'reset', 'restore', 'rm', 'show', 'update-index',
])

/** Subcommands whose pathspec pattern this plugin composes itself (the history
 * search). Their expansion mode is pinned to git's default, because an inherited
 * GIT_LITERAL_PATHSPECS / GIT_NOGLOB_PATHSPECS / GIT_GLOB_PATHSPECS would turn a
 * correct pattern into a silent empty result. */
const EXPANSIVE_PATHSPEC_COMMANDS: ReadonlySet<string> = new Set(['log', 'rev-list'])

function pathspecEnv(argv: readonly string[]): Readonly<Record<string, string>> {
  const command = argv[1]
  if (command === undefined) return {}
  if (LITERAL_PATHSPEC_COMMANDS.has(command) && argv.includes('--')) return { GIT_LITERAL_PATHSPECS: '1' }
  if (EXPANSIVE_PATHSPEC_COMMANDS.has(command)) {
    // '0' disables each mode, restoring git's default wildmatch on every
    // supported version; leaving them unset would inherit the user's shell.
    return { GIT_LITERAL_PATHSPECS: '0', GIT_NOGLOB_PATHSPECS: '0', GIT_GLOB_PATHSPECS: '0' }
  }
  return {}
}

/** Resolve stdout: the in-memory tail, or the spill file when the read was lossy. */
async function resolveStdout(read: OutputRead | undefined): Promise<{ text: string; lossy: boolean }> {
  if (read === undefined) return { text: '', lossy: false }
  if (!read.lossy || read.spillPath === undefined) return { text: read.text, lossy: read.lossy }
  try {
    return { text: await readFile(read.spillPath, 'utf8'), lossy: false }
  } catch {
    return { text: read.text, lossy: true }
  }
}
