/**
 * Blame of the text the file browser is showing.
 *
 * An answer belongs to one text of one path in one checkout state. The request
 * carries the hash of the displayed text (`file-content.contentSha256`), and
 * the answer is keyed by that hash, the path and the checkout's root and HEAD:
 * the same text blames differently once its uncommitted lines are committed.
 * So nothing is carried from one key to the next — a previous file's blame
 * beside another file's lines would name the wrong commits.
 *
 * Nothing is fetched until the view wants it (`wanted`: the pointer resting on
 * a line, or the standing column on). A ready answer is kept for the last few
 * texts, so moving between files does not run git again; refusals are not kept,
 * because the next attempt may succeed.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GitPanelRemote } from './rpc.js'
import { blameStateOf, type BlameIndex, type BlameState } from './blame-model.js'
import { pageVisibility } from './visibility.js'

const IDLE: BlameState = { kind: 'idle' }
const LOADING: BlameState = { kind: 'loading' }
/** Answers kept across files and mounts; the least recently used leave first. */
const CACHE_LIMIT = 8
const cache = new Map<string, BlameIndex>()

/** Forget every kept answer (the feature was switched off, or a test starts). */
export function clearFileBlameCache(): void {
  cache.clear()
}

/** One text that can be blamed: its path, its hash, and the key both are filed under. */
interface Target {
  readonly path: string
  readonly sha256: string
  readonly key: string
}

export interface FileBlameArgs {
  readonly remote: GitPanelRemote | undefined
  readonly sessionId: string
  /** Repository-relative path of the file on screen. */
  readonly path: string | undefined
  /** `file-content.contentSha256` of the text on screen. */
  readonly contentSha256: string | undefined
  /** The browse root the browser resolved, sent back as `expectedRoot` so the
   * host refuses when the selector now names another checkout. */
  readonly root: string | null
  /** The checkout state an answer holds for: its root and HEAD. Undefined when
   * the browser cannot tell (another root than the panel follows) — answers
   * are then kept for the mounted view only, never across files. */
  readonly scope: string | undefined
  /** Whether a request may start and its answer may be shown. */
  readonly enabled: boolean
  /** The view has a use for the blame right now. */
  readonly wanted: boolean
  /** The host found the file changed since it was read: read it again. */
  readonly onStale?: () => void
}

export interface FileBlame {
  /** Identity of the text the state describes; null when there is none. */
  readonly key: string | null
  readonly state: BlameState
  /** Ask again after the file kept changing, or after a failed attempt. */
  readonly retry: () => void
}

export function useFileBlame(args: FileBlameArgs): FileBlame {
  const { remote, sessionId, path, contentSha256, root, scope, enabled, wanted, onStale } = args
  const target: Target | null = path !== undefined && contentSha256 !== undefined
    ? { path, sha256: contentSha256, key: JSON.stringify([scope ?? null, path, contentSha256]) }
    : null
  const key = target?.key ?? null
  const [answer, setAnswer] = useState<{ readonly key: string | null; readonly state: BlameState }>({ key: null, state: IDLE })
  const alive = useRef(true)
  const sequence = useRef(0)
  /** The attempt in flight, if any: leaving it behind would block the text
   * until the next mount. */
  const inflight = useRef<{ readonly key: string; readonly seq: number } | null>(null)
  /** Whether a stale answer of this text already asked for the file to be read again. */
  const reloaded = useRef(false)
  const live = useRef({ remote, sessionId, target, enabled, root, scope, onStale })
  live.current = { remote, sessionId, target, enabled, root, scope, onStale }
  const shown = useRef(answer)
  shown.current = answer
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; sequence.current += 1; inflight.current = null }
  }, [])
  // Each time the view comes to want the blame of a text, that text gets its
  // silent second chance back.
  useEffect(() => { if (!wanted) reloaded.current = false }, [wanted])

  const fetch = useCallback((force: boolean): void => {
    const { remote, sessionId, target, enabled, root, onStale } = live.current
    if (!enabled || target === null || remote === undefined || !pageVisibility.isVisible()) return
    const { key, path, sha256 } = target
    if (cache.has(key) || inflight.current?.key === key) return
    const held = shown.current
    // An answer or a refusal that describes the file is final for this text;
    // only an explicit retry asks again. A "loading" left by an attempt that
    // was dropped (the feature went off) is not: nothing is on its way.
    if (!force && held.key === key && held.state.kind !== 'idle' && held.state.kind !== 'loading') return
    const seq = ++sequence.current
    // Only this attempt, for this text, while the feature is still on, may publish.
    const isCurrent = (): boolean => alive.current && seq === sequence.current && live.current.target?.key === key && live.current.enabled
    inflight.current = { key, seq }
    setAnswer({ key, state: LOADING })
    void remote.query({
      sessionId,
      query: { kind: 'blame', path, expectedSha256: sha256, ...(root === null ? {} : { expectedRoot: root }) },
    }).then((res) => {
      // This attempt is over whichever way it went; a later one may start.
      if (inflight.current?.seq === seq) inflight.current = null
      if (!isCurrent()) return
      const state = blameStateOf(res)
      if (state.kind === 'ready' && live.current.scope !== undefined) {
        cache.delete(key)
        cache.set(key, state.index)
        if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string)
      }
      if (state.kind === 'stale' && !reloaded.current) {
        // One silent second chance: the file is read again, and the new text
        // asks for its own blame. If that is stale too, the view says so.
        reloaded.current = true
        onStale?.()
      }
      setAnswer({ key, state })
    }).catch(() => {
      if (inflight.current?.seq === seq) inflight.current = null
      if (!isCurrent()) return
      setAnswer({ key, state: { kind: 'failed' } })
    })
  }, [])

  // The view came to need the blame of this text: it started wanting it, the
  // feature was switched back on, or the text changed (or was read again)
  // while it still does.
  useEffect(() => { if (wanted) fetch(false) }, [wanted, enabled, key, fetch])

  const cached = key !== null ? cache.get(key) : undefined
  const fromCache = useMemo<BlameState>(() => cached === undefined ? IDLE : { kind: 'ready', index: cached }, [cached])
  const state: BlameState = !enabled || key === null ? IDLE
    : answer.key === key ? answer.state
      : fromCache
  const retry = useCallback((): void => {
    reloaded.current = false
    sequence.current += 1
    inflight.current = null
    fetch(true)
  }, [fetch])
  return { key, state, retry }
}
