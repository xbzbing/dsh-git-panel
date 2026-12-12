/**
 * The session model route is read per request: a projection service that comes
 * up (or is replaced) after the plugin activated must be the one consulted.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sessionModelReader } from '../../lib/host/session-model.js'

const session = { id: 's1' }
const projectionsWith = (next) => ({ getProjections(s, keys) {
  assert.equal(s, session)
  assert.deepEqual(keys, ['modelSelection'])
  return { values: { modelSelection: { next } } }
} })

test('projections registered after the reader was built are read', () => {
  const services = new Map([['sessions', { get: (id) => (id === 's1' ? session : undefined) }]])
  const read = sessionModelReader((key) => services.get(key))
  assert.equal(read('s1'), undefined, 'no projection service yet: no session route')
  services.set('sessionProjections', projectionsWith({ provider: 'p', model: 'm', reasoningEffort: 'high' }))
  assert.deepEqual(read('s1'), { provider: 'p', model: 'm', reasoningEffort: 'high' }, 'the late service is picked up')
  services.set('sessionProjections', projectionsWith({ provider: 'p2', model: 'm2' }))
  assert.deepEqual(read('s1'), { provider: 'p2', model: 'm2' }, 'a restarted service replaces the old one')
})

test('an unknown session, a throwing projection or an incomplete pair yields no route', () => {
  const services = new Map([['sessions', { get: (id) => (id === 's1' ? session : undefined) }]])
  const read = sessionModelReader((key) => services.get(key))
  services.set('sessionProjections', projectionsWith({ provider: 'p', model: 'm' }))
  assert.equal(read('nope'), undefined)
  services.set('sessionProjections', { getProjections: () => { throw new Error('disposed') } })
  assert.equal(read('s1'), undefined)
  services.set('sessionProjections', projectionsWith({ provider: 'p', model: '' }))
  assert.equal(read('s1'), undefined)
  services.set('sessionProjections', projectionsWith(null))
  assert.equal(read('s1'), undefined)
  services.set('sessionProjections', projectionsWith({ provider: 'p', model: 'm', reasoningEffort: '' }))
  assert.deepEqual(read('s1'), { provider: 'p', model: 'm' }, 'a blank effort is left out')
})

test('legacy hosts keep their session model route', () => {
  const services = new Map([
    ['sessions', { get: () => session }],
    ['sessionProjections', { snapshot: projectionsWith({ provider: 'legacy', model: 'm' }).getProjections }],
  ])
  assert.deepEqual(sessionModelReader((key) => services.get(key))('s1'), { provider: 'legacy', model: 'm' })
})

test('a stopped model projection never returns its stale route or retries the legacy method', () => {
  const services = new Map([['sessions', { get: () => session }]])
  const read = sessionModelReader((key) => services.get(key))
  const projection = projectionsWith({ provider: 'p', model: 'stale' })
  let legacyReads = 0
  services.set('sessionProjections', {
    getProjections(s, keys) {
      return { ...projection.getProjections(s, keys), meta: { modelSelection: { error: true } } }
    },
    snapshot() { legacyReads++; return projection.getProjections(session, ['modelSelection']) },
  })
  assert.equal(read('s1'), undefined)
  assert.equal(legacyReads, 0)
})
