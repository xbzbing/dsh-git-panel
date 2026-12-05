/** Real-chunk regression coverage for sanitizer stability and containment loops. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  throw new Error('scenario module: run node test/e2e/mermaid-layout.mjs instead')
}

// A page-side timer cannot interrupt a synchronous layout loop. Keep the
// deadline in Node, with the runner's browser cleanup and outer CI timeout.
async function render(page, source, name) {
  let timer
  try {
    return await Promise.race([
      page.evaluate(async (source) => {
        const children = document.body.children.length
        try {
          const svg = await window.__mermaidChunk.renderMermaid(source, 'default')
          const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
          const sink = document.createElement('div')
          sink.innerHTML = svg
          const unsafe = [doc, sink].flatMap((root) => [...root.querySelectorAll('*')].flatMap((node) => [
            ...(node.localName === 'script' ? ['script'] : []),
            ...[...node.attributes].filter((attr) => /^on/i.test(attr.name)
              || (/href$/i.test(attr.name) && /^\s*javascript:/i.test(attr.value))).map((attr) => attr.name),
          ]))
          const validSVG = doc.querySelector('parsererror') === null
            && doc.documentElement.localName === 'svg'
            && doc.documentElement.namespaceURI === 'http://www.w3.org/2000/svg'
            && sink.firstElementChild?.localName === 'svg'
          return { ok: true, svg: validSVG, unsafe, leftover: document.body.children.length - children }
        } catch (error) {
          return { ok: false, error: String(error), leftover: document.body.children.length - children }
        }
      }, source),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Mermaid ${name} timed out: possible containment loop`)), 10_000) }),
    ])
  } finally { clearTimeout(timer) }
}

export async function runMermaidSafety(page) {
  const require = createRequire(import.meta.url)
  const mermaidRequire = createRequire(require.resolve('mermaid'))
  await page.addScriptTag({ path: mermaidRequire.resolve('dompurify/purify.js') })
  const sanitized = await page.evaluate(() => {
    const input = '<form><div>{</form><form>{SAFE_SENTINEL}</form>}'
    const clean = window.DOMPurify.sanitize(input, { SAFE_FOR_TEMPLATES: true })
    const reparsed = document.createElement('div')
    reparsed.innerHTML = clean
    return {
      reconstructed: reparsed.textContent.includes('{{SAFE_SENTINEL}}'),
      control: window.DOMPurify.sanitize('<p>{{SAFE_SENTINEL}}</p>', { SAFE_FOR_TEMPLATES: true }).includes('SAFE_SENTINEL'),
    }
  })
  assert.deepEqual(sanitized, { reconstructed: false, control: false },
    'template fragments must not reassemble after sanitized string output is reparsed')

  const fixtures = [
    ['sequence', 'sequenceDiagram\nA->>B: hello'],
    ['class', 'classDiagram\nA <|-- B'],
    ['ER', 'erDiagram\nA ||--o{ B : has'],
    ['strict markup', 'flowchart TD\nA["<a href=\'javascript:alert(1)\' onclick=\'alert(1)\'>link</a>"] --> B["<script>alert(1)</script>safe"]'],
    ['state self-containment', 'stateDiagram-v2\nstate Test {\n[*] --> Thing\nTest\n}'],
    ['nested flowchart containment', 'flowchart TD\nsubgraph A\nsubgraph B\nA\nend\nend'],
    ['cross flowchart containment', 'flowchart TD\nsubgraph C\nD\nend\nsubgraph D\nC\nend'],
    ['class namespace collision', 'classDiagram\nnamespace A {\nclass A\nclass B\n}'],
  ]
  for (const [name, source] of fixtures) {
    assert.deepEqual(await render(page, source, name), { ok: true, svg: true, unsafe: [], leftover: 0 },
      `${name}: render safely within the deadline and remove the temporary host`)
  }
  // Upstream still documents an ER namespace/entity collision as a normal
  // render error. Rejection is acceptable; freezing or leaking its host is not.
  const er = await render(page, 'erDiagram\nsubgraph A\nA ||--o{ B : has\nend', 'ER namespace collision')
  assert.equal(er.leftover, 0, 'ER namespace collision releases its render host')
  if (er.ok) assert.deepEqual(er.unsafe, [])
  else assert.ok(er.error.length > 0, 'unsupported collision rejects rather than hanging')
}
