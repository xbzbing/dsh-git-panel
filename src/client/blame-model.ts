/**
 * Blame data for one displayed text, shaped for the source view: the run a
 * line belongs to, and how old its commit is next to the file's other commits.
 *
 * Pure functions over the wire answer — no React, no RPC — so `node --test`
 * can exercise them from the ESM bundle.
 */
import type { FileBlameCommit, FileBlameRange, GitQueryResult, GitQueryResponse } from './types.js'
import type { GitKey } from './locales.js'

type T = (key: GitKey, params?: Record<string, string | number>) => string
const DAY_MS = 86_400_000

/** The wire answer of one `blame` query. */
export type BlameResult = Extract<GitQueryResult, { kind: 'blame' }>

/** Age steps of the standing column's shade, newest first. */
export type BlameAge = 0 | 1 | 2 | 3 | 4

export interface BlameIndex {
  /** Lines in the blamed text. */
  readonly lines: number
  /** Line runs in line order: they never overlap and never touch. */
  readonly ranges: readonly FileBlameRange[]
  readonly commits: ReadonlyMap<string, FileBlameCommit>
  /** Where each commit's author time ranks among the file's commits. */
  readonly ages: ReadonlyMap<string, BlameAge>
}

/**
 * Index a blame answer for lookup by line. Returns null for an answer whose
 * parts do not agree — a run outside the text, a commit the answer never
 * describes — because a run shown against the wrong line names the wrong
 * commit, which is worse than showing no blame.
 */
export function indexBlame(result: BlameResult): BlameIndex | null {
  const commits = new Map<string, FileBlameCommit>()
  for (const commit of result.commits) {
    if (typeof commit.hash !== 'string' || commit.hash === '' || commits.has(commit.hash)) return null
    commits.set(commit.hash, commit)
  }
  let end = 0
  for (const range of result.ranges) {
    if (!Number.isInteger(range.start) || !Number.isInteger(range.count) || range.start !== end + 1
      || range.count < 1 || range.start + range.count - 1 > result.lines) return null
    if (range.commit !== null && !commits.has(range.commit)) return null
    end = range.start + range.count - 1
  }
  if (end !== result.lines) return null
  return { lines: result.lines, ranges: result.ranges, commits, ages: rankAges(commits) }
}

/**
 * Rank the commits by author time, newest first, and split them into five
 * bands of equal head-count. Bands are relative to this file on purpose: a
 * file written last week and one written over five years each get the whole
 * shade range, so the column always tells its newer lines from its older ones.
 * Ties break on the hash, keeping the shade the same across renders.
 */
function rankAges(commits: ReadonlyMap<string, FileBlameCommit>): ReadonlyMap<string, BlameAge> {
  const ordered = [...commits.values()].sort((a, b) => b.time - a.time || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0))
  const ages = new Map<string, BlameAge>()
  ordered.forEach((commit, rank) => {
    ages.set(commit.hash, Math.min(4, Math.floor((rank * 5) / ordered.length)) as BlameAge)
  })
  return ages
}

/** Business-colour share (percent) of an age band's bar in the column. */
export function blameAgeTone(age: BlameAge): number {
  return [100, 72, 50, 32, 16][age]
}

/** The run line `line` (1-based) belongs to, or undefined outside the text. */
export function blameAt(index: BlameIndex | null, line: number): FileBlameRange | undefined {
  if (index === null || !Number.isInteger(line) || line < 1 || line > index.lines) return undefined
  const ranges = index.ranges
  let low = 0
  let high = ranges.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const range = ranges[mid]
    if (line < range.start) high = mid - 1
    else if (line >= range.start + range.count) low = mid + 1
    else return range
  }
  return undefined
}

/**
 * The runs of a window of lines, aligned with it: entry `n` is the run of
 * line `first + n + 1`. A mounted window asks once instead of searching per
 * row; equal neighbouring entries are the same object, though a row tells
 * whether it opens its run by the run's own start line.
 */
export function blameWindow(index: BlameIndex | null, first: number, last: number): ReadonlyArray<FileBlameRange | undefined> {
  const rows: Array<FileBlameRange | undefined> = []
  if (index === null) return rows
  let range = blameAt(index, first + 1)
  for (let line = first + 1; line <= last; line++) {
    if (range === undefined || line >= range.start + range.count) range = blameAt(index, line)
    rows.push(range)
  }
  return rows
}

/** What the source view knows about the blame of the text it is showing. */
export type BlameState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly index: BlameIndex }
  /** The path has no history in `HEAD`: an untracked file, or no commit yet. */
  | { readonly kind: 'untracked' }
  | { readonly kind: 'too-large' }
  /** The file changed while it was being blamed, and reading it again did not help. */
  | { readonly kind: 'stale' }
  /** The text cannot be blamed as displayed (binary, or transformed by Git). */
  | { readonly kind: 'unavailable' }
  /** Any other refusal: a timeout, a git error, a lost connection. */
  | { readonly kind: 'failed' }

const IDLE: BlameState = { kind: 'idle' }

/** Classify a query answer. Only a complete, consistent answer is `ready`. */
export function blameStateOf(res: GitQueryResponse): BlameState {
  if (res.ok) {
    if (res.value.kind !== 'blame') return IDLE
    const index = indexBlame(res.value)
    return index === null ? { kind: 'unavailable' } : { kind: 'ready', index }
  }
  switch (res.error.code) {
    case 'not-tracked': return { kind: 'untracked' }
    case 'blame-too-large': return { kind: 'too-large' }
    case 'blame-stale': return { kind: 'stale' }
    case 'blame-unavailable': return { kind: 'unavailable' }
    // The browser shows a folder that is no repository: nothing to trace.
    case 'not-a-git-repo': return { kind: 'unavailable' }
    case 'cancelled': return IDLE
    default: return { kind: 'failed' }
  }
}

/** The first seven hash characters, the spelling Git itself uses for a
 * short hash; the whole hash stays available for copying and for lookup. */
export function blameShortHash(hash: string): string {
  return hash.slice(0, 7)
}

/**
 * How long ago a commit was authored, in the words the dictionary has: days
 * up to a month, then months, then years. It is said of a commit in hover
 * hints; the standing column shows the date itself.
 */
export function blameAgeText(timeMs: number, now: number, t: T): string {
  const days = Math.floor(Math.max(0, now - timeMs) / DAY_MS)
  if (days < 1) return t('files.blameAgeToday')
  if (days < 30) return t('files.blameAgeDays', { n: days })
  if (days < 365) return t('files.blameAgeMonths', { n: Math.floor(days / 30) })
  return t('files.blameAgeYears', { n: Math.floor(days / 365) })
}

/** Whether asking again could change the answer. A refusal that describes the
 * file (untracked, too long, not blameable as displayed) will not. */
export function blameRetryable(state: BlameState): boolean {
  return state.kind === 'stale' || state.kind === 'failed'
}
