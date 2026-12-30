/**
 * The composer marker's two halves.
 *
 * The two checkout kinds name different things: a primary checkout by its
 * directory plus the branch, a linked worktree by its branch plus the kind. The
 * worktree directory is usually the branch name already, so repeating both
 * would print the same long string twice — the layout fix keeps long names from
 * overflowing the pill, but only this rule stops it from showing the same name
 * on both sides.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pillLabel } from '../../lib/testkit.mjs'

const DETACHED = '游离 HEAD'
const WORKTREE = 'worktree'

test('a primary checkout is named by its directory and branch', () => {
  assert.deepEqual(
    pillLabel('/Users/x/workspace/dsh-git-panel', 'feat/pill', 'main', DETACHED, WORKTREE),
    { head: 'dsh-git-panel', suffix: 'feat/pill', linked: false, dir: 'dsh-git-panel' },
  )
})

test('a detached primary checkout keeps the detached copy inside the parentheses', () => {
  assert.deepEqual(
    pillLabel('/Users/x/workspace/dsh-git-panel', null, 'main', DETACHED, WORKTREE),
    { head: 'dsh-git-panel', suffix: DETACHED, linked: false, dir: 'dsh-git-panel' },
  )
})

test('a host without the role field keeps the primary form', () => {
  assert.deepEqual(
    pillLabel('/Users/x/workspace/dsh-git-panel', 'main', undefined, DETACHED, WORKTREE),
    { head: 'dsh-git-panel', suffix: 'main', linked: false, dir: 'dsh-git-panel' },
  )
})

test('a linked worktree is named by its branch, with the kind in the parentheses', () => {
  assert.deepEqual(
    pillLabel('/Users/x/workspace/dsh-git-panel/.agents/worktrees/fix-pill', 'feat/pill-worktree-label', 'linked', DETACHED, WORKTREE),
    { head: 'feat/pill-worktree-label', suffix: WORKTREE, linked: true, dir: 'fix-pill' },
  )
})

test('a detached linked worktree falls back to its directory name', () => {
  assert.deepEqual(
    pillLabel('/Users/x/workspace/dsh-git-panel/.agents/worktrees/fix-pill', null, 'linked', DETACHED, WORKTREE),
    { head: 'fix-pill', suffix: WORKTREE, linked: true, dir: 'fix-pill' },
  )
})

test('the directory name survives both separator styles and a trailing slash', () => {
  assert.equal(pillLabel('/srv/repos/dsh-git-panel/', 'main', 'main', DETACHED, WORKTREE).head, 'dsh-git-panel')
  assert.equal(pillLabel('C:\\repos\\dsh-git-panel', 'main', 'main', DETACHED, WORKTREE).head, 'dsh-git-panel')
  assert.equal(pillLabel('/', null, 'linked', DETACHED, WORKTREE).head, '/', 'a separator-only root keeps its path')
})
