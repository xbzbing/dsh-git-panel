/**
 * The blame hook: when it asks the host, how an answer is bound to one text,
 * the silent second chance for a file that changed, and what is kept.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mount } from './_hook-harness.mjs'
import { useFileBlame, clearFileBlameCache } from '../../lib/hookkit.mjs'

const HASH = 'a'.repeat(40)
const ready = (lines = 2) => ({ ok: true, value: {
  kind: 'blame', path: 'a.txt', contentSha256: '1', lines,
  ranges: [{ start: 1, count: lines, commit: HASH, origPath: 'a.txt' }],
  commits: [{ hash: HASH, author: 'Ann', time: 5, subject: 'subject' }],
} })
const refuse = (code) => ({ ok: false, error: { code } })
/** An answer the test holds back until it releases it. */
const held = () => {
  let release
  const promise = new Promise((resolve) => { release = resolve })
  return { promise, release }
}

/** `respond` is what every query answers until a test replaces it. */
function fixture(t, { wanted = true, respond, ...init } = {}) {
  clearFileBlameCache()
  const calls = []
  const stale = { reloads: 0 }
  let responder = respond ?? (async () => ready())
  const remote = { query: (request) => { calls.push(request); return responder(request) } }
  const props = {
    remote, sessionId: 'session', path: 'a.txt', contentSha256: '1', root: '/work/repo', scope: '["root","head"]',
    enabled: true, wanted, onStale: () => { stale.reloads++ }, ...init,
  }
  const h = mount(() => useFileBlame(props))
  t.after(() => h.unmount())
  return {
    calls, stale, h, props,
    /** Change props and re-render. */
    set: (next) => { Object.assign(props, next); h.rerender() },
    /** Answer every following query with `res`. */
    answer: (res) => { responder = async () => res },
    state: () => h.value.state,
  }
}

test('nothing is fetched until the view wants the blame, then once per text', async (t) => {
  const f = fixture(t, { wanted: false })
  assert.equal(f.calls.length, 0)
  assert.equal(f.state().kind, 'idle')
  f.set({ wanted: true })
  assert.equal(f.calls.length, 1)
  // The host is told which checkout the browser is showing, as a file read is.
  assert.deepEqual(f.calls[0], { sessionId: 'session', query: { kind: 'blame', path: 'a.txt', expectedSha256: '1', expectedRoot: '/work/repo' } })
  // The driver re-renders only when asked; in the app the state update does it.
  f.h.rerender()
  assert.equal(f.state().kind, 'loading')
  await f.h.settle()
  assert.equal(f.state().kind, 'ready')
  assert.equal(f.state().index.lines, 2)
  // Wanting it again asks nothing more.
  f.set({ wanted: false })
  f.set({ wanted: true })
  await f.h.settle()
  assert.equal(f.calls.length, 1)
  // Without a text hash there is nothing to ask about.
  f.set({ contentSha256: undefined })
  assert.equal(f.state().kind, 'idle')
  assert.equal(f.h.value.key, null)
})

test('a ready answer is kept for its text across files and mounts', async (t) => {
  const f = fixture(t)
  await f.h.settle()
  const kept = f.state().index
  // Another file: nothing of the first one is shown for it.
  f.answer(ready(5))
  f.set({ path: 'b.txt' })
  assert.equal(f.state().kind, 'idle', 'the previous file\'s blame is not carried over')
  await f.h.settle()
  assert.equal(f.calls.length, 2)
  assert.equal(f.state().index.lines, 5)
  // Back to the first file: the kept answer, with no third query.
  f.set({ path: 'a.txt' })
  assert.equal(f.state().index, kept)
  await f.h.settle()
  assert.equal(f.calls.length, 2)
  // A fresh mount of the same text starts from the kept answer.
  const again = mount(() => useFileBlame({ ...f.props, path: 'a.txt' }))
  t.after(() => again.unmount())
  assert.equal(again.value.state.index, kept)
  assert.equal(f.calls.length, 2)
})

test('the same path is another text once its hash changes', async (t) => {
  const f = fixture(t)
  await f.h.settle()
  f.answer(ready(3))
  f.set({ contentSha256: '2' })
  assert.equal(f.state().kind, 'idle')
  await f.h.settle()
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[1].query.expectedSha256, '2')
  assert.equal(f.state().index.lines, 3)
})

test('the checkout state is part of the identity: a new HEAD asks again', async (t) => {
  const f = fixture(t)
  await f.h.settle()
  // The same text after a commit blames the lines that were uncommitted.
  f.set({ scope: '["root","new-head"]' })
  assert.equal(f.state().kind, 'idle')
  await f.h.settle()
  assert.equal(f.calls.length, 2)
})

