/**
 * Client-state regressions for the 2026-12-26 review:
 * - a deterministic checkout failure must not be revived as stale-ready;
 * - an uncached repository switch closes the query gate before the new sample;
 * - a failed diff refresh keeps the previous diff and exposes retry;
 * - malformed business envelopes are typed failures by endpoint;
 * - a saved stash is cleared only while it still holds the submitted text.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mount } from './_hook-harness.mjs'
import { useChangesData } from '../../lib/hookkit.mjs'
import {
  GitController, announceDraftSaved, createVisibilitySource, flowMainlines,
  gitPanelRemoteOf, hasStashedUnsavedEdit, resetEditStore, stashDraft, subscribeDraftSaved, takeDraftSaved,
} from '../../lib/testkit.mjs'

const drain = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve() }
const snap = (root, patch = {}) => ({
  root, branch: 'main', head: 'abc1234', unborn: false, dirty: false,
  refreshIntervalMs: 30_000, checkedAt: Date.now(), stateFingerprint: root,
  changes: [], ...patch,
})
const ok = (value) => ({ ok: true, value })
const failure = (code) => ({ ok: false, error: { code } })

function controllerWith(handler) {
  const visibility = createVisibilitySource(() => ({
    hidden: false, addEventListener() {}, removeEventListener() {},
  }))
  const remote = { snapshot: (request, signal) => handler(request, signal) }
  return new GitController(remote, 'session', visibility, '')
}

test('controller keeps a deterministic failure through transport failures and revives only a valid sample', async () => {
  let response = ok(snap('/ws'))
  const controller = controllerWith(async () => response)
  try {
    controller.ensure()
    await drain()
    assert.equal(controller.getSnapshot().state, 'ready')
    response = failure('not-a-git-repo')
    await controller.refresh()
    await drain()
    assert.equal(controller.getSnapshot().state, 'error')
    assert.equal(controller.getSnapshot().error.code, 'not-a-git-repo')
    response = failure('transport')
    await controller.refresh()
    await drain()
    assert.notEqual(controller.getSnapshot().state, 'ready', 'the invalid checkout must not become stale-ready')
    assert.equal(controller.getSnapshot().state, 'error')
    assert.equal(controller.getSnapshot().error.code, 'not-a-git-repo', 'transport does not erase the established reason')
    // A later valid answer still recovers normally.
    response = ok(snap('/ws', { checkedAt: Date.now() }))
    await controller.refresh()
    await drain()
    assert.equal(controller.getSnapshot().state, 'ready')
    assert.equal(controller.getSnapshot().stale, undefined)
  } finally {
    controller.dispose()
  }
})

test('controller keeps the old ready sample stale on transport only while that checkout remains valid', async () => {
  let response = ok(snap('/ws'))
  const controller = controllerWith(async () => response)
  try {
    controller.ensure()
    await drain()
    response = failure('transport')
    await controller.refresh()
    await drain()
    assert.equal(controller.getSnapshot().state, 'ready')
    assert.equal(controller.getSnapshot().stale, true)
    assert.equal(controller.getSnapshot().snapshot.root, '/ws')
  } finally {
    controller.dispose()
  }
})

test('controller closes the query gate immediately when switching to an uncached repository', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let calls = 0
  const controller = controllerWith(async (request) => {
    calls += 1
    if (calls === 1) return ok(snap('/ws'))
    await gate
    return ok(snap('/ws/site'))
  })
  try {
    controller.ensure()
    await drain()
    assert.equal(controller.getQuerySignal().ready, true)
    assert.equal(controller.getQuerySignal().root, '/ws')
    const switching = controller.setRepo('site')
    await drain()
    assert.equal(controller.getQuerySignal().ready, false, 'no leaf may query against the old root during the switch')
    assert.equal(controller.getQuerySignal().root, '/ws')
    release()
    await switching
    await drain()
    assert.equal(controller.getQuerySignal().ready, true)
    assert.equal(controller.getQuerySignal().root, '/ws/site')
  } finally {
    controller.dispose()
  }
})

test('flowMainlines never offers develop as the main-line landing branch', () => {
  const names = flowMainlines(['main', 'develop'], 'develop')
  assert.equal(names.includes('develop'), false)
  assert.equal(names.includes('main'), true)
})

test('a failed diff refresh keeps the previous text and retry can replace it with a successful empty diff', async () => {
  const snapshot = { root: '/fixture', checkedAt: 1, changes: [{ path: 'a.txt' }] }
  let diffs = 0
  const remote = {
    query: async ({ query }) => {
      if (query.kind === 'stash-list') return ok({ kind: 'stash-list', entries: [] })
      diffs += 1
      if (diffs === 1) return ok({ kind: 'diff', text: 'old diff text', newLines: 2 })
      if (diffs === 2) return failure('timeout')
      return ok({ kind: 'diff', text: '', newLines: 0 })
    },
  }
  let tick = 1
  const h = mount(() => useChangesData(remote, 's', snapshot, true, () => {}, [tick]))
  try {
    h.value.showDiff('a.txt', 'worktree', false)
    await h.settle()
    assert.equal(h.value.diffData.text, 'old diff text')
    tick = 2
    h.rerender()
    await h.settle()
    assert.equal(h.value.diffError, true)
    assert.equal(h.value.diffData.text, 'old diff text', 'a failed refresh is not an empty diff')
    assert.equal(h.value.diffExpanded, false)
    h.value.retryDiff()
    await h.settle()
    assert.equal(h.value.diffError, false)
    assert.equal(h.value.diffData.text, '')
    assert.equal(h.value.diffData.newLines, 0)
  } finally {
    h.unmount()
  }
})

test('a first diff failure is an error state rather than loading or an empty document', async () => {
  const snapshot = { root: '/fixture', checkedAt: 1, changes: [{ path: 'a.txt' }] }
  let calls = 0
  const remote = {
    query: async ({ query }) => {
      if (query.kind === 'stash-list') return ok({ kind: 'stash-list', entries: [] })
      calls += 1
      return calls === 1
        ? { ok: false, error: { code: 'timeout' } }
        : ok({ kind: 'diff', text: '+later', newLines: 1 })
    },
  }
  const h = mount(() => useChangesData(remote, 's', snapshot, true, () => {}, [1]))
  try {
    h.value.showDiff('a.txt', 'worktree', false)
    await h.settle()
    assert.equal(h.value.diffData, null)
    assert.equal(h.value.diffError, true)
    h.value.retryDiff()
    await h.settle()
    assert.equal(h.value.diffError, false)
    assert.equal(h.value.diffData.text, '+later')
  } finally {
    h.unmount()
  }
})

function ctxWith(call) {
  return {
    get: (key) => (key === 'connection' ? { rpc: { call } } : undefined),
    effect() {}, on() {}, inject() {},
    slots: { inject() {}, register() {} },
    locale: { register() {}, bind: () => (s) => s },
  }
}

test('RPC business envelopes are validated per endpoint without rejecting legitimate shapes', async () => {
  const malformedCases = [
    ['snapshot', { ok: true, value: { ok: true } }],
    ['snapshot', { ok: true, value: null }],
    ['query', { ok: true, value: { ok: true } }],
    ['query', { ok: true, value: null }],
    ['suggest', { ok: true, value: {} }],
    ['openFile', { ok: true, value: {} }],
    ['writeFile', { ok: true, value: null }],
    ['run', { ok: true, snapshot: null }],
    ['version', { ok: true }],
  ]
  for (const [method, payload] of malformedCases) {
    const remote = gitPanelRemoteOf(ctxWith(async () => ({ ok: true, value: payload })))
    const call = method === 'query' ? { sessionId: 's', query: { kind: 'diff', path: 'a', base: 'worktree' } }
      : method === 'snapshot' ? { sessionId: 's' }
      : method === 'run' ? { sessionId: 's', action: { kind: 'push' } }
      : method === 'suggest' ? { sessionId: 's' }
      : method === 'version' ? {}
      : method === 'openFile' ? { sessionId: 's', path: 'a.html' }
      : { sessionId: 's', path: 'a', content: 'x', baseSha256: 'old' }
    const res = await remote[method](call)
    assert.equal(res.ok, false, `${method} ${JSON.stringify(payload)}`)
    assert.equal(res.error.code, 'transport', `${method} malformed envelope is a transport failure`)
  }
  const valid = {
    snapshot: [{ root: '/r' }],
    query: [{ kind: 'diff', text: '', newLines: 0 }],
    suggest: [{ message: 'feat: ok' }],
    writeFile: [{ kind: 'file-content' }],
  }
  for (const [method, [value]] of Object.entries(valid)) {
    const remote = gitPanelRemoteOf(ctxWith(async () => ({ ok: true, value: { ok: true, value } })))
    const call = method === 'query' ? { sessionId: 's', query: { kind: 'diff', path: 'a', base: 'worktree' } }
      : method === 'snapshot' ? { sessionId: 's' }
      : method === 'suggest' ? { sessionId: 's' }
      : { sessionId: 's', path: 'a', content: 'x', baseSha256: 'old' }
    const res = await remote[method](call)
    assert.equal(res.ok, true, `${method} valid envelope`)
  }
  const tagRemote = gitPanelRemoteOf(ctxWith(async () => ({ ok: true, value: { ok: true, kind: 'tag-pushed' } })))
  assert.equal((await tagRemote.run({ sessionId: 's', action: { kind: 'tag-push', name: 'v1', remote: 'origin', expectedRoot: '/r' } })).ok, true)
  const openRemote = gitPanelRemoteOf(ctxWith(async () => ({ ok: true, value: { ok: true, absolutePath: '/r/a.html' } })))
  const opened = await openRemote.openFile({ sessionId: 's', path: 'a.html' })
  assert.equal(opened.ok, true)
  assert.equal(opened.absolutePath, '/r/a.html')
  const versionRemote = gitPanelRemoteOf(ctxWith(async () => ({ ok: true, value: { current: '1.0.0', updateAvailable: false, checkedRemote: false } })))
  assert.equal((await versionRemote.version({})).current, '1.0.0')
  const failedWrite = gitPanelRemoteOf(ctxWith(async () => ({ ok: true, value: { ok: false, error: { code: 'file-changed', currentSha256: 'next' } } })))
  const writeRes = await failedWrite.writeFile({ sessionId: 's', path: 'a', content: 'x', baseSha256: 'old' })
  assert.equal(writeRes.ok, false)
  assert.equal(writeRes.error.currentSha256, 'next', 'business failure details survive validation')
})

test('announcing a saved draft clears only the stash that still holds the submitted text', () => {
  resetEditStore()
  const base = {
    id: 71, path: 'a.txt', remote: {}, rootKey: '', rootPath: '/r', baseSha256: 'old',
    baseline: 'before', eol: 'lf', bom: false, dirty: true,
  }
  const saved = { kind: 'file-content', path: 'a.txt', root: '/r', variant: 'text', content: 'dirty' }
  stashDraft('s1', { ...base, text: 'dirty' })
  assert.equal(hasStashedUnsavedEdit('s1'), true)
  announceDraftSaved('s1', 71, 'dirty', saved, Symbol('source'))
  assert.equal(hasStashedUnsavedEdit('s1'), false, 'the saved copy is no longer a dirty stash')
  stashDraft('s2', { ...base, id: 72, text: 'newer edit' })
  announceDraftSaved('s2', 72, 'older submitted', saved, Symbol('source'))
  assert.equal(hasStashedUnsavedEdit('s2'), true, 'a newer stash with different text is preserved')
  resetEditStore()
})

test('a saving mount never receives its own draft-saved announcement', () => {
  resetEditStore()
  const source = Symbol('source')
  const peer = Symbol('peer')
  const own = []
  const other = []
  const saved = { kind: 'file-content', path: 'a.txt', root: '/r', variant: 'text', content: 'dirty' }
  const offOwn = subscribeDraftSaved(source, (event) => own.push(event))
  const offPeer = subscribeDraftSaved(peer, (event) => other.push(event))
  try {
    announceDraftSaved('s1', 91, 'dirty', saved, source)
    assert.equal(own.length, 0, 'the listener owned by the saving mount is excluded')
    assert.equal(other.length, 1, 'other mounted copies still apply the saved bytes')
    assert.equal(other[0].draftId, 91)
    assert.equal(takeDraftSaved(91)?.draftId, 91, 'the receipt remains for a restoring mount')
    assert.equal(takeDraftSaved(91), null, 'the receipt is consumed once')
  } finally {
    offOwn()
    offPeer()
    resetEditStore()
  }
})

test('controller preserves a snapshot git-error message as the UI detail', async () => {
  const controller = controllerWith(async () => ({
    ok: false,
    error: { code: 'git-error', message: 'git status exited 128: fatal: index file corrupt' },
  }))
  try {
    controller.ensure()
    await drain()
    const view = controller.getSnapshot()
    assert.equal(view.state, 'error')
    assert.equal(view.error.code, 'git-error')
    assert.equal(view.error.detail, 'git status exited 128: fatal: index file corrupt')
  } finally {
    controller.dispose()
  }
})
