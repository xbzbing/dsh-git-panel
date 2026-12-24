/**
 * Re-read repository lists when the DSH workspace environment changes
 * (ADR-0049).
 *
 * The environment directories themselves are read and certified by the host
 * from `ctx.workspaceRegistry`; the client never submits a directory to be
 * admitted. Here it only learns that a source it cannot see directly changed,
 * and asks the shared checkout lifecycle for a fresh `repo-list`.
 *
 * The `workspaces` service is optional and may arrive after this plugin (or be
 * absent on a host without a Workspace registry). A host without it keeps the
 * cwd scan and the `.code-workspace` source unchanged.
 */
import type { ClientCtx } from './rpc.js'

/** The one observable operation this watcher needs. */
interface ObservableSource {
  subscribe(listener: () => void): () => void
  getSnapshot?(): unknown
}

/** The slice of the Workspace client service that announces changes. */
interface WorkspacesFace {
  readonly list?: ObservableSource
  readonly environments?: ObservableSource
}

/**
 * The part of the Workspace snapshots that can change a repository list: which
 * environments exist and which directories they hold, and which environment a
 * Workspace owns and which Sessions belong to it. Titles, pin/archive state
 * and workspace order do not affect that answer, so a pin or reorder does not
 * cancel an in-flight repository read.
 */
function relevantWorkspaceDigest(workspaces: WorkspacesFace): string | undefined {
  const listSource = workspaces.list
  const environmentSource = workspaces.environments
  if (listSource === undefined || environmentSource === undefined) return undefined
  if (typeof listSource.getSnapshot !== 'function' || typeof environmentSource.getSnapshot !== 'function') return undefined
  let list: unknown
  let environments: unknown
  try {
    list = listSource.getSnapshot()
    environments = environmentSource.getSnapshot()
  } catch {
    return undefined
  }
  if (list === null || typeof list !== 'object' || !Array.isArray((list as { items?: unknown }).items)) return undefined
  if (!Array.isArray(environments)) return undefined
  const items = (list as { items: readonly Record<string, unknown>[] }).items
  const workspacesKey = items.map((workspace) => ({
    id: workspace.workspaceId,
    environment: workspace.defaultEnvironmentId,
    sessions: Array.isArray(workspace.sessionIds) ? [...workspace.sessionIds].sort() : [],
  })).sort((a, b) => String(a.id).localeCompare(String(b.id)))
  const environmentsKey = (environments as readonly Record<string, unknown>[]).map((environment) => ({
    id: environment.environmentId,
    resources: Array.isArray(environment.resources) ? environment.resources : [],
  })).sort((a, b) => String(a.id).localeCompare(String(b.id)))
  return JSON.stringify([workspacesKey, environmentsKey])
}

/**
 * Watch the two Workspace stores and call `onChange` when either reports a
 * change. The injected context owns the subscriptions and releases them with
 * this plugin; a missing service means no subscription, not a failure. A
 * successful bind also invalidates once: a provider can be replaced while the
 * model already holds a baseline, and the stores do not replay it on subscribe.
 *
 * @param ctx - the client plugin context.
 * @param onChange - invalidates the repository lists (the host re-reads the
 *   environment on the next request).
 */
export function watchWorkspaceEnvironment(ctx: ClientCtx, onChange: () => void): void {
  ctx.inject(['workspaces'], (ready) => {
    const workspaces = ready.get('workspaces') as WorkspacesFace | undefined
    if (workspaces === undefined || workspaces === null) return
    const sources: ObservableSource[] = []
    for (const source of [workspaces.list, workspaces.environments]) {
      if (source !== undefined && source !== null && typeof source.subscribe === 'function') sources.push(source)
    }
    if (sources.length === 0) return
    ready.effect(() => {
      const disposers: Array<() => void> = []
      let subscribed = false
      let lastDigest = relevantWorkspaceDigest(workspaces)
      const notify = (): void => {
        const digest = relevantWorkspaceDigest(workspaces)
        if (digest !== undefined) {
          if (digest === lastDigest) return
          lastDigest = digest
        }
        onChange()
      }
      for (const source of sources) {
        try {
          const dispose = source.subscribe(notify)
          subscribed = true
          if (typeof dispose === 'function') disposers.push(dispose)
        } catch {
          // A source that refuses a subscription contributes no effect to
          // release; the other source still works.
        }
      }
      if (subscribed) {
        lastDigest = relevantWorkspaceDigest(workspaces)
        onChange()
      }
      return () => {
        for (const dispose of disposers.splice(0)) {
          try {
            dispose()
          } catch {
            // The store is already gone with its host.
          }
        }
      }
    }, 'dsh-git-panel: workspace environment')
  })
}
