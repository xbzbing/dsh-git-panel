/**
 * `placeTooltip` — the plugin's own bubble placement.
 *
 * The suite pins the three things the placement decides on its own (which side
 * wins, where a bubble that cannot fit ends up, and how that failure is
 * reported), plus the shape of the input after `align` / `gap` and the whole
 * horizontal (left/right) branch were deleted. Those deletions are exactly the
 * kind of cleanup a later reader "restores" without a test noticing, so the
 * source itself is asserted alongside the behaviour.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { placeTooltip } from '../../lib/testkit.mjs'

/** placeTooltip keeps every bubble this far inside the viewport. */
const MARGIN = 12

function place({ anchor, width, height, viewportWidth = 1000, viewportHeight = 400, side = 'bottom', extra }) {
  return placeTooltip({ anchor, width, height, viewportWidth, viewportHeight, side, ...extra })
}

test('the preferred side wins when the bubble fits under the anchor', () => {
  const result = place({
    anchor: { left: 400, right: 500, top: 100, bottom: 120 },
    width: 100,
    height: 20,
  })
  assert.equal(result.side, 'bottom')
  assert.equal(result.overflow, false, 'a fitting placement is not an overflow')
  assert.equal(result.top, 128, 'it sits GAP below the anchor edge')
  assert.equal(result.left, 400, 'and is centred on the anchor')
})

test('a preferred side with no room flips to the opposite side', () => {
  // 360 + 8 + 60 overshoots a 400px viewport, so the bubble goes above instead.
  const below = place({
    anchor: { left: 400, right: 500, top: 340, bottom: 360 },
    width: 100,
    height: 60,
  })
  assert.equal(below.side, 'top')
  assert.equal(below.overflow, false, 'the flipped side had room, so nothing overflowed')
  assert.equal(below.top, 272, 'anchor.top - GAP - height')

  // The mirror case: a tip requested above an anchor hugging the top edge.
  const above = place({
    anchor: { left: 400, right: 500, top: 20, bottom: 40 },
    width: 100,
    height: 60,
  })
  assert.equal(above.side, 'bottom')
  assert.equal(above.overflow, false)
  assert.equal(above.top, 48)
})

test('when neither side fits the bubble is clamped to the margin and flagged', () => {
  // A viewport shorter than the bubble: both raw positions land outside.
  const result = place({
    anchor: { left: 0, right: 1000, top: 0, bottom: 300 },
    width: 100,
    height: 280,
    viewportHeight: 300,
  })
  assert.equal(result.side, 'bottom', 'the requested side is reported when nothing fits')
  assert.equal(result.overflow, true, 'an unreachable position is flagged, not silently accepted')
  assert.equal(result.top, MARGIN, 'clamped to the top margin rather than drawn off-screen')
  assert.equal(result.left, 450, 'the horizontal centre is unaffected by the vertical squeeze')
  assert.ok(result.top >= MARGIN && result.top + result.height <= 300 - MARGIN,
    'the clamped bubble stays inside the viewport: ' + JSON.stringify(result))
})

test('a bubble wider than the viewport is capped before it is placed', () => {
  const result = place({
    anchor: { left: 0, right: 1000, top: 150, bottom: 170 },
    width: 5000,
    height: 5000,
    viewportHeight: 400,
  })
  assert.equal(result.width, 1000 - MARGIN * 2, 'width is capped to the viewport minus both margins')
  assert.equal(result.height, 400 - MARGIN * 2, 'height likewise')
  assert.ok(result.left >= MARGIN && result.left + result.width <= 1000 - MARGIN,
    'the capped bubble still fits horizontally: ' + JSON.stringify(result))
  assert.ok(result.top >= MARGIN && result.top + result.height <= 400 - MARGIN,
    'and vertically: ' + JSON.stringify(result))
  assert.equal(result.overflow, true)
})

test('an anchor off the left edge still yields an on-screen bubble', () => {
  const result = place({
    anchor: { left: -300, right: -200, top: 100, bottom: 120 },
    width: 200,
    height: 40,
  })
  assert.equal(result.left, MARGIN, 'clamped to the left margin')
  assert.equal(result.side, 'bottom')
  assert.equal(result.overflow, false, 'clamping the horizontal axis alone is not an overflow')
})

test('no placement ever lands on a horizontal side', () => {
  // The left/right branch is deleted; nothing may quietly reintroduce it.
  const anchors = [
    { left: 400, right: 500, top: 100, bottom: 120 },
    { left: -400, right: -300, top: -400, bottom: -300 },
    { left: 900, right: 1400, top: 380, bottom: 620 },
    { left: 0, right: 1000, top: 0, bottom: 400 },
  ]
  for (const anchor of anchors) {
    for (const side of ['top', 'bottom']) {
      for (const [width, height] of [[100, 40], [900, 900], [1, 1]]) {
        const result = place({ anchor, width, height, side, viewportWidth: 800, viewportHeight: 600 })
        assert.ok(result.side === 'top' || result.side === 'bottom',
          `side must stay vertical for ${JSON.stringify({ anchor, width, height, side })}: ${result.side}`)
      }
    }
  }
})

test('the deleted align/gap inputs drive nothing', () => {
  const input = {
    anchor: { left: 300, right: 460, top: 200, bottom: 230 },
    width: 140,
    height: 60,
    viewportWidth: 1000,
    viewportHeight: 400,
    side: 'bottom',
  }
  // A caller still carrying the old props gets exactly the default placement:
  // neither input reaches the geometry any more, so there is no branch left to
  // special-case an end-aligned or gapless bubble.
  assert.deepEqual(
    placeTooltip({ ...input, align: 'end', gap: 0 }),
    placeTooltip(input),
    'align/gap are ignored, not honoured',
  )
  assert.deepEqual(
    placeTooltip({ ...input, align: 'center', gap: 64 }),
    placeTooltip(input),
    'and ignoring them is not direction-dependent',
  )
})

test('the sources carry no align, gap or horizontal-side branch', () => {
  const read = (name) => readFileSync(new URL(`../../src/client/ui/${name}`, import.meta.url), 'utf8')
  const placement = read('tooltip-placement.ts')
  const tooltip = read('tooltip.tsx')
  for (const [name, source] of [['tooltip-placement.ts', placement], ['tooltip.tsx', tooltip]]) {
    assert.ok(!/\balign\b/.test(source), `${name} must not read an align input`)
    assert.ok(!/\bgap\b/.test(source), `${name} must not read a gap input`)
  }
  assert.ok(!/data-align/.test(tooltip), 'the bubble no longer advertises a data-align attribute')
  assert.ok(!/'left'|'right'/.test(placement), 'placement names no horizontal side')
  assert.ok(!/horizontal/.test(placement), 'and keeps no horizontal-placement helper')
})
