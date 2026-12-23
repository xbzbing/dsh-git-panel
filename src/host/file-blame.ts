/**
 * File-browser blame: which commit last changed each line of one working-tree
 * file, for exactly the text the browser is showing.
 *
 * Git reads the file from the working tree itself, so what it blames is the
 * file as it stands when the command runs — not necessarily the text an
 * earlier `file-content` read sent to the browser. An answer is therefore bound
 * to one text: the caller passes the hash of the displayed text, and the lines
 * Git printed are compared with the file as read here. When either proof fails
 * the answer is `blame-stale` and the browser re-reads the file, instead of
 * pinning commits to the wrong line numbers.
 */
import type { GitPanelConfig, SnapshotDeps } from './core.js'
import { runCommand } from './core.js'
import { sha256Hex } from './edit-info.js'
import type { FileBlameCommit, FileBlameRange, GitErrorCode, GitQueryResponse } from './types.js'
import { BLAME_MAX_LINES, FILE_COPY_MAX_BYTES } from './types.js'
import { isGitInternalPath, isSafePath } from './validate.js'

const SHA256 = /^[0-9a-f]{64}$/
const HEADER = /^([0-9a-f]{40}|[0-9a-f]{64}) (\d+) (\d+)(?: (\d+))?$/
/** Git's own refusal for a path that has no history in `HEAD`. The second
 * and third spellings are the unborn HEAD (a repository without commits), as
 * current and older Git word it. */
const NO_HISTORY = /^fatal: (?:no such path '.*' in HEAD|no such ref: HEAD|bad revision 'HEAD')$/m

/**
 * A hover must never reach the network. In a partial clone a blob the blame
 * walk needs may be missing; without these two entries Git would lazily fetch
 * it, so an accidental pointer rest could start a transfer the user never
 * asked for. The command then fails, and the browser says blame is unavailable.
 */
