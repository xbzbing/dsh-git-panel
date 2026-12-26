/**
 * Thin client-side RPC wrapper over the harness generic Connection RPC.
 *
 * The host `dbGitPanel` @Remote methods are served by the typert Gateway on the
 * shared `/api` channel as `dbGitPanel/<method>`; the payload is `{ args: {
 * request } }` (args keyed by the method's parameter names). Every read is
 * guarded, so a hostile or absent connection degrades to a typed failure
 * instead of throwing.
 */
import type {
  GitActionRequest, GitActionResult, GitQueryRequest, GitQueryResponse, GitQueryResult,
  GitSnapshotRequest, GitSnapshotResult, GitSuggestRequest, GitSuggestResult,
  GitOpenFileRequest, GitOpenFileResult, GitVersionInfo, GitVersionRequest,
  GitWriteFileRequest, GitWriteFileResult, RemoteMethod,
} from './types.js'
import { NS } from './namespace.js'

const API_CHANNEL = '/api'

/**
 * Host-level queries (model catalog, prompt previews) still carry a sessionId;
 * the host answers before resolving it, so this placeholder stays empty.
 */
export const SESSION_PLACEHOLDER = ''

interface ConnectionFace {
  rpc?: {
    call?(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<unknown>
  }
}

/** Minimal Cordis context face the client half consumes. */
export interface ClientCtx {
  get(key: string): unknown
  effect(cb: () => void | (() => void), label?: string): void
  on(event: string, listener: (...args: never[]) => void): (() => void) | void
  inject(deps: readonly string[], cb: (c: ClientCtx) => void): void
  slots: {
    inject(name: string, provider: () => unknown): unknown
    register(registration: Record<string, unknown>, component: unknown): unknown
  }
  locale: {
    register(ns: string, dicts: Record<string, Record<string, string>>): (() => void) | void
    bind(ns: string): (key: string, params?: Record<string, string | number>) => string
  }
}

/** Structural faces of the settings `configForms` service (detail-page config form). */
export interface ConfigFormSnapshot {
  readonly status: string
  readonly value?: Record<string, unknown>
  readonly revision: number
  readonly writable: boolean
}

export interface ConfigFormFace {
  getSnapshot(): ConfigFormSnapshot
  subscribe(listener: () => void): () => void
  set(field: string, value: unknown): Promise<boolean>
}

export interface SettingsNamespaceView {
  readonly ns: string
  readonly schema: unknown
  /** The resolved value (schema defaults → composition base → user layer). */
  readonly value?: unknown
}

export interface ConfigDescribeFace {
  getSnapshot(): { readonly status?: string; readonly view?: { readonly namespaces: readonly SettingsNamespaceView[] } }
  subscribe(listener: () => void): () => void
  ensure(): Promise<void>
}

export interface ConfigFormsFace {
  describe(): ConfigDescribeFace
  get(entryId: string): ConfigFormFace
}

function callerOf(ctx: ClientCtx): ((endpoint: string, payload: unknown, signal?: AbortSignal) => Promise<unknown>) | undefined {
  try {
    const rpc = (ctx.get('connection') as ConnectionFace | undefined)?.rpc
    const fn = rpc?.call
    if (rpc !== undefined && typeof fn === 'function') {
      return (endpoint, payload, signal) => fn.call(rpc, API_CHANNEL, endpoint, payload, signal)
    }
  } catch { /* absent or hostile */ }
  return undefined
}

/** Unwrap the RPC transport envelope { ok, value } → the inner business value. */
function unwrap<T>(result: unknown): T | { ok: false; error: { code: string; message?: string } } {
  const r = result as { ok?: unknown; value?: unknown; error?: unknown } | null
  if (r === null || typeof r !== 'object') return { ok: false, error: { code: 'transport', message: 'malformed rpc result' } }
  if (r.ok !== true) {
    const err = r.error as { code?: unknown; message?: unknown } | undefined
    // No code means the business envelope itself is malformed — the same truth
    // as the branches above and below. A `git-unavailable` fallback here would
    // turn a host bug into a false "git is not installed" degradation.
    return { ok: false, error: { code: typeof err?.code === 'string' ? err.code : 'transport', message: typeof err?.message === 'string' ? err.message : undefined } }
  }
  // A transport-ok envelope with no inner value is malformed: return a typed
  // failure rather than `undefined`, which would trip `result.ok` downstream.
  if (r.value === undefined) return { ok: false, error: { code: 'transport', message: 'missing value' } }
  return r.value as T
}

type RpcFailure = { ok: false; error: { code: string; message?: string } }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function malformed(message: string): RpcFailure {
  return { ok: false, error: { code: 'transport', message } }
}

/**
 * Validate one business envelope by endpoint. The transport layer only proves
 * `{ ok, value }`; a successful transport can still carry no/mangled inner
 * value. Return the original object on success so optional fields survive.
 */
function checkBusiness<T>(raw: unknown, success: (value: Record<string, unknown>) => boolean, what: string, allowUnmarked = false): T | RpcFailure {
  if (!isRecord(raw)) return malformed(`malformed ${what} business result`)
  if (raw.ok === false) {
    if (!isRecord(raw.error) || typeof raw.error.code !== 'string') return malformed(`malformed ${what} error`)
    return raw as unknown as RpcFailure
  }
  if (raw.ok === true && success(raw)) return raw as unknown as T
  if (allowUnmarked && raw.ok === undefined && success(raw)) return raw as unknown as T
  return raw.ok === true || allowUnmarked ? malformed(`malformed ${what} result`) : malformed(`missing ${what} result status`)
}

function validValue(raw: Record<string, unknown>): boolean {
  return isRecord(raw.value)
}

function validSnapshot(raw: Record<string, unknown>): boolean {
  return isRecord(raw.value) && typeof raw.value.root === 'string'
}

function validAction(raw: Record<string, unknown>): boolean {
  if (raw.kind === 'tag-pushed') return true
  return isRecord(raw.snapshot) && typeof raw.snapshot.root === 'string'
}

function validVersion(raw: Record<string, unknown>): boolean {
  // version is the one endpoint whose success is the value itself, not a
  // `{ ok: true, value }` business envelope. A typed business failure still
  // arrives as `{ ok: false, error }`.
  return typeof raw.current === 'string' && typeof raw.updateAvailable === 'boolean' && typeof raw.checkedRemote === 'boolean'
}

/** The bound Git panel remote face used by the client controller and views. */
export interface GitPanelRemote {
  snapshot(request: GitSnapshotRequest, signal?: AbortSignal): Promise<GitSnapshotResult>
  run(request: GitActionRequest, signal?: AbortSignal): Promise<GitActionResult>
  query(request: GitQueryRequest, signal?: AbortSignal): Promise<GitQueryResponse>
  suggest(request: GitSuggestRequest, signal?: AbortSignal): Promise<GitSuggestResult>
  version(request: GitVersionRequest, signal?: AbortSignal): Promise<GitVersionInfo | { ok: false; error: { code: string; message?: string } }>
  openFile(request: GitOpenFileRequest, signal?: AbortSignal): Promise<GitOpenFileResult>
  writeFile(request: GitWriteFileRequest, signal?: AbortSignal): Promise<GitWriteFileResult>
}

/**
 * Unwrap a query response to its typed value only when both the transport
 * envelope succeeded and the business result matches `kind`; otherwise null.
 * Collapses the repeated `res.ok && res.value.kind === '<k>'` guard.
 */
export function queryAs<K extends GitQueryResult['kind']>(
  res: GitQueryResponse,
  kind: K,
): Extract<GitQueryResult, { kind: K }> | null {
  if (!res.ok || res.value.kind !== kind) return null
  return res.value as Extract<GitQueryResult, { kind: K }>
}

/** Narrow an optional sessionId to a usable non-empty string. */
export function hasSession(id: string | undefined): id is string {
  return id !== undefined && id !== ''
}

/**
 * One remote facade per context: a stable identity so React effect deps don't
 * refire every render, while each call re-resolves the connection (it may
 * appear after first use).
 */
const remoteCache = new WeakMap<ClientCtx, GitPanelRemote>()

/** Build (or reuse) the remote face; a missing connection yields typed failures. */
export function gitPanelRemoteOf(ctx: ClientCtx): GitPanelRemote {
  const cached = remoteCache.get(ctx)
  if (cached !== undefined) return cached
  const invoke = async <T>(
    method: RemoteMethod,
    request: unknown,
    validate: (raw: unknown) => T | RpcFailure,
    signal?: AbortSignal,
  ): Promise<T | RpcFailure> => {
    const caller = callerOf(ctx)
    // No connection / a broken transport is not "git is missing": the codes are
    // kept apart so a blip never degrades the panel to the file browser or
    // retires the user's repository pick.
    if (caller === undefined) return { ok: false, error: { code: 'transport', message: 'no connection' } }
    try {
      const result = await caller(`${NS}/${method}`, { args: { request } }, signal)
      return validate(unwrap<unknown>(result))
    } catch (error) {
      // An aborted call is a cancellation the caller asked for, not a broken
      // git, so it is typed as such. The controller's own abort (a repository
      // switch) never reaches its error handling: the switch bumps the request
      // generation first, and the stale reply is dropped on that.
      const aborted = signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')
      return { ok: false, error: { code: aborted ? 'cancelled' : 'transport', message: error instanceof Error ? error.message : String(error) } }
    }
  }
  const remote: GitPanelRemote = {
    snapshot: (request, signal) => invoke('snapshot', request, (raw) => checkBusiness<GitSnapshotResult>(raw, validSnapshot, 'snapshot'), signal) as Promise<GitSnapshotResult>,
    run: (request, signal) => invoke('run', request, (raw) => checkBusiness<GitActionResult>(raw, validAction, 'run'), signal) as Promise<GitActionResult>,
    query: (request, signal) => invoke('query', request, (raw) => checkBusiness<GitQueryResponse>(raw, (v) => validValue(v) && typeof (v.value as Record<string, unknown>).kind === 'string', 'query'), signal) as Promise<GitQueryResponse>,
    suggest: (request, signal) => invoke('suggest', request, (raw) => checkBusiness<GitSuggestResult>(raw, (v) => validValue(v) && typeof (v.value as Record<string, unknown>).message === 'string', 'suggest'), signal) as Promise<GitSuggestResult>,
    version: (request, signal) => invoke<GitVersionInfo>('version', request, (raw) => checkBusiness<GitVersionInfo>(raw, validVersion, 'version', true), signal),
    openFile: (request, signal) => invoke('openFile', request, (raw) => checkBusiness<GitOpenFileResult>(raw, (v) => typeof v.absolutePath === 'string', 'openFile'), signal) as Promise<GitOpenFileResult>,
    writeFile: (request, signal) => invoke('writeFile', request, (raw) => checkBusiness<GitWriteFileResult>(raw, (v) => validValue(v) && (v.value as Record<string, unknown>).kind === 'file-content', 'writeFile'), signal) as Promise<GitWriteFileResult>,
  }
  remoteCache.set(ctx, remote)
  return remote
}
