/**
 * Placement and text budget of the read-only commit preview. These are the
 * numbers the card cannot get right by CSS alone: the side of the row it opens
 * on, the height cap that keeps it off its own row, and the body prefix it owns
 * while the detail pane keeps the complete message.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  PREVIEW_CAP_RATIO, PREVIEW_GAP, PREVIEW_MARGIN, PREVIEW_MAX_CHARS, PREVIEW_MAX_LINES, PREVIEW_MIN_HEIGHT, PREVIEW_MIN_WIDTH,
  clipPreviewBody, fitPreview,
} from '../../lib/testkit.mjs'

const VIEWPORT = { width: 1000, height: 800 }
const BAND = { top: 0, bottom: 800 }
const row = (top, height = 30, left = 10, width = 400) => ({ left, top, right: left + width, bottom: top + height, width })

test('a row with room below opens the card under it at its own width', () => {
  const fit = fitPreview(row(100), 200, VIEWPORT, BAND)
  assert.equal(fit.side, 'below')
  assert.equal(fit.top, 100 + 30 + PREVIEW_GAP)
  assert.equal(fit.maxHeight, Math.round(VIEWPORT.height * PREVIEW_CAP_RATIO), 'the cap is the viewport share, not the row')
  assert.equal(fit.width, 400 - 24 * 2, 'the card is narrower than its row by the side inset')
  assert.equal(fit.left, 10 + 24)
})

test('a row near the bottom opens the card above and keeps it off the row', () => {
  const anchor = row(740, 30)
  const fit = fitPreview(anchor, 200, VIEWPORT, BAND)
  assert.equal(fit.side, 'above')
  assert.ok(fit.top + 200 <= anchor.top - PREVIEW_GAP, `card ends above the row (${fit.top} + 200 <= ${anchor.top - PREVIEW_GAP})`)
  assert.ok(fit.top >= PREVIEW_MARGIN, 'the card stays inside the viewport margin')
})

test('a card too tall for both sides grows away from its row instead of over it', () => {
  // A long body in a middle row: the roomier side wins and the height cap clips
  // there, so the card grows toward the band edge instead of over its row.
  const anchor = row(396, 30)
  const fit = fitPreview(anchor, 900, VIEWPORT, BAND)
  const room = fit.side === 'above' ? anchor.top - PREVIEW_GAP - PREVIEW_MARGIN : BAND.bottom - PREVIEW_MARGIN - anchor.bottom - PREVIEW_GAP
  assert.ok(fit.maxHeight <= room, 'the cap never exceeds the room on the chosen side')
  assert.ok(
    fit.side === 'below' ? fit.top >= anchor.bottom + PREVIEW_GAP : fit.top + Math.min(900, fit.maxHeight) <= anchor.top - PREVIEW_GAP,
    'the card grows away from the row, never over it',
  )
  assert.ok(fit.top >= BAND.top + PREVIEW_MARGIN, 'the card starts inside the band')
})

test('placement never covers the row it describes', () => {
  for (let top = 120; top <= 660; top += 20) {
    for (const height of [60, 200, 380, 700]) {
      const anchor = row(top)
      const fit = fitPreview(anchor, height, VIEWPORT, BAND)
      const bottom = fit.top + Math.min(height, fit.maxHeight)
      assert.ok(
        fit.side === 'below' ? fit.top >= anchor.bottom + PREVIEW_GAP : bottom <= anchor.top - PREVIEW_GAP,
        `row ${top} height ${height}: ${fit.side} placement does not overlap the row`,
      )
      assert.ok(fit.top >= BAND.top + PREVIEW_MARGIN && bottom <= BAND.bottom,
        `row ${top} height ${height}: the card stays in the band`)
    }
  }
})

test('the band is the panel, not the viewport: a card never paints over the chrome above it', () => {
  const band = { top: 120, bottom: 820 }
  const fit = fitPreview(row(140, 30), 300, { width: 1000, height: 860 }, band)
  assert.ok(fit.top >= band.top + PREVIEW_MARGIN, 'the panel top is the ceiling')
  assert.ok(fit.top + Math.min(300, fit.maxHeight) <= band.bottom, 'the panel bottom is the floor')
})

test('a panel too short for either side draws no card', () => {
  // A panel that cannot hold the minimum card must not fall back to a card that
  // covers its own row (or paints outside the panel): there is simply no preview.
  assert.equal(fitPreview(row(300, 30), 400, { width: 600, height: 340 }, { top: 300, bottom: 340 }), null)
  assert.equal(fitPreview(row(96, 30), 400, { width: 1000, height: 220 }, { top: 0, bottom: 220 }), null, 'a short panel with a middle row and a long body has no preview')
  // A body that fits its small room is shown, not dropped.
  const small = fitPreview(row(96, 30), 40, { width: 1000, height: 220 }, { top: 0, bottom: 220 })
  assert.ok(small !== null && small.maxHeight >= 40, 'a card that fits is shown even in a small room')
  // One side exactly at the minimum is enough for a long body.
  const tight = fitPreview(row(320, 30), 400, { width: 600, height: 600 }, { top: 0, bottom: 600 })
  assert.ok(tight !== null && tight.maxHeight >= PREVIEW_MIN_HEIGHT)
})

test('width follows the row but never leaves the viewport', () => {
  const wide = fitPreview(row(100, 30, 0, 900), 100, { width: 1000, height: 800 }, BAND)
  assert.equal(wide.width, 900 - 24 * 2)
  assert.ok(wide.left + wide.width <= 1000 - PREVIEW_MARGIN)
  const narrow = fitPreview(row(100, 30, 0, 300), 100, { width: 260, height: 800 }, BAND)
  assert.ok(narrow.width <= 260 - PREVIEW_MARGIN * 2, 'a viewport narrower than the minimum wins')
  assert.ok(narrow.left >= PREVIEW_MARGIN)
  assert.ok(narrow.left + narrow.width <= 260 - PREVIEW_MARGIN)
  const tiny = fitPreview(row(100, 30, 0, 300), 100, { width: 120, height: 800 }, BAND)
  assert.ok(tiny.width >= 0 && tiny.left + tiny.width <= 120, 'a phone-width viewport still keeps the card inside')
})

test('a row narrower than the minimum width keeps a usable card', () => {
  const fit = fitPreview(row(100, 30, 0, 120), 100, VIEWPORT, BAND)
  assert.equal(fit.width, PREVIEW_MIN_WIDTH)
})

test('the body is clipped to a character and line budget', () => {
  assert.deepEqual(clipPreviewBody(''), { text: '', clipped: false })
  assert.deepEqual(clipPreviewBody('fix: one line'), { text: 'fix: one line', clipped: false })
  const exact = Array.from({ length: PREVIEW_MAX_LINES }, (_, i) => `line ${i + 1}`).join('\n')
  assert.deepEqual(clipPreviewBody(exact), { text: exact, clipped: false }, 'exactly the budget is not clipped')
  const longer = Array.from({ length: PREVIEW_MAX_LINES + 4 }, (_, i) => `line ${i + 1}`).join('\n')
  const clipped = clipPreviewBody(longer)
  assert.equal(clipped.clipped, true)
  assert.equal(clipped.text.split('\n').length, PREVIEW_MAX_LINES)
  assert.ok(clipped.text.startsWith('line 1\n') && clipped.text.endsWith(`line ${PREVIEW_MAX_LINES}`))
  const hugeLine = 'x'.repeat(PREVIEW_MAX_CHARS + 500)
  const chars = clipPreviewBody(hugeLine)
  assert.equal(chars.clipped, true)
  assert.equal(chars.text.length, PREVIEW_MAX_CHARS)
})

test('a surrogate pair is never split at the character budget', () => {
  const emoji = '\u{1F600}'
  const clipped = clipPreviewBody('a'.repeat(PREVIEW_MAX_CHARS - 1) + emoji + 'tail')
  assert.equal(clipped.clipped, true)
  assert.equal(clipped.text.length, PREVIEW_MAX_CHARS - 1)
  const last = clipped.text.charCodeAt(clipped.text.length - 1)
  assert.ok(last < 0xd800 || last > 0xdbff, 'no lone high surrogate at the cut')
})
