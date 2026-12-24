/**
 * DSH workspace environments as a repository source (ADR-0049).
 *
 * A dsh >= 0.4 Workspace owns one saved environment: an ordered list of local
 * directories. A Session follows the environment recorded in its
 * `environment/change` event; only a Session that has not recorded one yet
 * falls back to its Workspace's default or its live creator's record. The
 * other directories are the Session's extra writable roots, not additional
 * working directories. This module only reads that list for the repository
 * switcher. It never moves a Session and never makes a repository the current
 * selection — the panel still follows the platform's `workingDirectory`
 * projection (ADR-0041).
 *
 * The list is read on the host from `ctx.workspaceRegistry`. A client can
 * subscribe to the Workspace stores to know when to ask for the repository
 * list again, but it cannot submit a directory to be admitted: the host's
 * environment door certifies every candidate against the registry itself.
 */

/** One resource of an environment record, structurally. */
interface EnvironmentResourceLike {
  readonly kind?: unknown
  readonly path?: unknown
}

/** One environment record, structurally. */
export interface EnvironmentRecordLike {
  readonly id?: unknown
  readonly updatedAt?: unknown
  readonly resources?: unknown
}

/** The slice of `ctx.workspaceRegistry` this source reads. */
export interface WorkspaceEnvironmentRegistryLike {
  resolveBySession(sessionId: string): { readonly defaultEnvironmentId?: unknown } | undefined
  readonly environments: {
    get(id: string): EnvironmentRecordLike | undefined
  }
}

/** The slice of a Session header needed to inherit a creator's environment. */
export interface SessionOriginLike {
  readonly origin?: unknown
  readonly parentSession?: unknown
}

/** One registered Session state entry, structurally. */
interface RecordedStateEntry {
  readonly value?: unknown
  readonly meta?: { readonly error?: unknown }
}

/** The slice of a live Session needed to read its recorded environment. */
export interface SessionEnvironmentLike {
  readonly header?: SessionOriginLike
  readonly readonlyView?: () => {
    readonly getState?: (key: string) => RecordedStateEntry | undefined
  }
}

/** The slice of `ctx.sessions` needed to read the live Session record. */
export interface SessionLookupLike {
  get(id: string): SessionEnvironmentLike | undefined
}

/** The slice of `ctx.agents` needed to verify a live subagent creator. */
interface AgentLookupLike {
  get(id: string): { readonly session?: SessionEnvironmentLike } | undefined
}

/**
 * The environment a Session's repository list may draw directories from.
 * `directories` are the environment's `{ kind: 'dir' }` resources in their
 * stored order, deduplicated; whether each is a usable Git work-tree top is
 * decided by the caller with the filesystem and git.
 */
export interface WorkspaceEnvironmentInfo {
  readonly environmentId: string
  readonly updatedAt: string
  readonly directories: readonly string[]
}

/**
 * Build the per-request reader for a Session's workspace environment.
 *
 * The registry and the live Session are looked up through `get` on every call:
 * a host may mount either service after this plugin, or replace it when its
 * own fiber restarts. The rule follows the platform's `session-environment`
 * plugin:
 *
 *   - a Session whose `environment/change` record names an environment follows
 *     that record, including forks that inherited the copied event;
 *   - a Session that has not recorded one yet falls back to its Workspace's
 *     default environment, or to the recorded environment of its live creator
 *     when it is a subagent;
 *   - an unknown, deleted, malformed, or errored record yields no source rather
 *     than guessing another environment.
 *
 * Reading the record instead of re-deriving the Workspace's current default
 * keeps the repository list aligned with the directories the platform actually
 * grants to the Session.
 *
 * @param get - the host context's service lookup.
 * @param sessions - the live session store, for the subagent fallback.
 * @returns a reader that is undefined when the host has no environment for the
 *   Session (no registry, no Workspace, an unknown environment, or a malformed
 *   record) and otherwise carries the environment's directory spellings.
 */
