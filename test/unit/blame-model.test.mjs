/**
 * Blame model: indexing a wire answer for lookup by line, the age bands of the
 * standing column, and the classification of a query answer.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  indexBlame, blameAt, blameWindow, blameAgeTone, blameStateOf, blameShortHash, blameRetryable,
} from '../../lib/testkit.mjs'

const hash = (c) => c.repeat(40)
const commit = (c, time) => ({ hash: hash(c), author: `Author ${c}`, time, subject: `subject ${c}` })
const range = (start, count, c) => ({ start, count, commit: c === null ? null : hash(c), origPath: 'file.txt' })
const answer = (ranges, commits, lines) => ({ kind: 'blame', path: 'file.txt', contentSha256: 'a'.repeat(64), lines, ranges, commits })

const SAMPLE = answer(
  [range(1, 2, 'a'), range(3, 1, null), range(4, 3, 'b'), range(7, 1, 'a')],
  [commit('a', 300), commit('b', 100)],
  7,
)

test('an answer is indexed by line with one object per run', () => {
  const index = indexBlame(SAMPLE)
  assert.ok(index)
  assert.equal(index.lines, 7)
  assert.equal(index.ranges.length, 4)
  assert.equal(index.commits.size, 2)
  assert.equal(index.commits.get(hash('b')).subject, 'subject b')
  // 1-based, inclusive on both ends of a run.
  assert.equal(blameAt(index, 1), index.ranges[0])
  assert.equal(blameAt(index, 2), index.ranges[0])
  assert.equal(blameAt(index, 3), index.ranges[1])
  assert.equal(blameAt(index, 3).commit, null)
  assert.equal(blameAt(index, 6), index.ranges[2])
  assert.equal(blameAt(index, 7), index.ranges[3])
  // Outside the text, or with nothing indexed.
  for (const line of [0, -1, 8, 1.5, NaN]) assert.equal(blameAt(index, line), undefined, String(line))
  assert.equal(blameAt(null, 1), undefined)
})

test('a window of lines gets its runs aligned, and equal neighbours are the same object', () => {
  const index = indexBlame(SAMPLE)
  const rows = blameWindow(index, 2, 7)
  assert.equal(rows.length, 5)
  // Lines 3 to 7: the uncommitted run, three lines of run `b`, then run `a`.
  assert.deepEqual(rows.map((r) => r === undefined ? null : r.start), [3, 4, 4, 4, 7])
  assert.equal(rows[1], rows[2], 'lines of one run share the run object')
  assert.equal(rows[1], rows[3])
  assert.notEqual(rows[0], rows[1])
  // A window reaching past the end of the text, and one before any index.
  assert.deepEqual(blameWindow(index, 6, 9).map((r) => r === undefined ? null : r.start), [7, null, null])
  assert.deepEqual(blameWindow(null, 0, 3), [])
  assert.deepEqual(blameWindow(index, 0, 0), [])
})

test('an answer whose parts disagree is refused rather than shown against the wrong lines', () => {
  const refused = (name, ranges, commits = SAMPLE.commits, lines = 7) =>
    assert.equal(indexBlame(answer(ranges, commits, lines)), null, name)
  refused('does not start at line 1', [range(2, 5, 'a')])
  refused('leaves a gap', [range(1, 2, 'a'), range(4, 3, 'a')])
  refused('overlaps', [range(1, 3, 'a'), range(3, 4, 'a')])
  refused('does not reach the last line', [range(1, 6, 'a')])
  refused('runs past the last line', [range(1, 8, 'a')], SAMPLE.commits, 7)
  refused('names a commit it never describes', [range(1, 7, 'z')])
  refused('describes a commit twice', SAMPLE.ranges, [commit('a', 300), commit('a', 300), commit('b', 100)])
  refused('has a non-integer start', [{ start: 1.5, count: 1, commit: null, origPath: 'f' }])
  refused('has an empty run', [range(1, 0, 'a'), range(1, 6, 'a')])
  // An empty file is a complete, empty answer.
  assert.deepEqual(indexBlame(answer([], [], 0)).ranges, [])
})

test('commits are split into five age bands relative to the file, newest first', () => {
  const commits = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map((c, i) => commit(c, 1000 - i * 10))
  const index = indexBlame(answer([range(1, 10, null)], commits, 10))
  assert.deepEqual(commits.map(({ hash: h }) => index.ages.get(h)), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4])
  // A file with a single commit: it is simply the newest.
  assert.equal(indexBlame(answer([range(1, 1, null)], [commit('a', 5)], 1)).ages.get(hash('a')), 0)
  // Fewer commits than bands: the bands spread over the top of the range.
  assert.deepEqual(['a', 'b', 'c'].map((c) => indexBlame(answer([range(1, 3, null)], [commit('a', 30), commit('b', 20), commit('c', 10)], 3)).ages.get(hash(c))), [0, 1, 3])
})

test('equal author times rank the same way every time', () => {
  const commits = [commit('c', 50), commit('a', 50), commit('b', 50), commit('d', 50)]
  const ranks = () => [...indexBlame(answer([range(1, 4, null)], commits, 4)).ages.values()].join('')
  assert.equal(ranks(), ranks())
  const index = indexBlame(answer([range(1, 4, null)], commits, 4))
  // By hash order: a, b, c, d — four bands for four commits.
  assert.deepEqual(['a', 'b', 'c', 'd'].map((c) => index.ages.get(hash(c))), [0, 1, 2, 3])
})

test('older bands take a smaller share of the colour', () => {
  const tones = [0, 1, 2, 3, 4].map(blameAgeTone)
  assert.equal(tones[0], 100)
  assert.equal(tones[4], 16)
  assert.ok(tones.every((tone, i) => i === 0 || tone < tones[i - 1]))
})

test('a query answer is classified, and only a consistent answer is ready', () => {
  const refuse = (code) => ({ ok: false, error: { code } })
  assert.equal(blameStateOf({ ok: true, value: SAMPLE }).kind, 'ready')
  assert.equal(blameStateOf({ ok: true, value: answer([range(2, 1, 'a')], [commit('a', 1)], 1) }).kind, 'unavailable')
  // Another query's answer is not blame.
  assert.equal(blameStateOf({ ok: true, value: { kind: 'file-content', path: 'f', variant: 'binary' } }).kind, 'idle')
  assert.deepEqual(blameStateOf(refuse('not-tracked')), { kind: 'untracked' })
  assert.deepEqual(blameStateOf(refuse('blame-too-large')), { kind: 'too-large' })
  assert.deepEqual(blameStateOf(refuse('blame-stale')), { kind: 'stale' })
  assert.deepEqual(blameStateOf(refuse('blame-unavailable')), { kind: 'unavailable' })
  assert.deepEqual(blameStateOf(refuse('timeout')), { kind: 'failed' })
  assert.deepEqual(blameStateOf(refuse('git-error')), { kind: 'failed' })
  assert.deepEqual(blameStateOf(refuse('blame-disabled')), { kind: 'failed' })
  // A cancelled call says nothing: the view moved on.
  assert.deepEqual(blameStateOf(refuse('cancelled')), { kind: 'idle' })
  assert.deepEqual(blameStateOf({ ok: false, error: { code: 'transport', message: 'no connection' } }), { kind: 'failed' })
})

test('a short hash is spelled the way git spells it, and only some refusals are worth retrying', () => {
  assert.equal(blameShortHash(hash('a')), 'aaaaaaa')
  assert.equal(blameShortHash('abc'), 'abc')
  for (const state of [{ kind: 'stale' }, { kind: 'failed' }]) assert.equal(blameRetryable(state), true, state.kind)
  for (const state of [{ kind: 'idle' }, { kind: 'loading' }, { kind: 'untracked' }, { kind: 'too-large' }, { kind: 'unavailable' }]) {
    assert.equal(blameRetryable(state), false, state.kind)
  }
})
