/**
 * The wrap caps decide whether a source view may leave its virtualized grid for
 * flow layout — the difference between mounting a screenful of rows and
 * mounting every line of a file. Both caps are conjunctive: either one exceeded
 * keeps the grid.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { wrapCapOk, MAX_WRAP_LINES, MAX_WRAP_BYTES } from '../../lib/testkit.mjs'

/** Content of `bytes` characters, all on one line. */
const contentOf = (bytes) => 'x'.repeat(bytes)

test('wrapping needs both the line count and the size under their caps', () => {
  assert.equal(wrapCapOk(contentOf(10), 10), true, 'an ordinary file wraps')
  assert.equal(wrapCapOk(contentOf(10), MAX_WRAP_LINES), true, 'exactly at the line cap still wraps')
  assert.equal(wrapCapOk(contentOf(MAX_WRAP_BYTES), 10), true, 'exactly at the byte cap still wraps')
  assert.equal(wrapCapOk(contentOf(10), MAX_WRAP_LINES + 1), false, 'one line over the cap refuses — a long file would mount whole')
  assert.equal(wrapCapOk(contentOf(MAX_WRAP_BYTES + 1), 10), false, 'one byte over refuses — 5000-char lines cost the same layout work')
})

test('a huge file that is also huge stays refused (no accidental escape)', () => {
  assert.equal(wrapCapOk(contentOf(MAX_WRAP_BYTES + 1), MAX_WRAP_LINES + 1), false)
})

test('the byte cap counts UTF-8 bytes rather than UTF-16 code units', () => {
  // 349,525 CJK characters are 1,048,575 UTF-8 bytes (under 1 MiB); one more
  // crosses the cap even though the string length is still far below it.
  const cjkUnder = '你'.repeat(Math.floor(MAX_WRAP_BYTES / 3))
  const cjkOver = cjkUnder + '你'
  assert.equal(new TextEncoder().encode(cjkUnder).byteLength, MAX_WRAP_BYTES - 1)
  assert.equal(wrapCapOk(cjkUnder, 10), true, 'CJK just under the byte cap still wraps')
  assert.equal(wrapCapOk(cjkOver, 10), false, 'CJK over the byte cap is refused despite its shorter UTF-16 length')

  // 262,144 emoji are exactly 1 MiB in UTF-8 but only half that many code units.
  const emojiExact = '😀'.repeat(MAX_WRAP_BYTES / 4)
  assert.equal(emojiExact.length, MAX_WRAP_BYTES / 2)
  assert.equal(new TextEncoder().encode(emojiExact).byteLength, MAX_WRAP_BYTES)
  assert.equal(wrapCapOk(emojiExact, 10), true, 'exactly at the UTF-8 byte cap still wraps (<=)')
  assert.equal(wrapCapOk(emojiExact + '😀', 10), false, 'one code point over the byte cap refuses')
  assert.equal(wrapCapOk(emojiExact + 'x', 10), false, 'one extra byte over the byte cap refuses')
})