const BLAME_ENV = { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' } as const

/** Identity of a displayed text: what a `blame` request sends back as
 * `expectedSha256`. Hashed over the UTF-8 encoding of `content`, so it names
 * the text the browser holds rather than the bytes that produced it. */
export function blameContentHash(content: string): string {
  return sha256Hex(Buffer.from(content, 'utf8'))
}

interface Group {
  readonly start: number
  readonly count: number
  readonly commit: string | null
  readonly origPath: string
  /** Content lines seen so far. */
  seen: number
}

export interface BlamePorcelain {
  readonly ranges: readonly FileBlameRange[]
  readonly commits: readonly FileBlameCommit[]
  /** The blamed text as Git printed it, one entry per line. */
  readonly lines: readonly string[]
}

const NOTHING: BlamePorcelain = { ranges: [], commits: [], lines: [] }

/**
 * Parse `git blame --porcelain` output into line runs and commits. Returns
 * null for anything that is not a complete, well-formed answer — a stream cut
 * off by the output cap, or a record that does not line up — because a
 * partial answer would attribute the wrong commit to some lines.
 *
 * Only the fields the browser shows are kept. The author's mail address, the
 * committer facts, the boundary mark and the rename hints are read past: the
 * address is personal data the browser never displays, and the boundary mark
 * is no guide to a shallow history (Git sets it on every root commit too).
 */
export function parseBlamePorcelain(output: string): BlamePorcelain | null {
  // A stream that does not end after a whole line was cut off. An empty file
  // is a complete answer with no lines.
  if (output === '') return NOTHING
  if (!output.endsWith('\n')) return null
  const rows = output.slice(0, -1).split('\n')
  const commits = new Map<string, FileBlameCommit>()
  const groups: Group[] = []
  const facts = new Map<string, { author: string; time: string; subject: string; filename: string }>()
  const lines: string[] = []
  // A run ends with exactly the number of content lines its header announced.
  const closed = (group: Group | null): boolean => group === null || group.seen === group.count
  let group: Group | null = null
  for (let i = 0; i < rows.length; i++) {
    const head = HEADER.exec(rows[i])
    if (head === null) return null
    const [, oid, , finalText, countText] = head
    // Final line numbers count the file's lines in order, starting at one.
    if (Number(finalText) !== lines.length + 1) return null
    if (countText === undefined) {
      // A continuation of the open run: the same commit, no header of its own.
      if (group === null || (group.commit === null ? !isUncommitted(oid) : oid !== group.commit)) return null
    } else {
      if (!closed(group)) return null
      // Git prints a commit's facts with the first run it names them in only.
      // A later run of the same commit carries nothing but the line above, so
      // the facts are kept per commit and completed from either.
      const known = facts.get(oid)
      let author = known?.author
      let time = known?.time
      let subject = known?.subject
      let filename = known?.filename
      // A run's header fields run up to its first content line.
      while (i + 1 < rows.length && !rows[i + 1].startsWith('\t')) {
        const row = rows[++i]
        const cut = row.indexOf(' ')
        // A flag such as `boundary` has no value; nothing here reads it.
        if (cut === -1) continue
        const value = row.slice(cut + 1)
        switch (row.slice(0, cut)) {
          case 'author': author = value; break
          case 'author-time': time = value; break
          case 'summary': subject = value; break
          case 'filename': filename = value; break
          default: break
        }
      }
      const origPath = filename === undefined ? null : unquoteGitPath(filename)
      // The path goes back to the browser and returns as a diff request, so it
      // has to be a path that request would accept.
      if (origPath === null || !isSafePath(origPath) || isGitInternalPath(origPath)) return null
      const count = Number(countText)
      if (count < 1) return null
      const uncommitted = isUncommitted(oid)
      if (author === undefined || subject === undefined || time === undefined || filename === undefined || !/^\d{1,15}$/.test(time)) return null
      facts.set(oid, { author, time, subject, filename })
      group = { start: lines.length + 1, count, commit: uncommitted ? null : oid, origPath, seen: 0 }
      groups.push(group)
      if (!uncommitted && !commits.has(oid)) commits.set(oid, { hash: oid, author, time: Number(time), subject })
    }
    const content = rows[i + 1]
    if (content === undefined || !content.startsWith('\t') || group === null) return null
    i++
    lines.push(content.slice(1))
    group.seen++
  }
  if (!closed(group)) return null
  return { ranges: mergeRuns(groups), commits: [...commits.values()], lines }
}

function isUncommitted(oid: string): boolean {
  return /^0+$/.test(oid)
}

/** Git already emits one run per commit; joining equal neighbours keeps the
 * answer minimal even if that ever changes. */
function mergeRuns(groups: readonly Group[]): FileBlameRange[] {
  const ranges: FileBlameRange[] = []
  for (const { start, count, commit, origPath } of groups) {
    const last = ranges[ranges.length - 1]
    if (last !== undefined && last.commit === commit && last.origPath === origPath && last.start + last.count === start) {
      ranges[ranges.length - 1] = { ...last, count: last.count + count }
    } else {
      ranges.push({ start, count, commit, origPath })
    }
  }
  return ranges
}

const SIMPLE_ESCAPES: Readonly<Record<string, number>> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '"': 34, '\\': 92 }

/**
 * A path exactly as Git prints it in a porcelain header. Git quotes a path
 * C-style when it holds a quote, a backslash or a control character; octal
 * escapes stand for single bytes of a UTF-8 name. Returns null for a quoting
 * this does not understand, so a misread path is never passed on.
 */
export function unquoteGitPath(value: string): string | null {
  if (!value.startsWith('"')) return value
  const bytes: number[] = []
  for (let i = 1; i < value.length; i++) {
    const ch = value.charCodeAt(i)
    if (ch === 34) return i === value.length - 1 ? Buffer.from(bytes).toString('utf8') : null
    if (ch === 92) {
      const esc = value[i + 1]
      if (esc === undefined) return null
      const simple = SIMPLE_ESCAPES[esc]
      if (simple !== undefined) { bytes.push(simple); i++; continue }
      if (esc >= '0' && esc <= '7') {
        // One to three octal digits name a single byte.
        i++
        let octal = esc
        for (let digits = 1; digits < 3 && value[i + 1] >= '0' && value[i + 1] <= '7'; digits++) octal += value[++i]
        bytes.push(Number.parseInt(octal, 8))
        continue
      }
      return null
    }
    if (ch < 0x80) { bytes.push(ch); continue }
    // A character printed as is (`core.quotePath=false` leaves non-ASCII names
    // unescaped). It is appended in UTF-8, the encoding of the bytes the octal
    // escapes above stand for.
    const width = ch >= 0xd800 && ch <= 0xdbff && i + 1 < value.length ? 2 : 1
    bytes.push(...Buffer.from(value.slice(i, i + width), 'utf8'))
    i += width - 1
  }
  return null
}

/**
 * The browser's lines of a displayed text: split on LF, with one trailing
 * newline not starting a line. A CR before the LF is dropped because Git
 * compares the file after its line-ending conversion, which removes it.
 */
