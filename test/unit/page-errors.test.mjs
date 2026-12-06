import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { watchPageErrors } from '../e2e/page-errors.mjs'

test('browser console guard records warnings, errors and page exceptions without text filtering', () => {
  const page = new EventEmitter()
  const errors = []
  watchPageErrors(page, errors)
  const message = (type, text) => ({ type: () => type, text: () => text })
  page.emit('console', message('log', 'diagnostic'))
  page.emit('console', message('info', 'informational'))
  page.emit('console', message('warning', 'chunk load failed: unexpected warning'))
  page.emit('console', message('error', 'render failed'))
  page.emit('pageerror', new Error('uncaught failure'))
  assert.deepEqual(errors, [
    'warning: chunk load failed: unexpected warning',
    'error: render failed',
    'pageerror: uncaught failure',
  ])
  assert.throws(() => assert.deepEqual(errors, []), { code: 'ERR_ASSERTION' }, 'warnings must fail a clean-console assertion')
})

test('browser console guard keeps independent pages isolated', () => {
  const left = new EventEmitter()
  const right = new EventEmitter()
  const leftErrors = []
  const rightErrors = []
  watchPageErrors(left, leftErrors)
  watchPageErrors(right, rightErrors)
  left.emit('console', { type: () => 'warning', text: () => 'left only' })
  assert.deepEqual(leftErrors, ['warning: left only'])
  assert.deepEqual(rightErrors, [])
})
