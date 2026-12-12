import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import { delimiter, dirname } from 'node:path'
import { runCommand, type SnapshotDeps } from './core.js'
import { FILE_LINE_CHANGES_MAX_BYTES, FILE_LINE_CHANGES_MAX_LINES, type FileLineChange } from './types.js'
import { isWorktreePathAlias } from './worktree-path-aliases.js'

const MAX_DIFF_CELLS = 1_000_000
// One deadline for the whole optional read, including process startup and
// cancellation under contention, rather than a full timeout per Git command.
const TIME_BUDGET_MS = 1500
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const ORDINARY_FILE = /^100(?:644|755)$/
const INCOMPARABLE_ATTRIBUTES = new Set(['diff', 'filter', 'working-tree-encoding', 'ident'])
const UNKNOWN_ATTR_SOURCE = /^error: unknown option [`'"]source(?:=[0-9a-f]{40,64})?['"`]/
const LOCAL_GIT_ENV = {
  // The authorized checkout determines the index/HEAD/object store. Never
  // inherit a different checkout, repository, or custom attribute source.
  GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_COMMON_DIR: undefined, GIT_INDEX_FILE: undefined,
  GIT_OBJECT_DIRECTORY: undefined, GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined, GIT_NAMESPACE: undefined,
  GIT_CONFIG: undefined, GIT_CONFIG_PARAMETERS: undefined, GIT_CONFIG_COUNT: undefined,
  GIT_IMPLICIT_WORK_TREE: undefined, GIT_GRAFT_FILE: undefined, GIT_REPLACE_REF_BASE: undefined,
  GIT_PREFIX: undefined, GIT_SHALLOW_FILE: undefined, GIT_ATTR_SOURCE: undefined,
  // Do not let Git discover an ancestor repository if this checkout is gone.
  GIT_DISCOVERY_ACROSS_FILESYSTEM: '0',
} as const

type LineChangesFields = { readonly lineChanges?: readonly FileLineChange[]; readonly lineChangesHead?: string | null }

/** `root` and `path` are the already-authorized checkout and canonical file
 * path. Compare with the exact bytes that the caller is sending to the preview,
 * not a second read (which could see a different working copy). */