export function blameTextLines(content: string): string[] {
  const all = content.split('\n')
  if (all[all.length - 1] === '') all.pop()
  for (let i = 0; i < all.length; i++) if (all[i].endsWith('\r')) all[i] = all[i].slice(0, -1)
  return all
}

/** Whether Git's lines are the file's lines, in order and one for one. */
function describesLines(blamed: readonly string[], text: readonly string[]): boolean {
  if (blamed.length !== text.length) return false
  for (let i = 0; i < text.length; i++) {
    const line = blamed[i]
    if ((line.endsWith('\r') ? line.slice(0, -1) : line) !== text[i]) return false
  }
  return true
}

/**
 * Blame one working-tree file for the browser. `root` and `real` are the
 * already-authorized checkout and the file's path inside it (see
 * `resolveInsideRoot`); `path` is the same file relative to the root, the
 * spelling Git is given.
 */
export async function readFileBlame(
  deps: SnapshotDeps,
  config: GitPanelConfig,
  root: string,
  path: string,
  real: string,
  expectedSha256: string,
): Promise<GitQueryResponse> {
  const fail = (code: GitErrorCode, message?: string): GitQueryResponse => ({ ok: false, error: { code, ...(message === undefined ? {} : { message }) } })
  if (!config.filesBlame) return fail('blame-disabled')
  if (typeof expectedSha256 !== 'string' || !SHA256.test(expectedSha256)) return fail('invalid-name', 'blame needs the sha256 of the displayed text')
  // The same envelope as the preview's read: whatever the browser can show,
  // this can blame.
  const cap = Math.max(config.maxBytes, FILE_COPY_MAX_BYTES)
  // `stat` is not a regular file only when the path names a directory (or a
  // link to one); `gone` covers a file deleted since it was resolved.
  const read = async (): Promise<{ ok: true; bytes: Buffer } | { ok: false; why: 'gone' | 'not-file' | 'too-large' }> => {
    try {
      const info = await deps.fs.stat(real)
      if (!info.isFile()) return { ok: false, why: 'not-file' }
      if (info.size > cap) return { ok: false, why: 'too-large' }
      const bytes = await deps.fs.readFile(real)
      return bytes.length > cap ? { ok: false, why: 'too-large' } : { ok: true, bytes }
    } catch {
      return { ok: false, why: 'gone' }
    }
  }
  const refused = (why: 'gone' | 'not-file' | 'too-large'): GitQueryResponse =>
    fail(why === 'gone' ? 'file-not-found' : why === 'not-file' ? 'invalid-path' : 'blame-too-large')
  const first = await read()
  if (!first.ok) return refused(first.why)
  const bytes = first.bytes
  if (bytes.subarray(0, 8192).includes(0)) return fail('blame-unavailable')
  const content = bytes.toString('utf8')
  const hash = blameContentHash(content)
  if (hash !== expectedSha256) return fail('blame-stale')
  const text = blameTextLines(content)
  if (text.length > BLAME_MAX_LINES) return fail('blame-too-large')

  // No revision is passed, so there is nothing for `--end-of-options` to guard:
  // the validated path follows `--` and is the only argument Git receives.
  const result = await runCommand(deps.run, ['git', '-c', 'core.quotePath=false', 'blame', '--porcelain', '--no-textconv', '--', path], root, 'blame', deps.signal, { env: BLAME_ENV })
  if ('failure' in result) return fail('git-unavailable')
  const run = result.run
  if (run.cancelled) return fail('cancelled')
  if (run.timedOut) return fail('timeout')
  if (run.stdoutLossy) return fail('blame-too-large')
  if (run.exitCode !== 0) return NO_HISTORY.test(run.stderr) ? fail('not-tracked') : fail('git-error', run.stderr.trim() || undefined)

  const parsed = parseBlamePorcelain(run.stdout)
  if (parsed !== null && describesLines(parsed.lines, text)) {
    return { ok: true, value: { kind: 'blame', path, contentSha256: hash, lines: parsed.lines.length, ranges: parsed.ranges, commits: parsed.commits } }
  }
  // Git's lines are not the file as read. Either the file changed while Git
  // was running, or Git compared a transformed copy of it (a clean filter, a
  // working-tree encoding): only a second read tells the two apart.
  const again = await read()
  if (!again.ok || !again.bytes.equals(bytes)) return fail('blame-stale')
  return fail('blame-unavailable')
}