export function workspaceEnvironmentReader(
  get: (key: string) => unknown,
  sessions: SessionLookupLike | undefined,
): (sessionId: string) => WorkspaceEnvironmentInfo | undefined {
  const recorded = (session: SessionEnvironmentLike | undefined): {
    readonly known: boolean
    readonly id?: string
    readonly error?: boolean
  } => {
    if (session === undefined || typeof session.readonlyView !== 'function') return { known: false }
    try {
      const view = session.readonlyView()
      if (view === undefined || view === null || typeof view.getState !== 'function') return { known: false }
      const entry = view.getState('environment')
      if (entry === undefined) return { known: false }
      if (entry.meta?.error === true) return { known: true, error: true }
      const value = entry.value
      if (value === null) return { known: true }
      if (typeof value === 'object' && value !== null) {
        const id = (value as { readonly id?: unknown }).id
        if (typeof id === 'string' && id !== '') return { known: true, id }
      }
      // The platform schema rejects anything except `{ id }` or `null`.
      // A structural caller or a future field change must not turn a malformed
      // non-null value into "not recorded yet" and silently guess a default.
      return { known: true, error: true }
    } catch {
      return { known: true, error: true }
    }
  }
  const read = (sessionId: string, seen: Set<string>): WorkspaceEnvironmentInfo | undefined => {
    if (seen.has(sessionId)) return undefined
    seen.add(sessionId)
    let registry: WorkspaceEnvironmentRegistryLike | undefined
    try {
      registry = get('workspaceRegistry') as WorkspaceEnvironmentRegistryLike | undefined
    } catch {
      return undefined
    }
    if (registry === undefined || registry === null) return undefined
    try {
      const session = sessions?.get(sessionId)
      if (session === undefined) return undefined
      const state = recorded(session)
      if (state.error === true) return undefined
      let environmentId: string | undefined
      if (state.known) {
        if (state.id !== undefined) {
          environmentId = state.id
        } else {
          // The Session has the projection but has not recorded an
          // `environment/change` event yet. This is the platform's turn-start
          // fallback: the accounting Workspace's default, or the environment
          // already recorded by the live creator of a subagent.
          const workspace = registry.resolveBySession(sessionId)
          const fallback = typeof workspace?.defaultEnvironmentId === 'string' && workspace.defaultEnvironmentId !== ''
            ? workspace.defaultEnvironmentId
            : undefined
          environmentId = fallback
          if (environmentId === undefined) {
            const header = session?.header
            if (header?.origin === 'subagent' && typeof header.parentSession === 'string' && header.parentSession !== '') {
              const agents = get('agents') as AgentLookupLike | undefined
              if (agents !== undefined && agents !== null) {
                const creator = agents.get(header.parentSession)
                if (creator === undefined) return undefined
                const creatorState = recorded(creator.session ?? sessions?.get(header.parentSession))
                if (creatorState.known && creatorState.error !== true && creatorState.id !== undefined) environmentId = creatorState.id
              } else {
                return read(header.parentSession, seen)
              }
            }
          }
        }
      } else {
        // A Session without the host-only projection (an older host or a
        // structural test store) keeps the pre-projection fallback. A real
        // dsh 0.4 Session always exposes the projection above.
        const workspace = registry.resolveBySession(sessionId)
        const fallback = typeof workspace?.defaultEnvironmentId === 'string' && workspace.defaultEnvironmentId !== ''
          ? workspace.defaultEnvironmentId
          : undefined
        environmentId = fallback
        if (environmentId === undefined) {
          const header = session?.header
          if (header?.origin === 'subagent' && typeof header.parentSession === 'string' && header.parentSession !== '') {
            return read(header.parentSession, seen)
          }
        }
      }
      if (environmentId === undefined) return undefined
      const environment = registry.environments.get(environmentId)
      if (environment === undefined) return undefined
      const resources = Array.isArray(environment.resources) ? environment.resources as readonly EnvironmentResourceLike[] : []
      const directories: string[] = []
      const seenDirectories = new Set<string>()
      for (const resource of resources) {
        if (resource === null || typeof resource !== 'object') continue
        if (resource.kind !== 'dir' || typeof resource.path !== 'string' || resource.path === '') continue
        if (seenDirectories.has(resource.path)) continue
        seenDirectories.add(resource.path)
        directories.push(resource.path)
      }
      return {
        environmentId,
        updatedAt: typeof environment.updatedAt === 'string' ? environment.updatedAt : '',
        directories,
      }
    } catch {
      // A registry whose shape this host does not know is no environment
      // source, not a failed repository list.
      return undefined
    }
  }
  return sessionId => read(sessionId, new Set())
}
