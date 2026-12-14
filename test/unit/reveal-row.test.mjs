/**
 * useRevealRow: the one-shot reveal contract behind in-diff / in-preview Find
 * (issue #201). The window may snap onto the active match while the reveal is
 * pending, and must go back to following the viewport as soon as it clears —
 * otherwise a reader who scrolls away from the match sees a spacer (blank
 * pane). The reveal must also re-arm when a new query or navigation changes the
 * target, and stay quiet when Find is closed.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mount } from './_hook-harness.mjs'
import { useRevealRow } from '../../lib/hookkit.mjs'

/** A manual rAF queue: the reveal schedules two frames (scroll, then release). */
function stubFrames({ ignoreCancel = false } = {}) {
  const pending = new Map()
  let nextId = 0
  const saved = { raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame }
  globalThis.requestAnimationFrame = (cb) => { const id = ++nextId; pending.set(id, cb); return id }
  // `ignoreCancel` models a frame the browser had already dispatched when the
  // effect cleaned up, so a stale callback still runs after a newer request.
  globalThis.cancelAnimationFrame = (id) => { if (!ignoreCancel) pending.delete(id) }
  return {
    pending: () => pending.size,
    flush() {
      const entry = pending.entries().next()
      if (entry.done === true) return false
      const [id, cb] = entry.value
      pending.delete(id)
      cb(0)
      return true
    },
    restore() { globalThis.requestAnimationFrame = saved.raf; globalThis.cancelAnimationFrame = saved.caf },
  }
}

const settle = async (driver) => { await new Promise((r) => setTimeout(r, 0)); await driver.settle() }

test('a request snaps the window for exactly two frames, then releases it', async () => {
  const frames = stubFrames()
  try {
    const state = { active: true, row: 40, revision: 'a' }
    let revealed = 0
    const d = mount(() => useRevealRow(state.active, state.row, state.revision, () => { revealed++ }), { autoRender: true })
    await settle(d)
    assert.equal(d.value, 40, 'the pending reveal names the active match row')
    assert.equal(revealed, 0, 'scrolling waits until the snapped window is mounted')
    assert.equal(frames.flush(), true)
    assert.equal(revealed, 1, 'the reveal scrolls the match into view')
    assert.equal(d.value, 40, 'the snap survives the frame that scrolled, so no stale offset paints')
    assert.equal(frames.flush(), true)
    await settle(d)
    assert.equal(d.value, null, 'the window follows the viewport again once the reveal is consumed')
    assert.equal(revealed, 1)
    d.unmount()
  } finally { frames.restore() }
})

test('an unchanged target does not re-reveal, so scrolling is never pulled back', async () => {
  const frames = stubFrames()
  try {
    const state = { active: true, row: 40, revision: 'q' }
    let revealed = 0
    const d = mount(() => useRevealRow(state.active, state.row, state.revision, () => { revealed++ }), { autoRender: true })
    await settle(d)
    frames.flush(); frames.flush(); await settle(d)
    assert.equal(d.value, null)
    // The reader scrolls away; nothing about the props changed.
    d.rerender(); await settle(d)
    assert.equal(d.value, null, 'no snap without a new request')
    assert.equal(revealed, 1, 'no scroll either')
    d.unmount()
  } finally { frames.restore() }
})

test('a step to another match, a new query, and reopening Find all re-arm the reveal', async () => {
  const frames = stubFrames()
  try {
    const state = { active: true, row: 40, revision: 'q' }
    let revealed = 0
    const d = mount(() => useRevealRow(state.active, state.row, state.revision, () => { revealed++ }), { autoRender: true })
    await settle(d)
    frames.flush(); frames.flush(); await settle(d)

    state.row = 80
    d.rerender(); await settle(d)
    assert.equal(d.value, 80, 'next match re-arms the reveal')
    frames.flush(); frames.flush(); await settle(d)
    assert.equal(d.value, null)

    state.revision = 'qq'
    d.rerender(); await settle(d)
    assert.equal(d.value, 80, 'a longer query whose first hit stays on the same row re-arms too')
    frames.flush(); frames.flush(); await settle(d)

    state.active = false
    d.rerender(); await settle(d)
    assert.equal(d.value, null, 'closing Find releases any pending snap')
    state.active = true
    d.rerender(); await settle(d)
    assert.equal(d.value, 80, 'reopening Find reveals the active match again')
    frames.flush(); frames.flush(); await settle(d)
    assert.equal(d.value, null)
    d.unmount()
  } finally { frames.restore() }
})

test('a release frame from an older reveal cannot clear a newer request', async () => {
  const frames = stubFrames({ ignoreCancel: true })
  try {
    const state = { active: true, row: 40, revision: 'q' }
    let revealed = 0
    const d = mount(() => useRevealRow(state.active, state.row, state.revision, () => { revealed++ }), { autoRender: true })
    await settle(d)
    assert.equal(frames.flush(), true, 'the scroll frame ran')
    assert.equal(revealed, 1)
    assert.equal(d.value, 40, 'the snap is still up while its release frame is pending')

    // Step to another match before that release frame runs (the reported race:
    // a quick Enter right after Find revealed the previous match).
    state.row = 80
    d.rerender(); await settle(d)
    assert.equal(d.value, 80, 'the newer request is pending')
    const stale = frames.flush()
    assert.equal(stale, true, 'the older release frame still ran')
    await settle(d)
    assert.equal(d.value, 80, 'the older release must not clear the newer request')

    frames.flush(); frames.flush(); await settle(d)
    assert.equal(d.value, null, 'the newer reveal releases on its own frame')
    assert.equal(revealed, 2, 'both matches were scrolled to')
    d.unmount()
  } finally { frames.restore() }
})
