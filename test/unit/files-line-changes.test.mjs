import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileLineChanges, indexLineChanges, matchesLineChangesHead, rememberFileHead } from '../../lib/testkit.mjs'

test('only the requested source reply can provide its root and comparison', () => {
  const reply = { kind: 'file-content', variant: 'text', path: 'file.txt', root: '/checkout', content: '', lineChanges: [], lineChangesHead: null }
  assert.deepEqual(fileLineChanges('file.txt', reply), { root: '/checkout', head: null, changes: [] })
  assert.equal(fileLineChanges('other.txt', reply), undefined)
  for (const key of ['root', 'content', 'lineChanges', 'lineChangesHead']) {
    assert.equal(fileLineChanges('file.txt', { ...reply, [key]: undefined }), undefined, `a missing ${key} cannot prove a comparison`)
  }
})

test('HEAD matching accepts abbreviated snapshots and distinguishes unborn and changed HEADs', () => {
  const oid = 'b3ce3ea74c94c6d4f87efc2e6da08771ba076128'
  assert.equal(matchesLineChangesHead(oid, oid.slice(0, 7)), true)
  assert.equal(matchesLineChangesHead(oid, oid.slice(0, 12)), true)
  assert.equal(matchesLineChangesHead(oid, ''), false)
  assert.equal(matchesLineChangesHead(oid, '6a8f9b2'), false)
  assert.equal(matchesLineChangesHead(oid, null), false)
  assert.equal(matchesLineChangesHead(null, oid.slice(0, 7)), false)
  assert.equal(matchesLineChangesHead(null, null), true)
})

test('a restored preview remembers the newest confirmed HEAD even before its root resolves', () => {
  const parked = rememberFileHead({ root: '/a', head: 'a100001' }, '/a', 'a200002')
  assert.deepEqual(rememberFileHead(parked, null, undefined), { root: '/a', head: 'a200002' })
  assert.equal(rememberFileHead(parked, '/a', undefined), parked)
  assert.equal(matchesLineChangesHead('a100001' + '0'.repeat(33), parked.head), false)
  assert.equal(rememberFileHead(parked, '/b', undefined), undefined)
  assert.deepEqual(rememberFileHead(parked, '/b', null), { root: '/b', head: null })
})

test('logical rows and gaps use one-based coordinates without fabricating lines', () => {
  const changes = [
    { kind: 'added', start: 1, count: 2 }, { kind: 'modified', start: 3, count: 1 },
    { kind: 'deleted', after: 0, count: 2 }, { kind: 'deleted', after: 2, count: 1 }, { kind: 'deleted', after: 3, count: 5 },
    { kind: 'deleted', after: 4, count: 1 }, { kind: 'deleted', after: 1, count: 0 },
    { kind: 'modified', start: 0, count: 4 }, { kind: 'added', start: 3, count: Number.MAX_SAFE_INTEGER },
  ]
  assert.deepEqual(indexLineChanges(changes, 3), {
    rows: new Map([[1, 'added'], [2, 'added'], [3, 'modified']]), gaps: new Map([[0, 2], [2, 1], [3, 5]]),
  })
  assert.deepEqual(indexLineChanges(changes, 0), { rows: new Map(), gaps: new Map([[0, 2]]) })
})
