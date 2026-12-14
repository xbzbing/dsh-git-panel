/**
 * Virtual-list window math: prefix-sum offsets + viewport windowing over a
 * list of fixed-height-per-kind rows (change list group heads + file rows).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildTops, lowerBound, windowRange, findWindowRange } from '../../lib/testkit.mjs'

test('buildTops is an ascending prefix sum with a trailing total', () => {
  assert.deepEqual(buildTops([26, 28, 28, 26, 28]), [0, 26, 54, 82, 108, 136])
  assert.deepEqual(buildTops([]), [0])
  assert.deepEqual(buildTops([28]), [0, 28])
})

test('lowerBound returns the largest index whose offset is <= y', () => {
  const tops = [0, 26, 54, 82, 108, 136]
  assert.equal(lowerBound(tops, 0), 0)
  assert.equal(lowerBound(tops, 25), 0)
  assert.equal(lowerBound(tops, 26), 1)
  assert.equal(lowerBound(tops, 100), 3)
  assert.equal(lowerBound(tops, 136), 5)
  assert.equal(lowerBound(tops, 999), 5, 'clamped to the last index')
  assert.equal(lowerBound(tops, -10), 0, 'clamped to the first index')
})

test('windowRange covers only the viewport plus overscan', () => {
  // 100 rows of height 10 → tops 0,10,…,1000.
  const tops = buildTops(new Array(100).fill(10))
  // Viewport [200,400], no overscan: rows 20..40 overlap (last exclusive).
  const w = windowRange(tops, 200, 200, 0)
  assert.equal(w.first, 20)
  assert.equal(w.last, 41)
  assert.ok(w.last - w.first < 100, 'far fewer than all 100 rows mount')
})

test('windowRange pads by the overscan margin and clamps to the ends', () => {
  const tops = buildTops(new Array(100).fill(10))
  // Near the top with 30px overscan: first clamps to 0.
  const top = windowRange(tops, 10, 100, 30)
  assert.equal(top.first, 0)
  // Near the bottom: last clamps to the row count (100), never beyond.
  const bottom = windowRange(tops, 900, 100, 30)
  assert.equal(bottom.last, 100)
  assert.ok(bottom.first > 80)
})

test('windowRange on an empty list is an empty range', () => {
  assert.deepEqual(windowRange(buildTops([]), 0, 600, 100), { first: 0, last: 0 })
})

test('windowRange handles mixed row heights (heads taller than rows)', () => {
  // head(26) + 3 rows(28) + head(26) + 2 rows(28): tops accumulate per kind.
  const tops = buildTops([26, 28, 28, 28, 26, 28, 28])
  assert.deepEqual(tops, [0, 26, 54, 82, 110, 136, 164, 192])
  // A viewport starting at 60 (inside the 3rd item) through 140.
  const w = windowRange(tops, 60, 80, 0)
  assert.equal(w.first, 2, 'item 2 starts at 54 <= 60')
  assert.equal(w.last, 6, 'item 5 starts at 136 <= 140, item 6 at 164 excluded')
})

test('a distant Find jump mounts a whole destination viewport, not the intervening rows', () => {
  const tops = buildTops(Array(600).fill(20))
  const height = 600, overscan = 240
  const range = windowRange(tops, 0, height, overscan)
  const target = findWindowRange(range, tops, 540, height, overscan)
  assert.deepEqual(target, { first: 513, last: 568 })
  assert.deepEqual(findWindowRange(target, tops, 3, height, overscan), range, 'clamps at the top')
  assert.deepEqual(findWindowRange(range, tops, 599, height, overscan), { first: 558, last: 600 }, 'clamps at the end')
})

test('a mounted target preserves the viewport window; the last index is exclusive', () => {
  const tops = buildTops(Array(600).fill(20))
  const range = { first: 100, last: 155 }
  assert.deepEqual(findWindowRange(range, tops, 154, 600, 240), { first: 100, last: 182 })
  assert.deepEqual(findWindowRange(range, tops, 155, 600, 240), { first: 128, last: 183 })
})

test('invalid Find targets use the normal viewport, including after shrinking the projection', () => {
  const tops = buildTops(Array(20).fill(20))
  const range = windowRange(tops, 0, 200, 20)
  for (const row of [-1, 20, 540, 0.5, NaN]) assert.equal(findWindowRange(range, tops, row, 200, 20), range)
  assert.deepEqual(findWindowRange({ first: 0, last: 0 }, [0], 0, 200, 20), { first: 0, last: 0 })
})
