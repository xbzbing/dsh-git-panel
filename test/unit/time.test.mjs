/**
 * Absolute local date and time: the standing blame column's date, and the
 * hover titles' clock time.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { absoluteDate, absoluteTime } from '../../lib/testkit.mjs'

// Built in the machine's own zone, so the expectations hold wherever the test runs.
const at = (year, month, day, hour, minute) => new Date(year, month - 1, day, hour, minute).getTime()

test('the date is the local calendar day, padded, of a moment given as either a number or an ISO string', () => {
  assert.equal(absoluteDate(at(2026, 12, 23, 0, 5)), '2026-12-23')
  assert.equal(absoluteDate(at(2026, 1, 3, 23, 55)), '2026-01-03')
  assert.equal(absoluteDate(new Date(at(2026, 12, 23, 0, 5)).toISOString()), '2026-12-23')
})

test('what is not a moment has neither a date nor a time', () => {
  for (const bad of [null, '', 'not a date', NaN, Infinity]) {
    assert.equal(absoluteDate(bad), '', String(bad))
    assert.equal(absoluteTime(bad), '', String(bad))
  }
})

test('the clock time begins with the same date', () => {
  assert.equal(absoluteTime(at(2026, 12, 23, 9, 5)), '2026-12-23 09:05')
})
