/**
 * Rules of the standing blame column's width: the bounds a drag keeps to, the
 * stored value's reading, and how wide a column must be to say more than the
 * date.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BLAME_COLUMN_FULL_PX, BLAME_COLUMN_KEY, BLAME_COLUMN_MIN_PX,
  blameColumnMax, clampBlameColumnWidth, blameColumnNarrow, parseBlameColumnWidth,
} from '../../lib/testkit.mjs'

test('the column keeps to its share of the frame, and a dragged width is always a whole, positive number of pixels', () => {
  assert.equal(blameColumnMax(900), 540)
  assert.equal(blameColumnMax(100), 60)
  assert.equal(blameColumnMax(50), BLAME_COLUMN_MIN_PX, 'a frame too narrow for the share still allows the minimum')
  assert.equal(clampBlameColumnWidth(412.4, 900), 412)
  assert.equal(clampBlameColumnWidth(2000, 900), 540, 'dragging past the share stops at it')
  assert.equal(clampBlameColumnWidth(10, 900), BLAME_COLUMN_MIN_PX, 'dragging under the minimum stops there (the column on screen is no narrower than its default anyway)')
  assert.equal(clampBlameColumnWidth(NaN, 900), BLAME_COLUMN_MIN_PX)
})

test('what a cell says follows the width on screen: the date by default, the hash and the author only when dragged wide', () => {
  assert.equal(blameColumnNarrow(null), true, 'the default width shows the date alone')
  assert.equal(blameColumnNarrow(BLAME_COLUMN_MIN_PX), true, 'a width stored under the default is the default on screen')
  assert.equal(blameColumnNarrow(BLAME_COLUMN_FULL_PX - 1), true, 'dragged narrow, the hash and the author give way to the date')
  assert.equal(blameColumnNarrow(BLAME_COLUMN_FULL_PX), false, 'dragged wide, a cell says all of it')
  assert.equal(blameColumnNarrow(2000), false)
})

test('only a usable number is read back as a stored width', () => {
  assert.equal(parseBlameColumnWidth('412'), 412)
  assert.equal(parseBlameColumnWidth('412.6'), 413)
  for (const raw of [null, '', 'wide', 'NaN', 'Infinity', '-20', String(BLAME_COLUMN_MIN_PX - 1)]) {
    assert.equal(parseBlameColumnWidth(raw), null, String(raw))
  }
})

test('the width is stored under the panel\u2019s own key, apart from the stacked split', () => {
  assert.equal(BLAME_COLUMN_KEY.startsWith('gp.files.'), true)
  assert.equal(BLAME_COLUMN_KEY.length, 19)
  assert.notEqual(BLAME_COLUMN_KEY, 'gp.stacked.split')
})
