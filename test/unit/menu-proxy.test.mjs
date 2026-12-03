/**
 * Platform action proxy: the whitelist decides which of the platform's own menu
 * entries appear under a git-panel target, and a click is forwarded by id to a
 * fresh resolution (the platform disposes the occurrence that built the menu
 * before it runs the action).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CHANGE_FILE_VIEWS, DIRECTORY_VIEWS, FILE_VIEWS, IMAGE_VIEWS, platformActions } from '../../lib/testkit.mjs'

/** A stand-in `contextMenus` service holding one canned action list. */
function fakeService(views, options = {}) {
  const calls = { resolve: 0, select: [], dispose: 0 }
  const service = {
    register: () => () => {},
    notify: () => {},
    close: () => {},
    resolve: (target) => {
      calls.resolve += 1
      const state = { target, views: typeof views === 'function' ? views(calls.resolve) : views }
      return {
        source: { getSnapshot: () => state.views },
        ready: options.ready ?? Promise.resolve(),
        select: (id) => { calls.select.push({ id, target: state.target, views: state.views }) },
        dispose: () => { calls.dispose += 1 },
      }
    },
  }
  return { service, calls }
}

const target = { kind: 'file', value: { sessionId: 's', path: '/work/a.ts' } }

test('platformActions keeps the whitelisted ids and drops the rest', async () => {
  const { service } = fakeService([
    { id: 'open-in-app.file/sidebar', label: 'Open in sidebar' },
    { id: 'open-in-app.file/float', label: 'Open in floating pane' },
    { id: 'open-in-app.file/copyPath', label: 'Copy path' },
    { id: 'file-actions.file/download', label: 'Download' },
  ])
  const actions = await platformActions(service, target, FILE_VIEWS, new AbortController().signal)
  assert.deepEqual(actions.map((a) => a.id), [
    'open-in-app.file/float',
    'open-in-app.file/copyPath',
    'file-actions.file/download',
  ])
})

