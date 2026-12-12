import type { FileLineChange, GitQueryResult, GitSnapshot } from './types.js'

export interface FileLineChanges {
  readonly root: string
  readonly head: string | null
  readonly changes: readonly FileLineChange[]
}

export type FileLineComparison =
  | ({ readonly kind: 'available' } & FileLineChanges)
  | { readonly kind: 'unavailable'; readonly root: string; readonly attemptedHead: GitSnapshot['head'] | undefined }
  | { readonly kind: 'saved'; readonly root: string }

export type FileHead = { readonly root: string; readonly head: GitSnapshot['head'] }

/** Keep the last sample when the controller samples another checkout or the
 * browser rehydrates before its root resolves; never transfer it across roots. */
export function rememberFileHead(previous: FileHead | undefined, root: string | null, head: GitSnapshot['head'] | undefined): FileHead | undefined {
  if (root === null) return previous
  if (head !== undefined) return { root, head }
  return previous?.root === root ? previous : undefined
}

/** Coordinates are meaningful only for the exact content and root in this reply. */
export function fileLineChanges(path: string, reply: Extract<GitQueryResult, { kind: 'file-content' }>): FileLineChanges | undefined {
  if (reply.path !== path || reply.root === undefined || reply.content === undefined
    || reply.lineChangesHead === undefined || reply.lineChanges === undefined) return undefined
  return { root: reply.root, head: reply.lineChangesHead, changes: reply.lineChanges }
}

/** Snapshot heads are abbreviated; a change in abbreviation alone isn't a new base. */
export function matchesLineChangesHead(responseHead: FileLineChanges['head'], sampledHead: GitSnapshot['head']): boolean {
  return responseHead === null || sampledHead === null ? responseHead === sampledHead : sampledHead !== '' && responseHead.startsWith(sampledHead)
}

export function indexLineChanges(changes: readonly FileLineChange[], lines: number): {
  readonly rows: ReadonlyMap<number, 'added' | 'modified'>
  readonly gaps: ReadonlyMap<number, number>
} {
  const rows = new Map<number, 'added' | 'modified'>()
  const gaps = new Map<number, number>()
  for (const change of changes) {
    if (!Number.isSafeInteger(change.count) || change.count <= 0) continue
    if (change.kind === 'deleted') {
      if (Number.isSafeInteger(change.after) && change.after >= 0 && change.after <= lines) gaps.set(change.after, change.count)
    } else {
      const end = change.start + change.count - 1
      if (!Number.isSafeInteger(change.start) || change.start < 1 || end > lines) continue
      for (let line = change.start; line <= end; line++) rows.set(line, change.kind)
    }
  }
  return { rows, gaps }
}
