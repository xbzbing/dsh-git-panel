/**
 * The workspace-file hint's wording.
 *
 * `repo-list` reports *which* check refused an unusable workspace file; the two
 * places that render it (the switcher's hint row and the browser's notice bar)
 * go through this one mapping, so they cannot drift apart. The load-bearing
 * properties: every reason maps to its own message — one sentence for all six
 * would only say that something is wrong — an older host that sends no reason
 * keeps the generic text instead of guessing, and every key the mapping can
 * return exists in the dictionary.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DICTIONARIES, workspaceHintMessage, workspaceInvalidKey } from '../../lib/testkit.mjs'

const REASONS = ['name', 'link', 'not-file', 'size', 'read', 'parse']

test('every reason has its own message', () => {
  const keys = REASONS.map((reason) => workspaceInvalidKey(reason))
  assert.deepEqual(keys, [
    'repos.workspaceInvalidName',
    'repos.workspaceInvalidLink',
    'repos.workspaceInvalidNotFile',
    'repos.workspaceInvalidSize',
    'repos.workspaceInvalidRead',
    'repos.workspaceInvalidParse',
  ])
  assert.equal(new Set(keys).size, REASONS.length, 'no two reasons share a message')
})

test('an older host without a reason keeps the generic message', () => {
  // `invalid` alone does not say whether the setting or the file is at fault,
  // so naming one of them would be a guess the host never made.
  assert.equal(workspaceInvalidKey(undefined), 'repos.workspaceInvalid')
})

test('a reason this build does not know falls back instead of inventing text', () => {
  // A newer host may add a check; the panel then says the honest generic thing.
  assert.equal(workspaceInvalidKey('encoding'), 'repos.workspaceInvalid')
})

test('every message the mapping returns is in the dictionary', () => {
  for (const reason of [...REASONS, undefined, 'encoding']) {
    const key = workspaceInvalidKey(reason)
    assert.ok(key in DICTIONARIES.zh, `${String(reason)}: ${key} must exist`)
  }
})

test('the file-naming messages take a {file} placeholder, the setting one does not', () => {
  // The setting value is not a path this build can name: there is no file to
  // substitute, so that message must not promise one.
  assert.equal(DICTIONARIES.zh['repos.workspaceInvalidName'].includes('{file}'), false)
  for (const key of [
    'repos.workspaceInvalidLink',
    'repos.workspaceInvalidNotFile',
    'repos.workspaceInvalidSize',
    'repos.workspaceInvalidRead',
    'repos.workspaceInvalidParse',
  ]) {
    assert.ok(DICTIONARIES.zh[key].includes('{file}'), `${key} names the file`)
  }
})

test('partial takes priority over the empty root count and offers read-only retry', () => {
  for (const roots of [0, 1, undefined]) {
    assert.deepEqual(workspaceHintMessage({ state: 'applied', roots, partial: true }), {
      key: 'repos.workspacePartial', warn: true, action: 'retry',
    })
  }
  assert.deepEqual(workspaceHintMessage({ state: 'applied', roots: 0 }), {
    key: 'repos.workspaceEmpty', warn: true, action: null,
  })
  assert.equal(workspaceHintMessage({ state: 'applied', roots: 1 }), null)
  assert.equal(workspaceHintMessage({ state: 'applied' }), null, 'an old host without a count makes no empty claim')
  assert.equal(workspaceHintMessage(undefined), null)
  assert.equal(workspaceHintMessage({ state: 'future' }), null, 'unknown states make no claim')
})

test('the shared message retains known invalid and enable states', () => {
  assert.deepEqual(workspaceHintMessage({ state: 'invalid', reason: 'parse', file: '/w/lab.code-workspace' }), {
    key: 'repos.workspaceInvalidParse', params: { file: 'lab.code-workspace' }, warn: true, action: null,
  })
  assert.equal(workspaceHintMessage({ state: 'available', file: '/w/lab.code-workspace' }).action, 'enable')
  assert.equal(workspaceHintMessage({ state: 'available', count: 2 }).action, null)
  assert.equal(workspaceHintMessage({ state: 'applied', partial: true }, true).key, 'repos.workspaceEnableFailed')
  for (const dictionary of Object.values(DICTIONARIES)) {
    assert.ok(dictionary['repos.workspacePartial'])
    assert.ok(dictionary['repos.workspaceRetry'])
  }
})

test('an unanswered worktree family offers retry without a workspace file', () => {
  for (const hint of [undefined, { state: 'applied', roots: 0 }, { state: 'applied', roots: 1 }, { state: 'applied', roots: 0, partial: true }]) {
    assert.deepEqual(workspaceHintMessage(hint, false, true), {
      key: 'repos.worktreesFailed', warn: true, action: 'retry',
    })
  }
  assert.equal(workspaceHintMessage(undefined, false, false), null, 'a healthy or older host makes no failure claim')
  for (const dictionary of Object.values(DICTIONARIES)) assert.ok(dictionary['repos.worktreesFailed'])
})

test('worktree recovery restores the workspace-specific message, including a refused enable', () => {
  for (const hint of [
    { state: 'available', file: '/w/lab.code-workspace' },
    { state: 'missing', file: '/w/lab.code-workspace' },
    { state: 'invalid', reason: 'parse', file: '/w/lab.code-workspace' },
    { state: 'applied', roots: 0, partial: true },
  ]) {
    for (const enableFailed of [false, true]) {
      assert.deepEqual(workspaceHintMessage(hint, enableFailed, true), {
        key: 'repos.worktreesFailed', warn: true, action: 'retry',
      })
      assert.deepEqual(workspaceHintMessage(hint, enableFailed, false), workspaceHintMessage(hint, enableFailed))
    }
  }
})