test('the file whitelist never carries "open in sidebar"', () => {
  assert.ok(!FILE_VIEWS.includes('open-in-app.file/sidebar'))
  // Every kept id belongs to a contribution the platform registers for `file`.
  for (const id of FILE_VIEWS) assert.match(id, /^(?:open-in-app\.file|file-actions\.file|reference\.file)\//)
  // The platform's "Add to chat" (dsh 0.2.3+) is borrowed, not reimplemented.
  assert.ok(FILE_VIEWS.includes('reference.file/addToChat'))
  for (const id of DIRECTORY_VIEWS) assert.match(id, /^open-in-app\.directory\//)
  for (const id of IMAGE_VIEWS) assert.match(id, /^file-actions\.image\//)
})

test('platformActions copies the label, icon, disabled and danger flags', async () => {
  const { service } = fakeService([
    { id: 'open-in-app.file/open', label: 'Open with Code', disabled: true, danger: true, icon: { key: 'open-in-app.application', src: 'data:image/png;base64,AA' } },
  ])
  const [action] = await platformActions(service, target, FILE_VIEWS, new AbortController().signal)
  assert.equal(action.label, 'Open with Code')
  assert.equal(action.disabled, true)
  assert.equal(action.danger, true)
  assert.deepEqual(action.icon, { key: 'open-in-app.application', src: 'data:image/png;base64,AA' })
})

test('a click forwards the id to a fresh resolution and disposes both occurrences', async () => {
  const { service, calls } = fakeService([{ id: 'open-in-app.file/float', label: 'Float' }])
  const [action] = await platformActions(service, target, FILE_VIEWS, new AbortController().signal)
  await action.run()
  assert.deepEqual(calls.select.map((s) => s.id), ['open-in-app.file/float'])
  // One resolution for the menu, one for the click. The menu's own occurrence
  // cannot be reused: the platform disposes it (aborting this signal) before it
  // runs the chosen action.
  assert.equal(calls.resolve, 2)
  assert.equal(calls.dispose, 2)
})

test('a click on an id the platform no longer offers rejects instead of running another action', async () => {
  let n = 0
  const { service } = fakeService(() => (++n === 1 ? [{ id: 'open-in-app.file/float', label: 'Float' }] : []))
  const [action] = await platformActions(service, target, FILE_VIEWS, new AbortController().signal)
  await assert.rejects(() => action.run(), /menu action unavailable/)
})

test('platformActions returns what is ready when the platform misses the budget', async () => {
  const never = new Promise(() => {})
  const { service, calls } = fakeService([], { ready: never })
  const started = Date.now()
  const actions = await platformActions(service, target, FILE_VIEWS, new AbortController().signal, { budgetMs: 20 })
  assert.deepEqual(actions, [])
  assert.ok(Date.now() - started < 500, 'the budget bounds the wait')
  assert.equal(calls.dispose, 1, 'the abandoned occurrence is disposed')
})

test('an aborted lifetime returns no actions', async () => {
  const { service } = fakeService([{ id: 'open-in-app.file/float', label: 'Float' }])
  const aborted = new AbortController()
  aborted.abort()
  assert.deepEqual(await platformActions(service, target, FILE_VIEWS, aborted.signal), [])
})

test('a rejected preparation degrades to no platform group', async () => {
  const { service } = fakeService([], { ready: Promise.reject(new Error('boom')) })
  assert.deepEqual(await platformActions(service, target, FILE_VIEWS, new AbortController().signal), [])
})

test('a submenu is kept whole under a whitelisted parent', async () => {
  const { service } = fakeService([{
    id: 'open-in-app.file/open',
    label: 'Open with…',
    children: [{ id: 'open-in-app.file/open/code', label: 'Code' }],
  }])
  const [action] = await platformActions(service, target, FILE_VIEWS, new AbortController().signal)
  assert.equal(action.label, 'Open with…')
  assert.deepEqual(action.children.map((c) => c.id), ['open-in-app.file/open/code'])
})

test('the changes whitelist borrows only sidebar, without broadening the browser whitelist', async () => {
  const { service } = fakeService([
    { id: 'open-in-app.file/sidebar', label: 'Sidebar', disabled: true, icon: { key: 'open-in-app.sidebar' } },
    { id: 'open-in-app.file/float', label: 'Float' },
  ])
  const [action] = await platformActions(service, target, CHANGE_FILE_VIEWS, new AbortController().signal)
  assert.deepEqual(CHANGE_FILE_VIEWS, ['open-in-app.file/sidebar'])
  assert.ok(!FILE_VIEWS.includes(action.id))
  assert.equal(action.disabled, true)
  assert.deepEqual(action.icon, { key: 'open-in-app.sidebar' })
})

test('a guarded action checks before and after its fresh async resolution', async () => {
  let valid = true
  let release
  const clicked = new Promise((resolve) => { release = resolve })
  const calls = []
  let resolves = 0
  const service = { resolve: () => ({
    ready: ++resolves === 1 ? Promise.resolve() : clicked,
    source: { getSnapshot: () => [{ id: CHANGE_FILE_VIEWS[0], label: 'Sidebar' }] },
    select: (id) => calls.push(id), dispose: () => {},
  }) }
  const [action] = await platformActions(service, target, CHANGE_FILE_VIEWS, new AbortController().signal, { canRun: () => valid })
  const pending = action.run()
  valid = false
  release()
  await pending
  assert.deepEqual(calls, [], 'the owner changed during the click resolution')
  await action.run()
  assert.equal(resolves, 2, 'a withdrawn target cannot even start another resolution')
})

test('a synchronous platform resolver failure degrades to no group', async () => {
  const service = { resolve: () => { throw new Error('withdrawn') } }
  assert.deepEqual(await platformActions(service, target, CHANGE_FILE_VIEWS, new AbortController().signal), [])
})
