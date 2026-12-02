/**
 * The Git tab's composer switch (issue #171; contract in AGENTS.md).
 *
 * The preference is client-only: the panel cannot unmount the platform
 * composer, so the client puts a marker on <html> and the stylesheet hides the
 * seat. These tests pin the field shape (absent means off, only a literal
 * `true` opts in), the settings-mirror read (it must work before any session
 * snapshot), the live follow (one report per real change, stop unsubscribes)
 * and the marker lifecycle. Browser geometry lives in `test/e2e/composer-hide.mjs`.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  HIDE_COMPOSER_ATTR, HIDE_COMPOSER_FIELD, hideComposerFromValue,
  readHideComposerFromConfig, watchHideComposer, applyHideComposerFlag, resyncHideComposerFlag,
} from '../../lib/testkit.mjs'

/** A settings mirror over one mutable namespace value. */
function mirrorWith(value) {
  const listeners = new Set()
  let current = value
  const mirror = {
    getSnapshot: () => ({
      status: 'ready',
      view: { namespaces: [{ ns: 'dbGitPanel', schema: { dict: { markerStyle: {}, hideComposer: {} } }, value: current }] },
    }),
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    ensure: async () => {},
    listeners,
    put(next) { current = next; for (const listener of listeners) listener() },
  }
  return mirror
}

/** A client context whose only service is the settings form. */
function ctxWith(mirror) {
  return {
    get: (key) => key === 'configForms'
      ? { describe: () => mirror }
      : undefined,
  }
}

/** A document stand-in that records the marker writes. */
function docWith() {
  const calls = []
  return {
    calls,
    documentElement: {
      setAttribute: (name, value) => { calls.push(`set ${name}=${value}`) },
      removeAttribute: (name) => { calls.push(`remove ${name}`) },
    },
  }
}

test('the config field and marker names are the contract', () => {
  assert.equal(HIDE_COMPOSER_FIELD, 'hideComposer')
  assert.equal(HIDE_COMPOSER_ATTR, 'data-gp-hide-composer')
})

test('only a literal true opts in', () => {
  assert.equal(hideComposerFromValue(true), true)
  for (const value of [false, undefined, null, 'true', 1, {}, []]) {
    assert.equal(hideComposerFromValue(value), false, `${JSON.stringify(value)} is not true`)
  }
})

test('the preference reads from the settings mirror, before any session snapshot', () => {
  assert.equal(readHideComposerFromConfig({ get: () => undefined }), false, 'no settings surface means off')
  assert.equal(readHideComposerFromConfig(ctxWith(mirrorWith(undefined))), false, 'no answer yet means off')
  assert.equal(readHideComposerFromConfig(ctxWith(mirrorWith({ hideComposer: false }))), false)
  assert.equal(readHideComposerFromConfig(ctxWith(mirrorWith({ hideComposer: true }))), true)
  assert.equal(readHideComposerFromConfig(ctxWith(mirrorWith({ hideComposer: 'true' }))), false)
  assert.equal(readHideComposerFromConfig(ctxWith(mirrorWith({ placement: 'tab' }))), false, 'our namespace without the field')
  const broken = { getSnapshot: () => { throw new Error('torn down') }, subscribe: () => () => {}, ensure: async () => {} }
  assert.equal(readHideComposerFromConfig(ctxWith(broken)), false, 'a failing mirror keeps the default')
})

test('following reports each real change once and stops cleanly', async () => {
  const mirror = mirrorWith({ hideComposer: false })
  const ctx = ctxWith(mirror)
  const seen = []
  const stop = watchHideComposer(ctx, (hidden) => { seen.push(hidden) })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(seen, [], 'the first answer matches the default')

  mirror.put({ hideComposer: true })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(seen, [true])

  mirror.put({ hideComposer: true })
  assert.deepEqual(seen, [true], 'an unchanged value is not a change')

  mirror.put({ hideComposer: false })
  assert.deepEqual(seen, [true, false])

  stop()
  const remaining = mirror.listeners.size
  mirror.put({ hideComposer: true })
  assert.deepEqual(seen, [true, false], 'a stopped follow reports nothing')
  assert.equal(mirror.listeners.size, remaining, 'stop unsubscribes from the mirror')
})

test('a first answer that arrives late still applies', async () => {
  // The mirror holds no view at apply time; ensure() answers without notifying
  // subscribers, so only the follow-up read can apply it.
  let view
  const listeners = new Set()
  const mirror = {
    getSnapshot: () => ({ status: 'ready', view }),
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    ensure: async () => {
      view = { namespaces: [{ ns: 'dbGitPanel', schema: { dict: { markerStyle: {}, hideComposer: {} } }, value: { hideComposer: true } }] }
    },
  }
  const seen = []
  const stop = watchHideComposer(ctxWith(mirror), (hidden) => { seen.push(hidden) })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(seen, [true], 'the late answer arrives before the first change')
  stop()
})

test('a reset re-asserts the marker but never clears it without an answer', () => {
  const doc = docWith()
  resyncHideComposerFlag({ get: () => undefined }, doc)
  resyncHideComposerFlag(ctxWith(mirrorWith(undefined)), doc)
  assert.deepEqual(doc.calls, [], 'a missing answer leaves the marker alone')
  resyncHideComposerFlag(ctxWith(mirrorWith({ hideComposer: true })), doc)
  assert.deepEqual(doc.calls, [`set ${HIDE_COMPOSER_ATTR}=`], 'the current answer is re-applied')
  resyncHideComposerFlag(ctxWith(mirrorWith({ hideComposer: false })), doc)
  assert.deepEqual(doc.calls, [`set ${HIDE_COMPOSER_ATTR}=`, `remove ${HIDE_COMPOSER_ATTR}`], 'an explicit off still clears it')
})

test('the document marker is presence-only and clears on teardown', () => {
  const doc = docWith()
  applyHideComposerFlag(doc, true)
  assert.deepEqual(doc.calls, [`set ${HIDE_COMPOSER_ATTR}=`], 'presence is the signal; no state string')
  applyHideComposerFlag(doc, false)
  assert.deepEqual(doc.calls, [`set ${HIDE_COMPOSER_ATTR}=`, `remove ${HIDE_COMPOSER_ATTR}`])
  applyHideComposerFlag(undefined, true)
  assert.deepEqual(doc.calls.length, 2, 'a host without a document is a no-op')
})