test('an answer without a known checkout state is not kept across mounts', async (t) => {
  const f = fixture(t, { scope: undefined })
  await f.h.settle()
  assert.equal(f.state().kind, 'ready')
  const again = mount(() => useFileBlame({ ...f.props }))
  t.after(() => again.unmount())
  assert.equal(again.value.state.kind, 'idle')
  await again.settle()
  assert.equal(f.calls.length, 2)
})

test('switching the feature off hides the blame and drops a pending answer', async (t) => {
  const wait = held()
  const f = fixture(t, { respond: () => wait.promise })
  f.h.rerender()
  assert.equal(f.state().kind, 'loading')
  f.set({ enabled: false })
  assert.equal(f.state().kind, 'idle')
  wait.release(ready())
  await f.h.settle()
  assert.equal(f.state().kind, 'idle', 'a late answer is not published')
  assert.equal(f.calls.length, 1)
  // Back on: the dropped attempt did not count, so the text is asked for.
  f.answer(ready())
  f.set({ enabled: true })
  await f.h.settle()
  assert.equal(f.calls.length, 2)
  assert.equal(f.state().kind, 'ready')
})

test('a file that changed is read once more without asking the user', async (t) => {
  const f = fixture(t, { respond: async () => refuse('blame-stale') })
  await f.h.settle()
  assert.equal(f.stale.reloads, 1, 'the first stale answer asks for a re-read')
  assert.equal(f.state().kind, 'stale')
  // The re-read produced a new text, which asks for its own blame — and the
  // file is still changing.
  f.set({ contentSha256: '2' })
  await f.h.settle()
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[1].query.expectedSha256, '2')
  assert.equal(f.stale.reloads, 1, 'a second stale answer is left for the user')
  assert.equal(f.state().kind, 'stale')
  // An explicit retry tries the whole thing again.
  f.h.value.retry()
  await f.h.settle()
  assert.equal(f.calls.length, 3)
  assert.equal(f.stale.reloads, 2)
})

test('a failed attempt can be retried; a refusal that describes the file is final', async (t) => {
  const f = fixture(t, { respond: async () => refuse('timeout') })
  await f.h.settle()
  assert.equal(f.state().kind, 'failed')
  f.answer(ready())
  f.h.value.retry()
  await f.h.settle()
  assert.equal(f.calls.length, 2)
  assert.equal(f.state().kind, 'ready')

  const g = fixture(t, { respond: async () => refuse('not-tracked') })
  await g.h.settle()
  assert.equal(g.state().kind, 'untracked')
  g.set({ wanted: false })
  g.set({ wanted: true })
  await g.h.settle()
  assert.equal(g.calls.length, 1, 'an untracked file is not asked again')
})

test('leaving the view while an answer is in flight drops that answer', async (t) => {
  const wait = held()
  const f = fixture(t, { respond: () => wait.promise })
  f.h.unmount()
  wait.release(ready())
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(f.calls.length, 1)
  // The dropped answer is not kept either.
  const next = mount(() => useFileBlame({ ...f.props }))
  t.after(() => next.unmount())
  assert.equal(next.value.state.kind, 'idle')
})

test('only the last eight texts are kept', async (t) => {
  const f = fixture(t, { wanted: false })
  const open = async (path) => {
    f.set({ path, wanted: false })
    f.set({ wanted: true })
    await f.h.settle()
  }
  for (let n = 1; n <= 9; n++) await open(`file-${n}.txt`)
  assert.equal(f.calls.length, 9)
  await open('file-9.txt')
  assert.equal(f.calls.length, 9, 'the newest text is held')
  await open('file-1.txt')
  assert.equal(f.calls.length, 10, 'the oldest text made room and is asked for again')
  await open('file-5.txt')
  assert.equal(f.calls.length, 10, 'a text in between is still held')
})

test('a request names the checkout only when the browser resolved one', async (t) => {
  const f = fixture(t, { wanted: false, root: null })
  f.set({ wanted: true })
  await f.h.settle()
  assert.deepEqual(f.calls[0].query, { kind: 'blame', path: 'a.txt', expectedSha256: '1' })
})

test('going back to a text while its earlier request is still out asks at most once more', async (t) => {
  const wait = held()
  const slow = held()
  const f = fixture(t, { respond: (request) => request.query.expectedSha256 === '1' ? wait.promise : slow.promise })
  // a(1) is out; move to b; come back to a before the first a answered.
  f.set({ path: 'b.txt' })
  f.set({ path: 'a.txt' })
  assert.equal(f.calls.length, 3, 'the first a is still out, so coming back asks again')
  wait.release(ready())
  slow.release(ready(4))
  await f.h.settle()
  assert.equal(f.state().kind, 'ready')
  assert.equal(f.calls.length, 3, 'the late answer of the first a does not clear the way for a fourth request')
})
