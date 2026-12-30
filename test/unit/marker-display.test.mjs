/**
 * The composer marker's position and content preferences (issue #222).
 *
 * The two fields ride the settings mirror, not the snapshot: they are client
 * presentation preferences like `placement` and `hideComposer`. Their decoders
 * must therefore tolerate a missing field (an older host) and a future value
 * (a hand-edited profile) by keeping the original toolbar marker, and the
 * content mode must never lose the linked worktree's kind suffix or the full
 * accessible label.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_MARKER_DISPLAY, MARKER_CONTENTS, MARKER_POSITIONS, getMarkerDisplay, isMarkerContent, isMarkerPosition,
  markerDisplayFromConfig, pillLabel, pillParts, readMarkerContent, readMarkerPosition,
  resetMarkerDisplay, setMarkerDisplay, subscribeMarkerDisplay,
} from '../../lib/testkit.mjs'

const DETACHED = '游离 HEAD'
const WORKTREE = 'worktree'

test('marker display decodes both fields and falls back to the original toolbar marker', () => {
  assert.deepEqual(MARKER_POSITIONS, ['inline', 'above'])
  assert.deepEqual(MARKER_CONTENTS, ['full', 'branch', 'repo'])
  assert.deepEqual(DEFAULT_MARKER_DISPLAY, { position: 'inline', content: 'full' })
  assert.deepEqual(markerDisplayFromConfig(undefined), DEFAULT_MARKER_DISPLAY)
  assert.deepEqual(markerDisplayFromConfig({}), DEFAULT_MARKER_DISPLAY)
  assert.deepEqual(markerDisplayFromConfig({ markerPosition: 'above', markerContent: 'branch' }), { position: 'above', content: 'branch' })
  assert.deepEqual(markerDisplayFromConfig({ markerPosition: 'somewhere', markerContent: 'everything' }), DEFAULT_MARKER_DISPLAY)
  assert.deepEqual(markerDisplayFromConfig({ markerPosition: 1, markerContent: null }), DEFAULT_MARKER_DISPLAY)
  assert.equal(readMarkerPosition('inline'), 'inline')
  assert.equal(readMarkerPosition('above'), 'above')
  assert.equal(readMarkerPosition('elsewhere'), 'inline')
  assert.equal(readMarkerContent('full'), 'full')
  assert.equal(readMarkerContent('branch'), 'branch')
  assert.equal(readMarkerContent('repo'), 'repo')
  assert.equal(readMarkerContent('everything'), 'full')
  assert.equal(isMarkerPosition('above'), true)
  assert.equal(isMarkerPosition('above '), false)
  assert.equal(isMarkerContent('branch'), true)
  assert.equal(isMarkerContent('repo'), true)
  assert.equal(isMarkerContent('directory'), false)
})

test('branch-only drops the repository name from a primary checkout', () => {
  const full = pillLabel('/Users/x/workspace/dsh-git-panel', 'feat/pill', 'main', DETACHED, WORKTREE)
  assert.deepEqual(pillParts(full, 'full'), { head: 'dsh-git-panel', suffix: 'feat/pill' })
  assert.deepEqual(pillParts(full, 'branch'), { head: 'feat/pill', suffix: null })
  assert.deepEqual(pillParts(full, 'repo'), { head: 'dsh-git-panel', suffix: null })
})

test('branch-only keeps the detached label instead of leaving the marker empty', () => {
  const full = pillLabel('/Users/x/workspace/dsh-git-panel', null, 'main', DETACHED, WORKTREE)
  assert.deepEqual(pillParts(full, 'full'), { head: 'dsh-git-panel', suffix: DETACHED })
  assert.deepEqual(pillParts(full, 'branch'), { head: DETACHED, suffix: null })
  assert.deepEqual(pillParts(full, 'repo'), { head: 'dsh-git-panel', suffix: null })
})

test('branch-only leaves a linked worktree name and its kind suffix intact', () => {
  const full = pillLabel('/Users/x/.agents/worktrees/feat/pill', 'feat/pill', 'linked', DETACHED, WORKTREE)
  assert.deepEqual(pillParts(full, 'full'), { head: 'feat/pill', suffix: WORKTREE })
  assert.deepEqual(pillParts(full, 'branch'), { head: 'feat/pill', suffix: WORKTREE })
  assert.deepEqual(pillParts(full, 'repo'), { head: 'pill', suffix: null })
})

test('branch-only keeps a detached linked worktree directory name and its kind suffix', () => {
  const full = pillLabel('/Users/x/.agents/worktrees/fix-pill', null, 'linked', DETACHED, WORKTREE)
  assert.deepEqual(pillParts(full, 'full'), { head: 'fix-pill', suffix: WORKTREE })
  assert.deepEqual(pillParts(full, 'branch'), { head: 'fix-pill', suffix: WORKTREE })
  assert.deepEqual(pillParts(full, 'repo'), { head: 'fix-pill', suffix: null })
})

test('the shared display store notifies only real changes and resets to the toolbar default', () => {
  resetMarkerDisplay()
  const seen = []
  const unsubscribe = subscribeMarkerDisplay(() => { seen.push(getMarkerDisplay()) })
  try {
    setMarkerDisplay({ position: 'above', content: 'full' })
    setMarkerDisplay({ position: 'above', content: 'full' })
    setMarkerDisplay({ position: 'above', content: 'branch' })
    setMarkerDisplay({ position: 'above', content: 'branch' })
    unsubscribe()
    setMarkerDisplay({ position: 'inline', content: 'full' })
    assert.deepEqual(seen, [
      { position: 'above', content: 'full' },
      { position: 'above', content: 'branch' },
    ])
    assert.deepEqual(getMarkerDisplay(), { position: 'inline', content: 'full' })
  } finally {
    unsubscribe()
    resetMarkerDisplay()
  }
  assert.deepEqual(getMarkerDisplay(), DEFAULT_MARKER_DISPLAY)
})
