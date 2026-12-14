import type { GitRunResult } from './git.js'
import type { GitActionResult } from './types.js'
import { isSafeBranchName } from './validate.js'

export const PUSH_OUTPUT_MAX_BYTES = 256 * 1024
const DISPLAY_REFS = 4
const DISPLAY_REF_CHARS = 160

type PushError = Extract<GitActionResult, { ok: false }>['error']

/** Strip embedded URL credentials from git diagnostics. Match through the
 * last @ in the authority, including a password with an unescaped @. */
export function scrubCredentials(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s]*@/gi, '$1')
}

interface RefStatus {
  ref: string
  status: 'updated' | 'unchanged' | 'rejected' | 'unconfirmed'
  reason?: string
  outdated?: boolean
}

function parseRefStatus(line: string): RefStatus | undefined {
  const match = /^([ *=+!\-])\t([^:\p{Cc}]*):(HEAD|refs\/[^:\t]+)\t(.+)$/u.exec(line)
  if (!match) return undefined
  const [, flag, source, ref, summary] = match
  if (!isSafeBranchName(ref) || ref.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.lock'))) return undefined
  if (source === '' && flag !== '-' && flag !== '!') return undefined
  switch (flag) {
    case '=': return summary === '[up to date]' ? { ref, status: 'unchanged' } : undefined
    case '*': return /^\[new (?:branch|tag|reference)\]$/.test(summary) ? { ref, status: 'updated' } : undefined
    case '-': return summary === '[deleted]' && source === '' ? { ref, status: 'updated' } : undefined
    case ' ': return /^[0-9a-f]{4,64}\.\.[0-9a-f]{4,64}$/.test(summary) ? { ref, status: 'updated' } : undefined
    case '+': return /^[0-9a-f]{4,64}\.\.\.[0-9a-f]{4,64} \(forced update\)$/.test(summary) ? { ref, status: 'updated' } : undefined
    case '!': {
      // Remote-supplied reasons may contain URLs or arbitrary text. Surface
      // known Git reasons only, not raw server text or stdout destination lines.
      if (summary === '[rejected] (non-fast-forward)' || summary === '[rejected] (fetch first)') {
        return { ref, status: 'rejected', reason: 'non-fast-forward', outdated: ref.startsWith('refs/heads/') }
      }
      if (summary === '[rejected] (already exists)') return { ref, status: 'rejected', reason: 'already exists' }
      if (summary === '[remote rejected] (hook declined)' || /^\[remote rejected\] \((?:pre-receive|update) hook declined\)$/.test(summary)) {
        return { ref, status: 'rejected', reason: 'remote hook declined' }
      }
      if (/^\[(?:remote )?rejected\](?: \(.*\))?$/.test(summary)) return { ref, status: 'rejected' }
      if (/^\[remote failure\](?: \(.*\))?$/.test(summary)) return { ref, status: 'unconfirmed' }
      return undefined
    }
    default: return undefined
  }
}

function describeRefs(rows: readonly RefStatus[]): string {
  const examples = rows.slice(0, DISPLAY_REFS).map(({ ref, reason }) => {
    const printable = ref.replace(/[\p{Cc}\p{Cf}]/gu, '\ufffd')
    const shortened = printable.length > DISPLAY_REF_CHARS ? `${Array.from(printable).slice(0, DISPLAY_REF_CHARS).join('')}…` : printable
    return reason === undefined ? shortened : `${shortened} (${reason})`
  })
  if (rows.length > DISPLAY_REFS) examples.push(`and ${rows.length - DISPLAY_REFS} more`)
  return examples.join(', ')
}

/** Parse documented `git push --porcelain` stdout (LC_ALL=C). Only complete,
 * recognizable ref rows establish state; `=` does not attest to a write.
 * https://git-scm.com/docs/git-push#_output */
export function classifyPushFailure(run: GitRunResult, tagRef?: string): PushError {
  const updated: RefStatus[] = []
  const failed: RefStatus[] = []
  let complete = !run.stdoutLossy && run.stdout.length <= PUSH_OUTPUT_MAX_BYTES && run.stdout.endsWith('\n')
  if (complete) {
    let inReport = false
    for (const record of run.stdout.split('\n')) {
      const line = record.endsWith('\r') ? record.slice(0, -1) : record
      if (line.startsWith('To ')) inReport = true
      else if (line === 'Done') inReport = false
      else if (inReport && /^.\t/.test(line)) {
        const row = parseRefStatus(line)
        if (!row || (tagRef !== undefined && row.ref !== tagRef)) complete = false
        else if (row.status === 'updated') updated.push(row)
        else if (row.status !== 'unchanged') failed.push(row)
      }
    }
  }

  const failureLabel = failed.some((row) => row.status === 'unconfirmed') ? 'Rejected or unconfirmed' : 'Rejected'
  const detail = failed.length ? `${failureLabel}: ${describeRefs(failed)}` : undefined
  // If a ref-shaped line in the report did not parse, do not claim a write
  // based on an ambiguous transcript. Non-ref Git lines (upstream setup,
  // group descriptions) are not evidence either way.
  if (complete && updated.length) {
    return { code: 'push-partial', message: `Updated: ${describeRefs(updated)}. ${detail ?? 'The remaining push outcome could not be confirmed'}.` }
  }
  // Authentication/connection diagnostics come from stderr only, never from
  // ref names (which are data and could coincidentally contain these phrases).
  const diagnostic = scrubCredentials(run.stderr.split('\n').filter((line) => !line.startsWith('hint:')).join('\n').trim())
  if (/Authentication failed|could not read (Username|Password)|terminal prompts disabled|Permission denied \(publickey\)|Host key verification failed/i.test(run.stderr)) {
    return { code: 'auth-failed', message: diagnostic || 'authentication failed' }
  }
  if (complete && failed.length > 0 && failed.every((row) => row.status === 'rejected')) {
    if (tagRef !== undefined && failed.every((row) => row.reason === 'already exists')) return { code: 'tag-exists-remote' }
    if (tagRef === undefined && failed.every((row) => row.ref.startsWith('refs/tags/'))) return { code: 'push-tag-rejected', message: detail }
    if (failed.every((row) => row.outdated)) return { code: 'push-non-fast-forward', message: detail }
  }
  return { code: 'git-error', message: (complete ? detail : undefined) ?? (diagnostic || `git push exited ${run.exitCode ?? -1}`) }
}
