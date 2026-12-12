import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filesStatusSnapshot, indexFilesGitStatus, parkedTreeMatches } from '../../lib/testkit.mjs'

const change = (path, status, extra) => ({ path, status, staged: false, isDirectory: false, ...extra })

test('one file badge represents both Git status columns regardless of input order', () => {
  // Every pair here is what `git status --porcelain=v1` emits for one path:
  // an index column plus a work-tree column, or the two entries a path leaves
  // behind when it is dropped from the index but kept on disk.
  const entries = [
    change('m', 'modified', { staged: true }), change('m', 'modified'),
    change('new', 'added', { staged: true }), change('new', 'modified'),
    change('moved', 'renamed', { staged: true, oldPath: 'old' }), change('moved', 'modified'),
    change('recreated', 'deleted', { staged: true }), change('recreated', 'untracked'),
    change('type', 'modified', { staged: true }), change('type', 'typechange'),
    change('conflict', 'conflicted'),
  ]
  const expected = new Map([
    ['m', 'modified'], ['new', 'added'], ['moved', 'renamed'],
    ['recreated', 'untracked'], ['type', 'typechange'], ['conflict', 'conflicted'],
  ])
  assert.deepEqual(indexFilesGitStatus(entries).files, expected)
  assert.deepEqual(indexFilesGitStatus(entries.toReversed()).files, expected)
})

test('ancestors include removed and renamed entries but not copies or unreported descendants', () => {
  const status = indexFilesGitStatus([
    change('a/deep/file', 'deleted'),
    change('a/deep/other', 'modified'),
    change('new/name', 'renamed', { oldPath: 'before/moved/name' }),
    change('new/copy', 'added', { oldPath: 'copy/source' }),
    change('bulk/output', 'untracked', { isDirectory: true }),
    change('bulk/another/file', 'untracked'),
  ])
  assert.deepEqual(status.directories, new Set(['a/deep', 'a', 'new', 'before/moved', 'before', 'bulk', 'bulk/output', 'bulk/another']))
  assert.equal(status.files.has('before/moved/name'), false)
  assert.equal(status.files.has('bulk/output'), false)
  assert.equal(status.files.has('bulk/output/file'), false)
  assert.equal(status.files.get('bulk/another/file'), 'untracked')
})

test('a list that names a directory is partial; a list of files is not', () => {
  assert.equal(indexFilesGitStatus([change('a.txt', 'modified')]).partial, false)
  assert.equal(indexFilesGitStatus([change('a.txt', 'modified'), change('nested', 'untracked', { isDirectory: true })]).partial, true)
})

test('statuses decorate rows only for a sample of the root they were listed from', () => {
  const listed = { key: '', gen: 2, root: '/repo' }
  const root = { key: '', gen: 2 }
  const snapshot = { root: '/repo' }
  assert.equal(filesStatusSnapshot(listed, root, snapshot, '/repo'), snapshot)
  assert.equal(filesStatusSnapshot(null, root, snapshot, '/repo'), null, 'no root listing has landed yet')
  assert.equal(filesStatusSnapshot(listed, { key: 'sub', gen: 2 }, snapshot, '/repo'), null, 'the rows belong to another selector')
  assert.equal(filesStatusSnapshot(listed, { key: '', gen: 3 }, snapshot, '/repo'), null, 'the rows belong to the checkout being switched away from')
  assert.equal(filesStatusSnapshot(listed, root, null, '/repo'), null, 'there is no sample')
  assert.equal(filesStatusSnapshot(listed, root, snapshot, '/other'), null, 'the sample describes another root')
  assert.equal(filesStatusSnapshot(listed, root, snapshot, null), null, 'the browser root is unknown')
  assert.equal(filesStatusSnapshot({ ...listed, root: '/elsewhere' }, root, snapshot, '/repo'), null, 'the same selector resolved to another root when the rows were read')
})

test('a parked tree is restored only for the root and commit it was read from', () => {
  const parked = { root: '/repo', head: 'abc123' }
  assert.equal(parkedTreeMatches(parked, { root: '/repo', head: 'abc123' }), true)
  assert.equal(parkedTreeMatches(parked, { root: '/other', head: 'abc123' }), false, 'the browse root moved while the tree was parked')
  assert.equal(parkedTreeMatches(parked, { root: '/repo', head: 'def456' }), false, 'a commit landed while the tree was parked')
  assert.equal(parkedTreeMatches(parked, { root: null, head: 'abc123' }), false, 'the browse root is not known yet')
  assert.equal(parkedTreeMatches({ root: null, head: null }, { root: null, head: null }), true, 'a directory that is not a checkout has neither')
})
