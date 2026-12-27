/**
 * Which conversation layout contract the running DSH host provides.
 *
 * DSH 0.4.0-alpha.2 removed the view-side `data-conversation-composer-overlay`
 * opt-in. Older hosts still constrain the view from the host stylesheet when
 * that marker is present; newer hosts lay every view out the same way and
 * expect an overlay view to own its full-bleed box under the sticky composer.
 * The host release carried by the boot graph is the capability boundary.
 */
import { compareSemver, parseSemver } from '../shared/semver.js'

export type ConversationLayout = 'legacy-overlay' | 'sticky-composer'

/** The first DSH release that uses the view-owned sticky-composer contract. */
export const STICKY_COMPOSER_SINCE = '0.4.0-alpha.2'

const THRESHOLD = parseSemver(STICKY_COMPOSER_SINCE)
let cached: { readonly version: string; readonly layout: ConversationLayout } | undefined

function releaseVersion(boot: unknown): string | undefined {
  if (typeof boot !== 'object' || boot === null) return undefined
  const release = (boot as { readonly release?: unknown }).release
  if (typeof release !== 'object' || release === null) return undefined
  const version = (release as { readonly version?: unknown }).version
  return typeof version === 'string' ? version : undefined
}

/**
 * Resolve the layout from a raw `window.__DSH_BOOT__` value.
 *
 * An absent or non-SemVer release keeps the legacy behavior: every supported
 * real host publishes this release identity, while an old host/test fixture
 * without it only understands the legacy marker. A new host that dropped the
 * release would be indistinguishable from those, but its release has been a
 * required part of the boot graph since before 0.3.0-rc.1. A one-entry memo
 * keeps Panel renders from re-parsing the same boot release; a replaced boot
 * version still recomputes.
 */
export function conversationLayoutFromBoot(boot: unknown): ConversationLayout {
  const version = releaseVersion(boot)
  if (version === undefined) return 'legacy-overlay'
  if (cached?.version === version) return cached.layout
  const parsed = parseSemver(version)
  const layout: ConversationLayout = parsed !== undefined && THRESHOLD !== undefined && compareSemver(parsed, THRESHOLD) >= 0
    ? 'sticky-composer'
    : 'legacy-overlay'
  cached = { version, layout }
  return layout
}

/** The layout contract of the host that booted this client. */
export function conversationLayout(): ConversationLayout {
  return conversationLayoutFromBoot((globalThis as { readonly __DSH_BOOT__?: unknown }).__DSH_BOOT__)
}
