/**
 * This plugin's volatile config projection, read from the settings mirror.
 *
 * Client presentation preferences — where the panel is mounted (`placement`),
 * whether the Git tab hides the composer (`hideComposer`), and the marker's
 * position/content (`markerPosition` / `markerContent`) — are
 * not session state: they must resolve before a session exists and stay live
 * when the profile is edited from another window. The settings host resolves
 * this namespace's schema defaults into the mirror, so a host that has already
 * read the profile hands over the effective value immediately; one that has not
 * answers later, and the caller follows the change.
 *
 * Only volatile fields are projected into this value (the settings host
 * describes the schema's volatileForm); a non-volatile field never appears
 * here, no matter what the profile stores.
 *
 * Both readers share this module so namespace discovery stays one rule: the
 * namespace is the one `findNamespace` already recognises by its marker
 * fields, not by the field being read.
 */
import { findNamespace } from './config-write.js'
import type { ClientCtx, ConfigFormsFace, SettingsNamespaceView } from './rpc.js'

/** The settings face, or undefined when the host has no settings surface. */
function settingsForms(ctx: ClientCtx): ConfigFormsFace | undefined {
  const forms = ctx.get('configForms') as ConfigFormsFace | undefined
  return forms !== undefined && typeof forms.describe === 'function' ? forms : undefined
}

/** Our namespace's resolved value, when the mirror holds one. */
function valueOf(namespaces: readonly SettingsNamespaceView[]): Record<string, unknown> | undefined {
  const ns = findNamespace(namespaces)
  if (ns === undefined) return undefined
  const value = namespaces.find((entry) => entry.ns === ns)?.value
  if (value === undefined || typeof value !== 'object' || value === null) return undefined
  return value as Record<string, unknown>
}

/**
 * The plugin's config as the mirror currently holds it.
 *
 * A mirror that has not answered yet reports no value, and the caller keeps
 * its default until the answer arrives.
 */
export function readConfigValue(ctx: ClientCtx): Record<string, unknown> | undefined {
  const forms = settingsForms(ctx)
  if (forms === undefined) return undefined
  try {
    const view = forms.describe().getSnapshot().view
    return view === undefined ? undefined : valueOf(view.namespaces)
  } catch {
    return undefined
  }
}

/**
 * Follow the plugin's config value.
 *
 * The first read is attempted immediately (the mirror may already hold an
 * answer); the read is also triggered if it does not, and every later change
 * is reported. An update that leaves the value unchanged still reaches the
 * caller — each preference normalizes and dedupes on its own field, because
 * this reader cannot know which fields a caller depends on.
 *
 * @param ctx - the client context.
 * @param onChange - called with the namespace value (undefined before the
 *   first answer or when the plugin namespace is absent).
 * @returns a function that stops following.
 */
function watchConfigValue(
  ctx: ClientCtx,
  onChange: (value: Record<string, unknown> | undefined) => void,
): () => void {
  const forms = settingsForms(ctx)
  if (forms === undefined) return () => {}

  let stopped = false
  let mirror: ReturnType<ConfigFormsFace['describe']> | undefined
  try {
    mirror = forms.describe()
  } catch {
    return () => {}
  }

  const report = (): void => {
    if (stopped) return
    try {
      const view = mirror?.getSnapshot().view
      onChange(view === undefined ? undefined : valueOf(view.namespaces))
    } catch { /* a torn-down mirror stops reporting */ }
  }

  let unsubscribe: (() => void) | undefined
  try { unsubscribe = mirror.subscribe(report) } catch { /* ignore */ }
  // Ask for the first answer if the mirror has none. A host that already has
  // one resolves this without a round trip. If this attempt fails, the caller
  // keeps its default until the next ensure (the platform mirror returns to
  // idle); later edits still arrive through the subscription.
  void Promise.resolve(mirror.ensure()).then(report).catch(() => { /* keep the caller's default */ })

  return () => {
    stopped = true
    try { unsubscribe?.() } catch { /* ignore */ }
  }
}

/**
 * Follow one derived preference decoded from the plugin's config value.
 *
 * `decode` must be total (missing or unknown fields fall back to defaults) and
 * `same` compares two decoded values, so an unrelated config change never
 * reports. The current value is read once up front; a caller that also needs
 * the initial value published elsewhere (the marker's shared store) seeds it
 * with `readConfigValue` before watching.
 */
export function watchDerivedConfig<T>(
  ctx: ClientCtx,
  decode: (value: Record<string, unknown> | undefined) => T,
  same: (a: T, b: T) => boolean,
  onChange: (next: T) => void,
): () => void {
  let current = decode(readConfigValue(ctx))
  let stopped = false
  const stop = watchConfigValue(ctx, (value) => {
    if (stopped) return
    const next = decode(value)
    if (same(next, current)) return
    current = next
    onChange(next)
  })
  return () => {
    stopped = true
    stop()
  }
}
