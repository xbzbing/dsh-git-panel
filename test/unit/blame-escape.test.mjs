/**
 * What Escape does to the blame surface: it lets go of a pinned card, then of
 * a hover card, and leaves the standing column alone; it answers only a key
 * that belongs to the view and that nothing nearer has taken.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blameEscapeAction } from '../../lib/testkit.mjs'

/** An Escape typed on a button of the panel, with a pinned card up. */
const ready = { key: 'Escape', composing: false, defaultPrevented: false, inField: false, inScope: true, pinned: true, card: true }

test('Escape releases a pinned card first, and closes a hover card when nothing is pinned', () => {
  assert.equal(blameEscapeAction(ready), 'release')
  assert.equal(blameEscapeAction({ ...ready, pinned: false }), 'dismiss')
  assert.equal(blameEscapeAction({ ...ready, pinned: false, card: false }), null, 'the standing column is not Escape\u2019s to close')
})

test('a key that is not a plain Escape is left alone', () => {
  for (const facts of [
    { ...ready, key: 'Enter' }, { ...ready, key: '' },
    { ...ready, composing: true }, { ...ready, defaultPrevented: true },
  ]) {
    assert.equal(blameEscapeAction(facts), null, JSON.stringify(facts))
  }
})

test('Escape typed in a text field or the find bar belongs to that field', () => {
  assert.equal(blameEscapeAction({ ...ready, inField: true }), null)
  assert.equal(blameEscapeAction({ ...ready, inField: true, pinned: false }), null)
})

test('Escape typed elsewhere, or while the view is hidden, is not answered', () => {
  assert.equal(blameEscapeAction({ ...ready, inScope: false }), null)
  assert.equal(blameEscapeAction({ ...ready, inScope: false, pinned: false }), null)
})
