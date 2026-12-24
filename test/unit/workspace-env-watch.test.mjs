/**
 * The client half of the environment source (ADR-0049).
 *
 * The host reads and certifies the environment directories; the client only
 * subscribes to the official Workspace stores and asks for a fresh repository
 * list when either reports a relevant change. The service is optional, may
 * arrive after this plugin, may expose only one of the two sources, and may be
 * replaced while its model already holds a baseline.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { watchWorkspaceEnvironment } from '../../lib/testkit.mjs'

/** A fake Cordis client context with the one deferred injection this module uses. */
function fakeContext(workspaces) {
  const services = workspaces === undefined ? {} : { workspaces }
  const effects = []
  const ctx = {
    get: (key) => services[key],
    inject: (deps, callback) => {
      if (deps.every((dep) => services[dep] !== undefined)) callback(ctx)
    },
    effect: (callback) => {
      const dispose = callback()
      if (typeof dispose === 'function') effects.push(dispose)
    },
  }
  return { ctx, effects }
}

function fakeSource(initial = undefined) {
  const listeners = new Set()
  let snapshot = initial
  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    getSnapshot() { return snapshot },
    set(value) { snapshot = value; this.fire() },
    fire() { for (const listener of [...listeners]) listener() },
    get size() { return listeners.size },
  }
}

const workspace = (id, environment, sessions = []) => ({
  workspaceId: id,
  defaultEnvironmentId: environment,
  sessionIds: sessions,
  title: id,
  updatedAt: 't1',
})
const environment = (id, paths) => ({
  environmentId: id,
  resources: paths.map((path) => ({ kind: 'dir', path })),
  updatedAt: 't1',
})

test('only relevant Workspace changes refresh, and disposal releases both subscriptions', () => {
  const list = fakeSource({ items: [workspace('w1', 'e1', ['s1'])], pinnedSessionIds: ['s1'] })
  const environments = fakeSource([environment('e1', ['/a', '/b'])])
  const { ctx, effects } = fakeContext({ list, environments })
  let changes = 0
  watchWorkspaceEnvironment(ctx, () => { changes += 1 })
  assert.equal(changes, 1, 'a successful bind invalidates once')
  assert.equal(list.size, 1)
  assert.equal(environments.size, 1)

  list.set({ items: [workspace('w1', 'e1', ['s1'])], pinnedSessionIds: [] })
  assert.equal(changes, 1, 'a pin-only notification does not cancel a repository read')
  list.set({ items: [workspace('w1', 'e1', ['s1'])], pinnedSessionIds: [] })
  environments.fire()
  assert.equal(changes, 1, 'the shared model notification is deduplicated')
  environments.set([environment('e1', ['/a', '/c'])])
  assert.equal(changes, 2, 'changing an environment resource refreshes')
  list.set({ items: [workspace('w1', 'e1', ['s1', 's2'])], pinnedSessionIds: [] })
  assert.equal(changes, 3, 'changing workspace membership refreshes')
  for (const dispose of effects) dispose()
  assert.equal(list.size, 0)
  assert.equal(environments.size, 0)
  list.fire(); environments.fire()
  assert.equal(changes, 3, 'a released listener no longer invalidates')
})

test('a host without the workspaces service is left unchanged', () => {
  const { ctx, effects } = fakeContext(undefined)
  assert.doesNotThrow(() => watchWorkspaceEnvironment(ctx, () => { throw new Error('must not subscribe') }))
  assert.deepEqual(effects, [])
})

test('one available store is enough, and a refusing subscribe does not block the other', () => {
  const list = fakeSource({ items: [], pinnedSessionIds: [] })
  const { ctx, effects } = fakeContext({ list })
  let changes = 0
  watchWorkspaceEnvironment(ctx, () => { changes += 1 })
  assert.equal(changes, 1, 'binding one source invalidates once')
  assert.equal(list.size, 1)
  list.fire()
  assert.equal(changes, 2, 'without both snapshots a notification is a refresh signal')
  for (const dispose of effects) dispose()

  const working = fakeSource()
  const broken = { subscribe() { throw new Error('refused') } }
  const second = fakeContext({ list: broken, environments: working })
  let secondChanges = 0
  watchWorkspaceEnvironment(second.ctx, () => { secondChanges += 1 })
  assert.equal(secondChanges, 1, 'the working source still binds and invalidates')
  assert.equal(working.size, 1)
  working.fire()
  assert.equal(secondChanges, 2)
  for (const dispose of second.effects) dispose()
})

test('a provider replacement with an existing baseline invalidates without a replay', () => {
  const baseline = [environment('e1', ['/a', '/b'])]
  const firstList = fakeSource({ items: [workspace('w1', 'e1', ['s1'])], pinnedSessionIds: [] })
  const firstEnvironments = fakeSource(baseline)
  const first = fakeContext({ list: firstList, environments: firstEnvironments })
  let changes = 0
  watchWorkspaceEnvironment(first.ctx, () => { changes += 1 })
  assert.equal(changes, 1)
  for (const dispose of first.effects) dispose()

  const secondList = fakeSource({ items: [workspace('w1', 'e1', ['s1'])], pinnedSessionIds: [] })
  const secondEnvironments = fakeSource(baseline)
  const second = fakeContext({ list: secondList, environments: secondEnvironments })
  watchWorkspaceEnvironment(second.ctx, () => { changes += 1 })
  assert.equal(changes, 2, 'the new provider is observed even though subscribe replays nothing')
  for (const dispose of second.effects) dispose()
})
