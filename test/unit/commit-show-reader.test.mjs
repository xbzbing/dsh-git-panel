import assert from 'node:assert/strict'
import test from 'node:test'
import { CommitShowReader, COMMIT_SHOW_CONCURRENCY, COMMIT_PREVIEW_CONCURRENCY, COMMIT_PREVIEW_QUEUE_LIMIT, COMMIT_SHOW_CACHE_LIMIT } from '../../lib/testkit.mjs'

function controlled() {
  const calls = []
  const reader = new CommitShowReader((hash, signal) => new Promise((resolve, reject) => calls.push({ hash, signal, resolve, reject })))
  return { reader, calls }
}
const turn = async () => { await Promise.resolve(); await Promise.resolve() }

test('show-read budgets remain explicit rather than following a weakened implementation', () => {
  assert.deepEqual({ active: COMMIT_SHOW_CONCURRENCY, previews: COMMIT_PREVIEW_CONCURRENCY, queued: COMMIT_PREVIEW_QUEUE_LIMIT, cached: COMMIT_SHOW_CACHE_LIMIT },
    { active: 3, previews: 2, queued: 8, cached: 50 })
})

test('show reader bounds active previews and queued demand under an 80-hash burst', async () => {
  const { reader, calls } = controlled()
  let dropped = 0
  const reads = Array.from({ length: 80 }, (_, i) => reader.read('p' + i, 'preview').then((body) => { if (body === null) dropped++; return body }))
  await turn()
  assert.equal(calls.length, COMMIT_PREVIEW_CONCURRENCY)
  assert.equal(dropped, 80 - COMMIT_PREVIEW_CONCURRENCY - COMMIT_PREVIEW_QUEUE_LIMIT)
  reader.dispose()
  assert.equal((await Promise.all(reads)).every((body) => body === null), true)
  assert.equal(calls.every((call) => call.signal.aborted), true)
})

test('selection has a reserved slot and takes precedence over queued previews', async () => {
  const { reader, calls } = controlled()
  reader.read('p0', 'preview'); reader.read('p1', 'preview')
  reader.read('queued-preview', 'preview')
  reader.read('selected', 'selection')
  assert.equal(calls.length, COMMIT_SHOW_CONCURRENCY)
  assert.equal(calls[2].hash, 'selected')
  reader.read('next-selection', 'selection')
  calls[0].resolve('p0')
  await turn()
  assert.equal(calls[3].hash, 'next-selection')
  reader.dispose()
})

test('active startup lanes cannot be freed by selection joining a preview', () => {
  const { reader, calls } = controlled()
  reader.read('p0', 'preview'); reader.read('p1', 'preview')
  reader.read('p0', 'selection'); reader.read('p1', 'selection')
  reader.read('p2', 'preview')
  assert.equal(calls.length, COMMIT_PREVIEW_CONCURRENCY)
  reader.read('current', 'selection')
  assert.equal(calls.at(-1).hash, 'current')
  assert.equal(calls.length, COMMIT_SHOW_CONCURRENCY)
  reader.dispose()
})

test('aborting one preview consumer preserves the shared selection flight', async () => {
  const { reader, calls } = controlled()
  const preview = new AbortController()
  const transient = reader.read('shared', 'preview', preview.signal)
  const selected = reader.read('shared', 'selection')
  preview.abort()
  assert.equal(await transient, null)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].signal.aborted, false)
  calls[0].resolve('shared body')
  assert.equal(await selected, 'shared body')
  assert.equal(reader.peek('shared'), 'shared body')
  reader.dispose()
})

test('replacing a queued selection retains its preview consumer', async () => {
  const { reader, calls } = controlled()
  reader.read('p0', 'preview'); reader.read('p1', 'preview'); reader.read('s0', 'selection')
  const preview = reader.read('shared-queued', 'preview')
  const superseded = reader.read('shared-queued', 'selection')
  reader.read('latest', 'selection')
  assert.equal(await superseded, null)
  calls[2].resolve('s0'); await turn()
  assert.equal(calls[3].hash, 'latest')
  calls[0].resolve('p0'); await turn()
  assert.equal(calls[4].hash, 'shared-queued')
  calls[4].resolve('kept preview')
  assert.equal(await preview, 'kept preview')
  reader.dispose()
})

