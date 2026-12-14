import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mount } from './_hook-harness.mjs'
import { useRevealRow } from '../../lib/hookkit.mjs'

function fixture(t, { ignoreCancel = false } = {}) {
  const pending = new Map()
  let nextId = 0
  const saved = { raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame }
  globalThis.requestAnimationFrame = (cb) => { const id = ++nextId; pending.set(id, cb); return id }
  // Test an already queued callback as well as ordinary cancellation.
  globalThis.cancelAnimationFrame = (id) => { if (!ignoreCancel) pending.delete(id) }
  const scrolls = []
  const state = { request: { row: 40 }, visible: true, hasRects: true }
  const mark = (name) => ({ getClientRects: () => state.hasRects ? [1] : [], scrollIntoView: () => scrolls.push(name) })
  const ref = { current: mark('first') }
  const d = mount(() => useRevealRow(state.request, state.visible, ref))
  t.after(() => {
    d.unmount()
    globalThis.requestAnimationFrame = saved.raf
    globalThis.cancelAnimationFrame = saved.caf
  })
  return {
    d, state, scrolls, pending,
    select(row, name) {
      state.request = { row }
      ref.current = mark(name)
      d.rerender()
    },
    frame() {
      const callbacks = [...pending.values()]
      assert.ok(callbacks.length > 0, 'a frame was queued')
      pending.clear()
      for (const cb of callbacks) cb(0)
      d.rerender()
    },
  }
}

test('reveal holds its window until the frame after scrolling; ordinary renders do not jump again', (t) => {
  const { d, frame, scrolls, pending } = fixture(t)
  assert.equal(d.value, 40)
  assert.deepEqual(scrolls, [])
  frame()
  assert.deepEqual(scrolls, ['first'])
  assert.equal(d.value, 40)
  frame()
  assert.equal(d.value, null)
  d.rerender()
  assert.equal(pending.size, 0)
  assert.deepEqual(scrolls, ['first'])
})

test('a superseded scroll frame cannot scroll the new mark, even when its row is unchanged', (t) => {
  const { d, frame, select, scrolls } = fixture(t, { ignoreCancel: true })
  select(40, 'second')
  frame()
  assert.deepEqual(scrolls, ['second'])
  assert.equal(d.value, 40)
  frame()
  assert.equal(d.value, null)
})

test('a superseded release cannot consume a different match on the same row', (t) => {
  const { d, frame, select, scrolls } = fixture(t, { ignoreCancel: true })
  frame()
  select(40, 'second')
  frame()
  assert.deepEqual(scrolls, ['first', 'second'])
  assert.equal(d.value, 40, 'the second reveal still owns the window')
  frame()
  assert.equal(d.value, null)
})

for (const alreadyScrolled of [false, true]) {
  test(`closing Find ${alreadyScrolled ? 'before release' : 'before scrolling'} cancels the frame and permits reopening`, (t) => {
    const { d, state, frame, pending, select, scrolls } = fixture(t)
    if (alreadyScrolled) frame()
    state.request = null
    d.rerender()
    assert.equal(d.value, null, 'the closed render does not use the old window')
    assert.equal(pending.size, 0)
    assert.deepEqual(scrolls, alreadyScrolled ? ['first'] : [])
    select(40, 'reopened')
    assert.equal(d.value, 40)
    frame()
    assert.equal(scrolls.at(-1), 'reopened')
    frame()
    assert.equal(d.value, null)
  })
}

test('a new projection never renders the preceding row, and a hidden mark does not scroll', (t) => {
  const { d, state, frame, select, scrolls } = fixture(t)
  state.hasRects = false
  select(2, 'short projection')
  assert.equal(d.value, 2)
  frame()
  assert.deepEqual(scrolls, [])
  frame()
  assert.equal(d.value, null)
})

for (const alreadyScrolled of [false, true]) {
  test(`hiding ${alreadyScrolled ? 'before release' : 'before scrolling'} pauses the request until visible`, (t) => {
    const { d, state, frame, pending, scrolls } = fixture(t)
    if (alreadyScrolled) frame()
    state.visible = false
    d.rerender()
    assert.equal(d.value, null)
    assert.equal(pending.size, 0)
    assert.deepEqual(scrolls, alreadyScrolled ? ['first'] : [])
    state.visible = true
    d.rerender()
    assert.equal(d.value, 40)
    frame()
    frame()
    state.visible = false
    d.rerender()
    state.visible = true
    d.rerender()
    assert.equal(d.value, null, 'a completed jump is not replayed on return')
    assert.equal(pending.size, 0)
    assert.deepEqual(scrolls, alreadyScrolled ? ['first', 'first'] : ['first'])
  })
}
