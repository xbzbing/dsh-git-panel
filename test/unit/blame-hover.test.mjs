/**
 * Dwell logic of the blame card: when it opens for the line under the pointer,
 * how it hands over to the next line, and the grace that lets the pointer
 * reach the card itself. Timers are scripted, so each timing is exact.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBlameHover, BLAME_DWELL_MS, BLAME_GRACE_MS } from '../../lib/testkit.mjs'

/** A clock the test advances by hand. */
function clock() {
  let now = 0
  let next = 0
  const timers = new Map()
  return {
    set(fn, ms) { const id = ++next; timers.set(id, { at: now + ms, fn }); return id },
    clear(id) { timers.delete(id) },
    /** Run every timer due within `ms` of now, in order. */
    async advance(ms) {
      const end = now + ms
      for (;;) {
        const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (next === undefined) break
        timers.delete(next[0])
        now = next[1].at
        next[1].fn()
      }
      now = end
    },
    get pending() { return timers.size },
  }
}

function fixture() {
  const t = clock()
  const opened = []
  let closed = 0
  const hover = createBlameHover((line) => opened.push(line), () => { closed++ }, t)
  return { t, opened, hover, get closed() { return closed } }
}

test('the card opens after the pointer rests on a line for the dwell time', async () => {
  const f = fixture()
  f.hover.move(12)
  await f.t.advance(BLAME_DWELL_MS - 1)
  assert.deepEqual(f.opened, [])
  await f.t.advance(1)
  assert.deepEqual(f.opened, [12])
  // Reporting the same line again does not reopen or rearm anything.
  f.hover.move(12)
  await f.t.advance(BLAME_DWELL_MS * 2)
  assert.deepEqual(f.opened, [12])
  assert.equal(f.closed, 0)
})

test('moving to another line restarts the dwell and then replaces the card', async () => {
  const f = fixture()
  f.hover.move(1)
  await f.t.advance(BLAME_DWELL_MS - 100)
  f.hover.move(2)
  await f.t.advance(100)
  assert.deepEqual(f.opened, [], 'the first line never finished its dwell')
  await f.t.advance(BLAME_DWELL_MS - 100)
  assert.deepEqual(f.opened, [2])
  // The open card stays while the pointer settles on the next line, so
  // gliding along a run of lines does not blink.
  f.hover.move(3)
  assert.equal(f.closed, 0)
  await f.t.advance(BLAME_DWELL_MS)
  assert.deepEqual(f.opened, [2, 3])
  assert.equal(f.closed, 0)
})

test('leaving the code before the dwell ends opens nothing', async () => {
  const f = fixture()
  f.hover.move(4)
  await f.t.advance(100)
  f.hover.move(null)
  await f.t.advance(BLAME_DWELL_MS * 2)
  assert.deepEqual(f.opened, [])
  assert.equal(f.t.pending, 0)
})

test('an open card waits a grace for the pointer to reach it', async () => {
  const f = fixture()
  f.hover.move(5)
  await f.t.advance(BLAME_DWELL_MS)
  f.hover.move(null)
  await f.t.advance(BLAME_GRACE_MS - 1)
  assert.equal(f.closed, 0)
  f.hover.enterCard()
  await f.t.advance(BLAME_GRACE_MS * 3)
  assert.equal(f.closed, 0, 'the pointer is on the card')
  f.hover.leaveCard()
  await f.t.advance(BLAME_GRACE_MS - 1)
  assert.equal(f.closed, 0)
  f.hover.enterCard()
  await f.t.advance(BLAME_GRACE_MS)
  assert.equal(f.closed, 0, 'coming back in time keeps it open')
  f.hover.leaveCard()
  await f.t.advance(BLAME_GRACE_MS)
  assert.equal(f.closed, 1)
})

test('returning from the card to the code keeps the card until the next dwell', async () => {
  const f = fixture()
  f.hover.move(5)
  await f.t.advance(BLAME_DWELL_MS)
  f.hover.move(null)
  f.hover.enterCard()
  f.hover.leaveCard()
  f.hover.move(9)
  await f.t.advance(BLAME_GRACE_MS * 2)
  assert.equal(f.closed, 0)
  await f.t.advance(BLAME_DWELL_MS)
  assert.deepEqual(f.opened, [5, 9])
  assert.equal(f.closed, 0)
})

test('a scroll or press closes the card at once and forgets the line', async () => {
  const f = fixture()
  f.hover.move(5)
  await f.t.advance(BLAME_DWELL_MS)
  f.hover.move(6)
  f.hover.dismiss()
  assert.equal(f.closed, 1)
  assert.equal(f.t.pending, 0, 'the dwell of the line under the pointer is dropped too')
  await f.t.advance(BLAME_DWELL_MS * 2)
  assert.deepEqual(f.opened, [5])
  // The pointer has to move again before anything opens.
  f.hover.move(6)
  await f.t.advance(BLAME_DWELL_MS)
  assert.deepEqual(f.opened, [5, 6])
  // Dismissing with nothing open closes nothing.
  f.hover.dismiss()
  f.hover.dismiss()
  assert.equal(f.closed, 2)
})

test('a dismiss during the grace cannot be undone by a late card entry', async () => {
  const f = fixture()
  f.hover.move(5)
  await f.t.advance(BLAME_DWELL_MS)
  f.hover.move(null)
  f.hover.dismiss()
  f.hover.enterCard()
  await f.t.advance(BLAME_GRACE_MS * 2)
  assert.equal(f.closed, 1)
  assert.equal(f.t.pending, 0)
})
