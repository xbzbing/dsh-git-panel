/** Distribution keeps upstream attributions that bundling may otherwise strip. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const require = createRequire(import.meta.url)
const read = (path) => readFileSync(resolve(ROOT, path), 'utf8')
const mermaidRoot = resolve(dirname(require.resolve('mermaid')), '..')
const elkRoot = resolve(dirname(require.resolve('elkjs')), '..')
const licenses = [
  'third-party-licenses/mermaid-LICENSE.txt',
  'third-party-licenses/mermaid-THIRD_PARTY_NOTICES.txt',
  'third-party-licenses/elkjs-LICENSE.md',
  'third-party-licenses/Apache-2.0.txt',
  'third-party-licenses/codemirror-LICENSE.txt',
]

test('upstream Mermaid and ELK licenses and notices are retained verbatim', () => {
  assert.equal(read(licenses[0]), readFileSync(resolve(mermaidRoot, 'LICENSE'), 'utf8'))
  assert.equal(read(licenses[1]), readFileSync(resolve(mermaidRoot, 'THIRD_PARTY_NOTICES'), 'utf8'))
  assert.equal(read(licenses[2]), readFileSync(resolve(elkRoot, 'LICENSE.md'), 'utf8'))
  assert.match(read(licenses[3]), /END OF TERMS AND CONDITIONS[\s\S]*APPENDIX/)
  for (const name of ['@codemirror/view', '@codemirror/search']) {
    const root = resolve(dirname(require.resolve(name)), '..')
    assert.equal(read(licenses[4]), readFileSync(resolve(root, 'LICENSE'), 'utf8'))
  }
  const notices = read('THIRD_PARTY_NOTICES.md')
  const lock = JSON.parse(read('package-lock.json'))
  for (const name of ['mermaid', 'dompurify', 'elkjs']) {
    assert.ok(notices.includes(lock.packages[`node_modules/${name}`].version), `${name}: source notice names the installed version`)
  }
  assert.match(notices, /corresponding source code is available under EPL-2\.0/)
  for (const year of [2017, 2021]) assert.ok(notices.includes(`Copyright (c) ${year} Kiel University and others.`))
  assert.match(notices, /codeload\.github\.com\/kieler\/elkjs\/zip\/[a-f0-9]{40}/)
  assert.match(notices, /codeload\.github\.com\/eclipse-elk\/elk\/zip\/[a-f0-9]{40}/)
})

test('manifest and archive gate require the attribution and license files', () => {
  const manifest = JSON.parse(read('package.json'))
  assert.ok(manifest.files.includes('THIRD_PARTY_NOTICES.md'))
  assert.ok(manifest.files.includes('third-party-licenses/'))
  const gate = read('scripts/assert-pack.mjs').match(/const REQUIRED = \[[\s\S]*?\n\]/)?.[0] ?? ''
  for (const file of ['THIRD_PARTY_NOTICES.md', ...licenses]) {
    assert.ok(gate.includes(`'${file}'`), `the packed-tree gate requires ${file}`)
  }
})

test('the bundled Mermaid code retains attribution and a source-availability pointer', () => {
  const bundle = read('lib/client.mermaid.js')
  for (const marker of ['2026 kepano', '2017 Kiel University', '2021 Kiel University', 'EPL-2.0', 'THIRD_PARTY_NOTICES.md']) {
    assert.ok(bundle.includes(marker), `the distributed bundle retains ${marker}`)
  }
  assert.ok(read('lib/client.editor.js').includes('third-party-licenses/codemirror-LICENSE.txt'),
    'the editor chunk retains its attribution pointer')
})
