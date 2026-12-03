/**
 * Quoting into the session's composer: the probe, the insert, and the two
 * failure shapes (a host without the conversation package, a session whose
 * scope is not retained). The composer surface is declared structurally, so
 * these fixtures stand in for it exactly — a shape change upstream has to break
 * a test here rather than a user's menu.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { insertSessionQuote, quoteAvailable, commitQuote, sessionDraft, reviewViewAvailable, openReviewView } from '../../lib/testkit.mjs'

/** A client ctx exposing one `sessions` service (or none). */
function ctxWith(service) {
  return { get: (key) => (key === 'sessions' ? service : undefined) }
}

/** A sessions service whose scope answers a conversation with one input face. */
function fakeSessions({ insert = () => true, throwOnScope = false, withConversation = true, draft } = {}) {
  const calls = { inserted: [], summaries: [], focused: 0 }
  const input = {
    insertQuote: (text, ...rest) => { calls.inserted.push(text); calls.summaries.push(rest); return insert(text) },
    focus: () => { calls.focused += 1 },
    ...(draft === undefined ? {} : { state: { getSnapshot: () => ({ draft }) } }),
  }
  const scope = {
    get: (key) => (withConversation && key === 'conversation' ? { input: { for: () => input } } : undefined),
  }
  return {
    calls,
    service: {
      scope: () => {
        if (throwOnScope) throw new Error('not retained')
        return scope
      },
    },
  }
}

test('a quote lands in the composer and hands the keyboard back', () => {
  const { service, calls } = fakeSessions()
  assert.equal(insertSessionQuote(ctxWith(service), 's', 'README.md'), true)
  assert.deepEqual(calls.inserted, ['README.md'])
  assert.equal(calls.focused, 1, 'the draft is editable right away')
})

test('a composer that refuses the quote reports false and takes no focus', () => {
  const { service, calls } = fakeSessions({ insert: () => false })
  assert.equal(insertSessionQuote(ctxWith(service), 's', 'x'), false)
  assert.equal(calls.focused, 0)
})

test('an absent sessions service, scope or conversation resolves to false', () => {
  assert.equal(insertSessionQuote(ctxWith(undefined), 's', 'x'), false)
  assert.equal(insertSessionQuote(ctxWith(fakeSessions({ throwOnScope: true }).service), 's', 'x'), false)
  assert.equal(insertSessionQuote(ctxWith(fakeSessions({ withConversation: false }).service), 's', 'x'), false)
  assert.equal(insertSessionQuote({ get: () => undefined }, 's', 'x'), false)
})

test('blank text and a missing session never reach the composer', () => {
  const { service, calls } = fakeSessions()
  assert.equal(insertSessionQuote(ctxWith(service), undefined, 'x'), false)
  assert.equal(insertSessionQuote(ctxWith(service), '', 'x'), false)
  assert.equal(insertSessionQuote(ctxWith(service), 's', '   '), false)
  assert.deepEqual(calls.inserted, [])
})

test('the probe answers whether the menu may offer the entry at all', () => {
  assert.equal(quoteAvailable(ctxWith(fakeSessions().service), 's'), true)
  assert.equal(quoteAvailable(ctxWith(fakeSessions({ throwOnScope: true }).service), 's'), false)
  assert.equal(quoteAvailable(ctxWith(fakeSessions({ withConversation: false }).service), 's'), false)
  assert.equal(quoteAvailable(ctxWith(undefined), 's'), false)
  assert.equal(quoteAvailable(ctxWith(fakeSessions().service), undefined), false)
})

test('a commit quotes its short hash and subject', () => {
  assert.equal(commitQuote('a1b2c3d', 'fix: the thing'), 'a1b2c3d fix: the thing')
  assert.equal(commitQuote('a1b2c3d', '  '), 'a1b2c3d', 'an empty subject leaves only the hash')
})

test('a review quote passes its composer display; a plain quote passes none', () => {
  const { service, calls } = fakeSessions()
  const summary = { label: 'a.ts R2', title: 'src/a.ts', detail: 'R2', body: 'x' }
  assert.equal(insertSessionQuote(ctxWith(service), 's', '## User Comment 1', summary), true)
  assert.equal(insertSessionQuote(ctxWith(service), 's', 'README.md'), true)
  assert.deepEqual(calls.summaries, [[summary], []], 'an older composer never sees an undefined second argument')
})

test('the draft is read for numbering, and an unreadable one is undefined', () => {
  assert.equal(sessionDraft(ctxWith(fakeSessions({ draft: '> ## User Comment 2' }).service), 's'), '> ## User Comment 2')
  assert.equal(sessionDraft(ctxWith(fakeSessions().service), 's'), undefined, 'a composer without a store')
  assert.equal(sessionDraft(ctxWith(fakeSessions({ throwOnScope: true }).service), 's'), undefined)
  assert.equal(sessionDraft(ctxWith(fakeSessions({ draft: 'x' }).service), undefined), undefined)
})