export async function readFileLineChanges(
  deps: SnapshotDeps, root: string, path: string, buf: Buffer, content: string,
): Promise<LineChangesFields> {
  const parent = dirname(root)
  if (parent.includes(delimiter) || buf.length > FILE_LINE_CHANGES_MAX_BYTES || buf.includes(0) || !isUtf8(buf)) return {}
  const working = sourceLines(content)
  if (working === undefined) return {}

  const budget = AbortSignal.timeout(TIME_BUDGET_MS)
  const signal = deps.signal ? AbortSignal.any([deps.signal, budget]) : budget
  const run = async (args: readonly string[], collectMaxBytes = 8192) => {
    if (signal.aborted) return undefined
    const result = await runCommand(deps.run, ['git', '-c', 'core.fsmonitor=false', ...args], root, 'file-line-changes', signal, { env: {
      ...LOCAL_GIT_ENV, GIT_CEILING_DIRECTORIES: parent,
      // The pinned OID must identify immutable raw bytes. A missing object in a
      // partial clone is unavailable; do not contact a remote for a decoration.
      GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
      GIT_LITERAL_PATHSPECS: args[0] === 'check-ignore' ? '0' : '1',
      GIT_GLOB_PATHSPECS: '0', GIT_NOGLOB_PATHSPECS: '0', GIT_ICASE_PATHSPECS: '0',
      // Pin the older Git --source diagnostic; don't infer support from any
      // unrelated usage failure.
      LC_ALL: 'C',
    } }, { collectMaxBytes, spill: false })
    if (signal.aborted || !('run' in result) || result.run.timedOut || result.run.cancelled || result.run.stdoutLossy) return undefined
    return result.run
  }

  const [headResult, index, attr] = await Promise.all([
    run(['rev-parse', '--verify', '--quiet', '--end-of-options', 'HEAD^{commit}']),
    run(['ls-files', '--stage', '-z', '--', path]),
    run(['check-attr', '-z', '-a', '--', path]),
  ])
  if (!headResult || index?.exitCode !== 0 || attr?.exitCode !== 0) return {}

  // No index row is allowed when a tracked file was staged for removal and
  // then recreated on disk. Multiple stages, a symlink or a gitlink aren't
  // ordinary text, even if the path resolves to readable text in the checkout.
  const indexed = singleEntry(index.stdout)
  if (index.stdout !== '') {
    const row = indexed?.meta.split(' ')
    if (!row || row.length !== 3 || !ORDINARY_FILE.test(row[0]) || !OBJECT_ID.test(row[1]) || row[2] !== '0') return {}
  }

  let head: string | null = null
  let treeEntry = ''
  if (headResult.exitCode === 0) {
    head = headResult.stdout.trim()
    if (!OBJECT_ID.test(head)) return {}
    const tree = await run(['ls-tree', '--full-tree', '--long', '-z', head, '--', path])
    if (tree?.exitCode !== 0) return {}
    treeEntry = tree.stdout
  } else {
    if (headResult.exitCode !== 1 || index.stdout === '') return {}
    const symbolic = await run(['symbolic-ref', '--quiet', 'HEAD'])
    const ref = symbolic?.stdout.trim()
    if (symbolic?.exitCode !== 0 || !ref?.startsWith('refs/heads/')) return {}
    // Verify the ref is absent, not a detached/bad HEAD or a ref to a missing
    // object. Only the former is a valid empty baseline for a staged addition.
    const refResult = await run(['show-ref', '--verify', '--quiet', '--', ref])
    if (refResult?.exitCode !== 1 || refResult.stderr !== '') return {}
  }

  const committed = singleEntry(treeEntry)
  if (treeEntry !== '' && committed === undefined) return {}
  if (indexed !== undefined && committed !== undefined && indexed.path !== committed.path) return {}
  const gitPath = indexed?.path ?? committed?.path ?? path
  if (gitPath !== path && !await verifyAliasBeforeDeadline(deps.fs, signal, root, gitPath, path)) return {}
  if (!comparableAttributes(attr.stdout, path, gitPath)) return {}
  if (gitPath !== path) {
    const canonicalAttr = await run(['check-attr', '-z', '-a', '--', gitPath])
    if (canonicalAttr?.exitCode !== 0 || !comparableAttributes(canonicalAttr.stdout, gitPath)) return {}
  }

  let baseline: string[] | undefined
  if (treeEntry === '') {
    if (index.stdout === '') return {} // genuinely untracked: tree badge only
    // A stage-zero entry alone includes `git add -N`. Only an actual staged
    // addition is compared with empty; Git only returns path metadata here.
    const staged = await run(['diff', '--cached', '--ita-invisible-in-index', '--name-only', '-z', '--diff-filter=A',
      '--no-renames', '--no-ext-diff', '--no-textconv', ...(head === null ? [] : [head]), '--', gitPath])
    if (staged?.exitCode !== 0 || staged.stdout !== `${gitPath}\0`) return {}
    baseline = []
  } else {
    const row = committed?.meta.match(/^(100(?:644|755)) blob ([0-9a-f]+) +([0-9]+)$/)
    if (!row || !OBJECT_ID.test(row[2])) return {}
    const oid = row[2]
    const size = Number(row[3])
    if (size > FILE_LINE_CHANGES_MAX_BYTES) return {}
    if (index.stdout === '') {
      // Unlike still-indexed files, a staged removal can now match an ignore
      // rule. Do not decorate it unless Git confirms it is not ignored.
      for (const spelling of gitPath === path ? [path] : [path, gitPath]) {
        const ignored = await run(['check-ignore', '--quiet', '--', `./${spelling}`])
        if (ignored?.exitCode !== 1) return {}
      }
    }
    // A staged .gitattributes edit can hide the transform of the older blob.
    // Only older Git's explicit lack of --source permits current-attrs-only.
    const [blob, headAttr] = await Promise.all([
      run(['cat-file', 'blob', '--end-of-options', oid], size + 1),
      run(['check-attr', `--source=${head}`, '-z', '-a', '--', gitPath]),
    ])
    if (!headAttr || !(headAttr.exitCode === 0 ? comparableAttributes(headAttr.stdout, gitPath)
      : headAttr.exitCode === 129 && UNKNOWN_ATTR_SOURCE.test(headAttr.stderr))) return {}
    if (blob?.exitCode !== 0 || blob.stdout.includes('\0') || Buffer.byteLength(blob.stdout) !== size) return {}
    // The subprocess delivers decoded text. A hash check proves it came through
    // losslessly (even invalid byte sequences that decode to the same length).
    const digest = createHash(oid.length === 64 ? 'sha256' : 'sha1').update(`blob ${size}\0`).update(blob.stdout).digest('hex')
    if (digest !== oid) return {}
    baseline = sourceLines(blob.stdout)
  }
  if (baseline === undefined || signal.aborted) return {}
  const lineChanges = diffSourceLines(baseline, working)
  return lineChanges === undefined ? {} : { lineChanges, lineChangesHead: head }
}

/** A filesystem probe cannot be cancelled mid-operation. Stop waiting for it
 * at the optional deadline; the proof itself won't schedule another probe. */
