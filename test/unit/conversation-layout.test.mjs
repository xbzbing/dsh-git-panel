import { test } from 'node:test'
import assert from 'node:assert/strict'
import { conversationLayout, conversationLayoutFromBoot, STICKY_COMPOSER_SINCE } from '../../lib/testkit.mjs'
import { dshWebLanes } from '../compat/dsh-lanes.mjs'

const boot = (version) => ({ rev: 'fixture', release: { version }, entries: [], batches: [] })

test('the sticky composer layout starts at 0.4.0-alpha.2', () => {
  assert.equal(STICKY_COMPOSER_SINCE, '0.4.0-alpha.2')
  for (const version of [
    '0.4.0-alpha.2',
    '0.4.0-alpha.10',
    '0.4.0-beta.1',
    '0.4.0-rc.1',
    '0.4.0-rc.1+build.7',
    'v0.4.0-rc.1',
    'V0.4.0-rc.1',
    ' 0.4.0-rc.1 ',
    '0.4.0',
    '0.4.1-alpha.1',
    '0.10.0-alpha.1',
    '1.0.0-alpha.1',
  ]) {
    assert.equal(conversationLayoutFromBoot(boot(version)), 'sticky-composer', version)
  }
})

test('hosts before the contract keep the legacy overlay marker', () => {
  for (const version of [
    '0.3.0-rc.1',
    '0.3.9',
    '0.4.0-alpha.1',
    '0.4.0-alpha.1+fixture',
  ]) {
    assert.equal(conversationLayoutFromBoot(boot(version)), 'legacy-overlay', version)
  }
})

test('missing or malformed boot release fails closed to the legacy layout', () => {
  for (const value of [
    undefined,
    null,
    {},
    { release: {} },
    { release: { version: '' } },
    { release: { version: 'not-a-version' } },
    { release: { version: '0.4.0-alpha.' } },
    { release: { version: '00.4.0-rc.1' } },
    { release: { version: '0.4.0-alpha.02' } },
    { release: { version: '0.4.0+..' } },
    { release: { version: '0.4.0-' } },
    { release: { version: '0.4.0+' } },
    { release: { version: '0.4.0-alpha..2' } },
    { release: { version: 400 } },
  ]) {
    assert.equal(conversationLayoutFromBoot(value), 'legacy-overlay', JSON.stringify(value))
  }
})

test('conversationLayout reads the boot release without touching the sidebar rule', () => {
  const previous = globalThis.__DSH_BOOT__
  try {
    delete globalThis.__DSH_BOOT__
    assert.equal(conversationLayout(), 'legacy-overlay')
    globalThis.__DSH_BOOT__ = boot('0.4.0-rc.1')
    assert.equal(conversationLayout(), 'sticky-composer')
    globalThis.__DSH_BOOT__ = boot('0.4.0-alpha.1')
    assert.equal(conversationLayout(), 'legacy-overlay')
  } finally {
    if (previous === undefined) delete globalThis.__DSH_BOOT__
    else globalThis.__DSH_BOOT__ = previous
  }
})

test('pinned host lanes cover the layout threshold and match the client gate', () => {
  assert.deepEqual(dshWebLanes.map(({ version }) => version), [
    '0.3.0-rc.1',
    '0.4.0-alpha.1',
    '0.4.0-alpha.2',
    '0.4.0-rc.1',
  ])
  assert.ok(
    dshWebLanes.some(({ version, layout }) => version === STICKY_COMPOSER_SINCE && layout === 'sticky-composer'),
    'the sticky-composer threshold must stay pinned to a real host lane',
  )
  for (const lane of dshWebLanes) {
    assert.equal(conversationLayoutFromBoot(boot(lane.version)), lane.layout, lane.version)
  }
})
