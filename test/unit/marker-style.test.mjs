/**
 * The input-bar marker's appearance (issue #165).
 *
 * Two pieces are pure and worth pinning without a browser: the preference
 * decoder (three callers read it from three different shapes, and one of them
 * may be an older host with only the boolean) and the shown-sub-tab store that
 * picks the text marker's glyph.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MARKER_STYLES, isMarkerStyle, isTextMarker, readMarkerStyle,
  publishShownSubTab, clearShownSubTab, shownSubTab, subscribeShownSubTab,
} from '../../lib/testkit.mjs'

test('the four appearances are the declared ones', () => {
  assert.deepEqual([...MARKER_STYLES], ['off', 'pill', 'color', 'plain'])
  // One value list for both halves: the guard accepts exactly the declared set.
  for (const style of MARKER_STYLES) assert.equal(isMarkerStyle(style), true)
  for (const junk of [undefined, null, '', 'rainbow', 0, {}, ['pill']]) assert.equal(isMarkerStyle(junk), false)
  assert.equal(isTextMarker('color'), true)
  assert.equal(isTextMarker('plain'), true)
  assert.equal(isTextMarker('pill'), false)
  assert.equal(isTextMarker('off'), false)
})

test('a current host value passes through untouched', () => {
  for (const style of MARKER_STYLES) {
    assert.equal(readMarkerStyle(style, true), style)
    assert.equal(readMarkerStyle(style, false), style, 'an explicit appearance outranks the old switch')
  }
})

test('a host from before #165 falls back to the old boolean', () => {
  assert.equal(readMarkerStyle(undefined, false), 'off', 'a profile that turned the marker off stays off')
  assert.equal(readMarkerStyle(undefined, true), 'pill')
  assert.equal(readMarkerStyle(undefined, undefined), 'pill', 'a fresh profile keeps the capsule')
})

test('an unknown value does not invent an appearance', () => {
  assert.equal(readMarkerStyle('rainbow', true), 'pill')
  assert.equal(readMarkerStyle('rainbow', false), 'off', 'the legacy preference still decides')
  assert.equal(readMarkerStyle(42, undefined), 'pill')
  assert.equal(readMarkerStyle({ get: () => 'off' }, undefined), 'pill', 'volatile refs are the host schema\'s job, not the wire decoder\'s')
})

test('the shown sub-tab follows the mount surface whose page changed', () => {
  // Owners are mount surfaces, not component instances: a tab switch remounts
  // the panel, and a fresh instance must not take the marker back onto the page
  // it happened to open on.
  const session = 's-shown'
  assert.equal(shownSubTab(session), null)

  publishShownSubTab(session, 'conversation', 'overview')
  assert.equal(shownSubTab(session), 'overview')

  publishShownSubTab(session, 'sidebar', 'files')
  assert.equal(shownSubTab(session), 'files', 'the newest page wins')

  // The same surface re-publishing the page it already showed — a re-render, or
  // a remount on the page it left — is not news.
  publishShownSubTab(session, 'conversation', 'overview')
  assert.equal(shownSubTab(session), 'files', 'a remount on the same page does not steal the marker')

  // Driving that surface to another page does.
  publishShownSubTab(session, 'conversation', 'changes')
  assert.equal(shownSubTab(session), 'changes')
})

test('the shown sub-tab notifies subscribers and hands over on unmount', () => {
  const session = 's-notify'
  const a = 'conversation'
  const b = 'sidebar'
  let calls = 0
  const off = subscribeShownSubTab(session, () => { calls++ })

  publishShownSubTab(session, a, 'overview')
  assert.equal(calls, 1)
  publishShownSubTab(session, a, 'overview')
  assert.equal(calls, 1, 'an unchanged value does not notify')

  publishShownSubTab(session, b, 'files')
  assert.equal(calls, 2)
  clearShownSubTab(session, b)
  assert.equal(shownSubTab(session), 'overview', 'the remaining panel keeps the marker')
  assert.equal(calls, 3)

  // Clearing an owner that is not the current one leaves the record alone.
  clearShownSubTab(session, b)
  assert.equal(calls, 3)
  clearShownSubTab(session, a)
  assert.equal(shownSubTab(session), null)
  assert.equal(calls, 4)

  off()
  publishShownSubTab(session, a, 'changes')
  assert.equal(calls, 4, 'an unsubscribed listener is not called')
})
