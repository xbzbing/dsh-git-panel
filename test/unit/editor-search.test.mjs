/** Regression cases for the CodeMirror search engine shipped in the editor. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { SearchQuery } from '@codemirror/search'

function matches(doc, config, from = 0, to = doc.length) {
  const state = EditorState.create({ doc })
  return Array.from(new SearchQuery(config).getCursor(state, from, to))
    .map(({ from, to }) => ({ from, to }))
}

test('whole-word search does not treat the range end as a word boundary', () => {
  assert.deepEqual(matches('foobar', { search: 'foo', wholeWord: true }, 0, 3), [])
  assert.deepEqual(matches('foo bar', { search: 'foo', wholeWord: true }, 0, 3), [{ from: 0, to: 3 }])
})

test('filtered multiline regexp search continues after rejecting a partial word', () => {
  const doc = 'xfoo\nbar\nfoo\nbar'
  const from = doc.lastIndexOf('foo\nbar')
  assert.deepEqual(matches(doc, { search: 'foo\\nbar', wholeWord: true, regexp: true }),
    [{ from, to: doc.length }])
})
