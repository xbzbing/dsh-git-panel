import { test } from 'node:test'
import assert from 'node:assert/strict'
import { highlightCode, languageForFence, languageForPath } from '../../lib/testkit.mjs'

test('languageForPath maps known extensions and rejects inherited keys', () => {
  assert.equal(languageForPath('src/index.ts'), 'typescript')
  assert.equal(languageForPath('README.MD'), 'markdown')
  assert.equal(languageForPath('.env'), 'dotenv')
  assert.equal(languageForPath('Makefile'), undefined)
  assert.equal(languageForPath('foo.constructor'), undefined)
  assert.equal(languageForPath('foo.__proto__'), undefined)
})

test('languageForFence resolves common fence aliases without prototype keys', () => {
  assert.equal(languageForFence('ts'), 'typescript')
  assert.equal(languageForFence('bash'), 'shellscript')
  assert.equal(languageForFence('json'), 'json')
  assert.equal(languageForFence('constructor'), undefined)
  assert.equal(languageForFence(undefined), undefined)
})

test('highlightCode keeps the exact code text and tokenizes comments and keywords', () => {
  const code = 'const x = 1 // note\n/* block */ const s = "a"'
  const rows = highlightCode(code, 'typescript')
  assert.ok(rows)
  assert.equal(rows.map((spans) => spans.map((span) => span.text).join('')).join('\n'), code)
  const colors = rows.flat().map((span) => span.style.color).filter((color) => color !== undefined)
  assert.ok(colors.includes('var(--shiki-token-keyword)'))
  assert.ok(colors.includes('var(--shiki-token-comment)'))
  assert.ok(colors.includes('var(--shiki-token-string)'))
})

test('highlightCode does not treat URL slashes as line comments in HTML', () => {
  const code = '<a href="https://example.com">x</a>'
  const rows = highlightCode(code, 'html')
  assert.ok(rows)
  assert.equal(rows.map((spans) => spans.map((span) => span.text).join('')).join('\n'), code)
  assert.equal(rows.flat().some((span) => span.style.color === 'var(--shiki-token-comment)'), false)
})

test('highlightCode recognizes HTML block comments and unknown language produces plain lines', () => {
  const html = highlightCode('<!-- note --><b>x</b>', 'html')
  assert.ok(html)
  assert.ok(html[0]?.some((span) => span.style.color === 'var(--shiki-token-comment)'))
  assert.equal(highlightCode('any text', ''), undefined)
})
