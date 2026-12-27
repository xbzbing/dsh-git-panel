import assert from 'node:assert/strict'

export const dshWebLanes = Object.freeze([
  Object.freeze({ name: 'rc030', version: '0.3.0-rc.1', layout: 'legacy-overlay' }),
  Object.freeze({ name: 'alpha040', version: '0.4.0-alpha.1', layout: 'legacy-overlay' }),
  Object.freeze({ name: 'alpha0402', version: '0.4.0-alpha.2', layout: 'sticky-composer' }),
  Object.freeze({ name: 'rc040', version: '0.4.0-rc.1', layout: 'sticky-composer' }),
])
export const dshVersions = Object.freeze(Object.fromEntries(dshWebLanes.map(({ name, version }) => [name, version])))

/** Select one pinned lane by name, or every pinned lane when omitted. */
export function dshLanesFor(requested) {
  if (requested === undefined) return dshWebLanes
  const lane = dshWebLanes.find((lane) => lane.name === requested)
  assert.ok(lane, `unknown DSH Web compatibility lane: ${requested}`)
  return [lane]
}