async function verifyAliasBeforeDeadline(fs: SnapshotDeps['fs'], signal: AbortSignal, root: string, gitPath: string, path: string): Promise<boolean> {
  if (signal.aborted) return false
  let stop: () => void = () => {}
  const aborted = new Promise<false>((resolve) => {
    stop = () => resolve(false)
    signal.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([aborted, isWorktreePathAlias({ fs, signal }, root, gitPath, path)])
  } finally { signal.removeEventListener('abort', stop) }
}

/** Do not resolve custom drivers or apply transformations on either side. */
function comparableAttributes(output: string, path: string, alternate = path): boolean {
  const fields = output.split('\0')
  if (fields.pop() !== '' || fields.length % 3 !== 0) return false
  for (let i = 0; i < fields.length; i += 3) {
    const [attrPath, name, value] = fields.slice(i, i + 3)
    // --all omits truly unspecified attributes but keeps any configured
    // string value, including a custom driver literally named "unspecified".
    if ((attrPath !== path && attrPath !== alternate) || INCOMPARABLE_ATTRIBUTES.has(name) || (name === 'text' && value === 'unset')) return false
  }
  return true
}

/** Accept one full NUL-terminated row; callers prove its pathname identity. */
function singleEntry(output: string): { meta: string; path: string } | undefined {
  const split = output.indexOf('\t')
  return split > 0 && output.length > split + 2 && output.indexOf('\0') === output.length - 1
    ? { meta: output.slice(0, split), path: output.slice(split + 1, -1) } : undefined
}

/** Match the preview's LF line coordinates. Ignore CRLF conversion, but keep
 * the presence of a final newline as part of the final line's contents. */
export function sourceLines(text: string): string[] | undefined {
  const lines = text.split('\n', FILE_LINE_CHANGES_MAX_LINES + 2)
  const last = lines.pop()!
  if (lines.length > FILE_LINE_CHANGES_MAX_LINES) return undefined
  for (let i = 0; i < lines.length; i++) lines[i] = `${lines[i].replace(/\r$/, '')}\n`
  if (last !== '') lines.push(last)
  return lines.length <= FILE_LINE_CHANGES_MAX_LINES ? lines : undefined
}

/** LCS over the changed middle, with a strict work/allocation budget. Strip
 * common ends first so the usual small edit in a long file stays cheap. */
export function diffSourceLines(before: readonly string[], after: readonly string[]): FileLineChange[] | undefined {
  if (Math.max(before.length, after.length) > FILE_LINE_CHANGES_MAX_LINES) return undefined
  let start = 0
  let oldEnd = before.length
  let newEnd = after.length
  while (start < oldEnd && start < newEnd && before[start] === after[start]) start++
  while (start < oldEnd && start < newEnd && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd-- }
  const oldCount = oldEnd - start
  const newCount = newEnd - start
  if (oldCount === 0) return newCount === 0 ? [] : [{ kind: 'added', start: start + 1, count: newCount }]
  if (newCount === 0) return [{ kind: 'deleted', after: start, count: oldCount }]

  const stride = newCount + 1
  const cells = (oldCount + 1) * stride
  if (cells > MAX_DIFF_CELLS) return undefined
  // Compare integer IDs rather than repeatedly comparing long source lines in
  // the nested scan. The maximum LCS length fits in a Uint16Array.
  const ids = new Map<string, number>()
  const intern = (line: string): number => {
    const existing = ids.get(line)
    if (existing !== undefined) return existing
    const id = ids.size
    ids.set(line, id)
    return id
  }
  const oldIds = before.slice(start, oldEnd).map(intern)
  const newIds = after.slice(start, newEnd).map(intern)
  const best = new Uint16Array(cells)
  for (let i = oldCount - 1; i >= 0; i--) {
    for (let j = newCount - 1; j >= 0; j--) {
      const k = i * stride + j
      best[k] = oldIds[i] === newIds[j] ? best[k + stride + 1] + 1 : Math.max(best[k + stride], best[k + 1])
    }
  }

  const changes: FileLineChange[] = []
  let i = 0
  let j = 0
  const matches = () => i < oldCount && j < newCount && oldIds[i] === newIds[j]
  while (i < oldCount || j < newCount) {
    if (matches()) { i++; j++; continue }
    const oldStart = i
    const newStart = j
    // Walk until the next shared line; all edits in between are one block.
    while ((i < oldCount || j < newCount) && !matches()) {
      const k = i * stride + j
      if (j === newCount || (i < oldCount && best[k + stride] >= best[k + 1])) i++
      else j++
    }
    const anchor = start + newStart
    if (j === newStart) changes.push({ kind: 'deleted', after: anchor, count: i - oldStart })
    else changes.push({ kind: i === oldStart ? 'added' : 'modified', start: anchor + 1, count: j - newStart })
  }
  return changes
}
