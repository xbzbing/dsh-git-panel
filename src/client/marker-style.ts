/**
 * The input-bar marker's appearance (issue #165): `off` hides it, `pill` is the
 * bordered capsule, `color` keeps the status colours but drops the chrome, and
 * `plain` shows neutral text. In the inline marker only the two text appearances
 * render the leading icon; the above-composer row always shows it.
 *
 * The host is the single source of the preference, but three callers read it
 * from different shapes — the snapshot (`markerStyle`), the settings form, and
 * a failure reply — and each may be talking to a host from before the field
 * existed. This module is that one wire decoder, so none of them invents its
 * own fallback.
 *
 * The value list itself lives in `host/types.ts` (`MARKER_STYLES`), next to the
 * `MarkerStyle` type both halves import; the host's own `readMarkerStyle` in
 * `host/core.ts` differs only in that it also unwraps a schemastery ref, i.e.
 * it reads the profile while this one reads the wire.
 */
import { isMarkerStyle, type MarkerStyle } from './types.js'

/** Whether each appearance renders text rather than the capsule. A Record (not
 * a comparison chain) so a new appearance must be classified: the compiler
 * refuses a `MarkerStyle` member that is missing here. */
const TEXT_MARKERS: Readonly<Record<MarkerStyle, boolean>> = {
  off: false,
  pill: false,
  color: true,
  plain: true,
}

/** The appearances that render text instead of the capsule. */
export function isTextMarker(style: MarkerStyle): boolean {
  return TEXT_MARKERS[style]
}

/**
 * Decode the preference. `legacyShow` is the pre-#165 boolean (`showInputPill`),
 * which only contributes when the host did not send `markerStyle` at all: an
 * old profile that switched the marker off must stay off, while everything
 * else keeps the default capsule.
 */
export function readMarkerStyle(value: unknown, legacyShow?: unknown): MarkerStyle {
  if (isMarkerStyle(value)) return value
  return legacyShow === false ? 'off' : 'pill'
}
