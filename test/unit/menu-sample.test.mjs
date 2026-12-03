/** Which Git sample the panel's menus may resolve against. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { menuSampleOf } from '../../lib/testkit.mjs'

const snapshot = { root: '/work/repo', changes: [] }

test('a ready aligned sample is kept, stale included', () => {
  assert.deepEqual(menuSampleOf({ state: 'ready', snapshot }, '', ''), { snapshot, fresh: true })
  const stale = menuSampleOf({ state: 'ready', snapshot, stale: true }, '', '')
  assert.deepEqual(stale, { snapshot, fresh: false }, 'transport loss keeps the last good sample and only flags it')
})

test('only the selected checkout and a ready view qualify', () => {
  assert.equal(menuSampleOf({ state: 'loading' }, '', ''), null)
  assert.equal(menuSampleOf({ state: 'ready', snapshot }, 'linked', ''), null, 'the published checkout is not the selected one')
  assert.equal(menuSampleOf({ state: 'ready', snapshot, stale: true }, 'linked', ''), null)
  assert.deepEqual(menuSampleOf({ state: 'ready', snapshot, stale: true }, 'linked', 'linked'), { snapshot, fresh: false })
})