test('queued preview cancellation never starts a remote read and active reads remain reusable', async () => {
  const { reader, calls } = controlled()
  const a = reader.read('a', 'preview'), b = reader.read('b', 'preview')
  const signal = new AbortController()
  const queued = reader.read('never-start', 'preview', signal.signal)
  signal.abort()
  assert.equal(await queued, null)
  reader.cancelPreviews()
  assert.deepEqual(await Promise.all([a, b]), [null, null])
  calls[0].resolve('cached-a'); calls[1].resolve('cached-b'); await turn()
  assert.equal(await reader.read('a', 'selection'), 'cached-a')
  assert.equal(calls.length, 2)
  reader.dispose()
})

test('show cache is bounded and hits refresh actual LRU recency', async () => {
  let reads = 0
  const reader = new CommitShowReader(async (hash) => { reads++; return hash })
  for (let i = 0; i < COMMIT_SHOW_CACHE_LIMIT; i++) await reader.read('p' + i, 'preview')
  assert.equal(reader.peek('p0'), 'p0')
  await reader.read('extra', 'selection')
  assert.equal(reader.peek('p0'), 'p0')
  assert.equal(reader.peek('p1'), undefined)
  assert.equal(reads, COMMIT_SHOW_CACHE_LIMIT + 1)
  reader.dispose()
})

test('disposed readers reject stale work and cannot cache a late reply', async () => {
  const { reader, calls } = controlled()
  const pending = reader.read('same', 'selection')
  reader.dispose()
  assert.equal(await pending, null)
  calls[0].resolve('late'); await turn()
  assert.equal(reader.peek('same'), undefined)
  assert.equal(await reader.read('other', 'selection'), null)
  assert.equal(calls.length, 1)
})

test('selection cancellation reapplies the preview queue cap after demotion', async () => {
  const { reader, calls } = controlled()
  reader.read('a', 'preview'); reader.read('b', 'preview'); reader.read('s', 'selection')
  const kept = reader.read('demoted', 'preview')
  const selection = new AbortController()
  const cancelled = reader.read('demoted', 'selection', selection.signal)
  const queued = Array.from({ length: COMMIT_PREVIEW_QUEUE_LIMIT }, (_, i) => reader.read('q' + i, 'preview'))
  selection.abort()
  assert.equal(await cancelled, null)
  assert.equal(await kept, null, 'demotion cannot grow the preview queue to nine')
  assert.equal(calls.length, COMMIT_SHOW_CONCURRENCY)
  reader.dispose()
  await Promise.all(queued)
})

test('pre-abort, synchronous throw and rejection all settle without leaking slots', async () => {
  let count = 0
  const reader = new CommitShowReader(() => { count++; if (count === 1) throw new Error('sync'); return Promise.reject(new Error('async')) })
  const signal = new AbortController(); signal.abort()
  assert.equal(await reader.read('pre-abort', 'preview', signal.signal), null)
  assert.equal(count, 0)
  assert.equal(await reader.read('sync', 'preview'), null)
  assert.equal(await reader.read('async', 'selection'), null)
  assert.equal(await reader.read('again', 'preview'), null)
  assert.equal(count, 3)
  reader.dispose()
})

test('disposal during the loader safely rejects reentrant work', async () => {
  let reader
  let reentrant
  let calls = 0
  reader = new CommitShowReader(() => {
    calls++
    reader.dispose()
    reentrant = reader.read('other', 'selection')
    return Promise.resolve('late')
  })
  assert.equal(await reader.read('first', 'preview'), null)
  assert.equal(await reentrant, null)
  assert.equal(calls, 1)
  assert.equal(reader.peek('first'), undefined)
})
