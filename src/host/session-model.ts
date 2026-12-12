/**
 * The model the next prompt of a session would use, read off the
 * `modelSelection` session projection (`next` = pending ?? lastUsed).
 *
 * Both services are looked up on every call: `sessionProjections` is not in
 * the plugin's `static inject`, so it may come up after activation or be
 * restarted while the plugin keeps running, and a reference taken once would
 * stay undefined (or point at the released instance) for good.
 */
import type { SessionModelSelection } from './llm-face.js'

/** Structural slice of the Cordis sessions store (live session objects). */
interface SessionsLookup {
  get(id: string): unknown
}

interface ModelProjectionRead {
  readonly meta?: { readonly modelSelection?: { readonly error?: boolean } }
  readonly values?: {
    readonly modelSelection?: {
      readonly next?: {
        readonly provider?: unknown
        readonly model?: unknown
        readonly reasoningEffort?: unknown
      } | null
    } | null
  }
}

type ReadProjection = (session: unknown, keys: readonly string[]) => ModelProjectionRead

/** Structural slice of sessionProjections, including the pre-0.3 read face. */
interface SessionProjectionsLike {
  readonly getProjections?: ReadProjection
  readonly snapshot?: ReadProjection
}

/**
 * @param get - the context's service lookup, called per request.
 * @returns a reader of a session's next model route; undefined when either
 *   service is missing, the session is unknown, the read throws, the model
 *   projection is stopped, or it names no complete provider/model pair.
 */
export function sessionModelReader(get: (key: string) => unknown): (sessionId: string) => SessionModelSelection | undefined {
  return (sessionId) => {
    const sessions = get('sessions') as SessionsLookup | undefined
    const projections = get('sessionProjections') as SessionProjectionsLike | undefined
    const session = sessions?.get(sessionId)
    if (session === undefined || projections === undefined) return undefined
    try {
      // Older hosts only expose snapshot. Never consult it after a new-API read.
      const read = projections.getProjections ?? projections.snapshot
      const view = read?.call(projections, session, ['modelSelection'])
      if (view?.meta?.modelSelection?.error === true) return undefined
      const next = view?.values?.modelSelection?.next
      if (next == null || typeof next.provider !== 'string' || typeof next.model !== 'string') return undefined
      if (next.provider === '' || next.model === '') return undefined
      return {
        provider: next.provider,
        model: next.model,
        ...(typeof next.reasoningEffort === 'string' && next.reasoningEffort !== ''
          ? { reasoningEffort: next.reasoningEffort }
          : {}),
      }
    } catch {
      return undefined
    }
  }
}
