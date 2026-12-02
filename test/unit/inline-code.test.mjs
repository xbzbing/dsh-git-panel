/**
 * Inline `code` in a translated sentence: the Git Flow start form names the
 * repository and the base branch in one line, and the dictionaries mark the two
 * identifiers with backticks (Markdown inline code) so each gets its own chip.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { splitInlineCode } from '../../lib/testkit.mjs'

test('backticked identifiers become their own code runs', () => {
  assert.deepEqual(splitInlineCode('将基于 `dsh-git-panel` 的 `main` 分支进行 hotfix 开发。'), [
    { text: '将基于 ', code: false },
    { text: 'dsh-git-panel', code: true },
    { text: ' 的 ', code: false },
    { text: 'main', code: true },
    { text: ' 分支进行 hotfix 开发。', code: false },
  ])
})

test('a sentence without backticks is one text run', () => {
  assert.deepEqual(splitInlineCode('Created in the repository.'), [{ text: 'Created in the repository.', code: false }])
})

test('an unclosed backtick keeps the whole sentence readable', () => {
  // A translation that lost a closing tick must not swallow the rest of the
  // line as code (it would be painted as one giant identifier).
  assert.deepEqual(splitInlineCode('in `repo from `main`'), [{ text: 'in `repo from `main`', code: false }])
  assert.deepEqual(splitInlineCode('in `repo'), [{ text: 'in `repo', code: false }])
})