/** A ctx whose `forgeChanges` face records opens (or throws). */
function forgeCtx({ face = true, throws = false, directory = '/work/repo' } = {}) {
  const opened = []
  const forge = { open: (target, params) => { if (throws) throw new Error('not shown'); opened.push([target, params]) } }
  const listeners = new Set()
  const source = { getSnapshot: () => directory, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) } }
  const sessions = { binding: (id) => id === 's' ? { session: { projections: { faceOf: () => source } } } : undefined }
  return { opened, source, setDirectory: (next) => { directory = next; for (const fn of listeners) fn() },
    ctx: { get: (key) => key === 'sessions' ? sessions : key === 'forgeChanges' && face ? forge : undefined } }
}

/** A fresh aligned sample at one root. */
const at = (root) => ({ root, fresh: true })

test('the local-changes tab is offered only for the session checkout and only when installed', () => {
  const first = forgeCtx()
  assert.equal(reviewViewAvailable(first.ctx, 's', at('/work/repo'), first.source), true)
  assert.equal(reviewViewAvailable(first.ctx, 's', at('/work/repo/other'), first.source), false, 'another checkout')
  assert.equal(reviewViewAvailable(first.ctx, 's', { root: '/work/repo', fresh: false }, first.source), false, 'a stale sample waits for a fresh read')
  const noFace = forgeCtx({ face: false })
  assert.equal(reviewViewAvailable(noFace.ctx, 's', at('/work/repo'), noFace.source), false, 'bundle not enabled')
  assert.equal(reviewViewAvailable(first.ctx, undefined, at('/work/repo'), first.source), false)
  assert.equal(reviewViewAvailable(first.ctx, 's', null, first.source), false, 'not aligned yet')
  assert.equal(reviewViewAvailable(first.ctx, 's', at('/work/repo'), undefined), false, 'no projection face is not a match')
  assert.equal(reviewViewAvailable({ get: () => { throw new Error('no') } }, 's', at('/work/repo'), first.source), false)
})

test('opening names the session\'s local changes and the file, and reports a refusal', () => {
  const { ctx, opened, source } = forgeCtx()
  assert.equal(openReviewView(ctx, 's', 'src/a.ts', at('/work/repo'), source), true)
  assert.deepEqual(opened, [[{ sessionId: 's', source: { kind: 'local' } }, { path: 'src/a.ts' }]])
  const throws = forgeCtx({ throws: true })
  assert.equal(openReviewView(throws.ctx, 's', 'a', at('/work/repo'), throws.source), false)
  const noFace = forgeCtx({ face: false })
  assert.equal(openReviewView(noFace.ctx, 's', 'a', at('/work/repo'), noFace.source), false)
  const stale = { ctx, opened, source }
  assert.equal(openReviewView(stale.ctx, 's', 'a', { root: '/work/repo', fresh: false }, stale.source), false, 'a stale click is refused')
  assert.equal(stale.opened.length, 1)
})

test('review navigation rechecks the live directory, without header or containing-root fallback', () => {
  const fixture = forgeCtx()
  assert.equal(reviewViewAvailable(fixture.ctx, 's', at('/work/repo/'), fixture.source), true)
  fixture.setDirectory('/work/repo/.agents/worktrees/feature')
  assert.equal(openReviewView(fixture.ctx, 's', 'a', at('/work/repo'), fixture.source), false)
  assert.equal(reviewViewAvailable(fixture.ctx, 's', at('/work/repo/.agents/worktrees/feature'), fixture.source), true, 'a matching linked checkout is accepted')
  fixture.setDirectory('/work/repo/subdir')
  assert.equal(reviewViewAvailable(fixture.ctx, 's', at('/work/repo'), fixture.source), false, 'containment does not prove Git top-level')
  fixture.setDirectory(null)
  assert.equal(reviewViewAvailable(fixture.ctx, 's', at('/work/repo'), fixture.source), false)
  assert.equal(reviewViewAvailable({ get: (key) => key === 'forgeChanges' ? { open() {} } : undefined }, 's', at('/work/repo'), fixture.source), false)
  assert.deepEqual(fixture.opened, [])
  const caseOnly = forgeCtx({ directory: '/Work/repo' })
  assert.equal(reviewViewAvailable(caseOnly.ctx, 's', at('/work/repo'), caseOnly.source), false, 'POSIX is case-sensitive')
  const nested = forgeCtx({ directory: '/work/repo/nested' })
  assert.equal(reviewViewAvailable(nested.ctx, 's', at('/work/repo\\nested'), nested.source), false, 'POSIX backslash and slash cannot alias two checkouts')
  const literalBackslash = forgeCtx({ directory: '/work/repo\\nested' })
  assert.equal(reviewViewAvailable(literalBackslash.ctx, 's', at('/work/repo\\nested'), literalBackslash.source), true)
  const windows = forgeCtx({ directory: 'c:\\WORK\\repo\\' })
  assert.equal(reviewViewAvailable(windows.ctx, 's', at('C:/work/repo'), windows.source), true)
})
