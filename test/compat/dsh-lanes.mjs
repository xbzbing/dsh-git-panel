import assert from 'node:assert/strict'

export const dshVersions = Object.freeze({ baseline: '0.1.7-rc.2', alpha4: '0.2.3-alpha.4', rc030: '0.3.0-rc.1' })

/** The browser and declaration gates need a Web release, not the subprocess-only baseline. */
export function dshWebLane() {
  const name = process.env.DSH_COMPAT_LANE ?? 'alpha4'
  assert.ok(name === 'alpha4' || name === 'rc030', `unknown DSH Web compatibility lane: ${name}`)
  return { name, version: dshVersions[name] }
}
