/**
 * markdown-text: the pure parser behind the rendered-Markdown preview.
 *
 * What is pinned here is everything a document can do to the panel before a
 * renderer ever runs: destinations that must never reach `href` / `src`
 * (WHATWG URL parsing strips tabs, line feeds and leading C0 controls, so an
 * executable scheme hides behind them), the grammar shapes that used to
 * overflow the stack or drop hard breaks, and the small helpers the block and
 * inline passes are built from.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseMarkdown, safeLink, safeImage, findBalanced, parseDestination,
  emphasisClose, isWordChar, extractFootnotes, splitTableRow, MAX_MD_DEPTH,
} from '../../lib/testkit.mjs'

/** Every node of a subtree, depth first. */
const all = (nodes, tag) => nodes.flatMap((node) => [
  ...(node.tag === tag ? [node] : []),
  ...(node.children === undefined ? [] : all(node.children, tag)),
])

/** The text a subtree renders to (leaves and inline-code bodies included). */
const textOf = (node) => node.tag === 'text' || node.children === undefined
  ? (node.text ?? '')
  : node.children.map(textOf).join('')

const countNodes = (nodes) => nodes.reduce(
  (total, node) => total + 1 + (node.children === undefined ? 0 : countNodes(node.children)), 0)

// ── C1: a destination that would execute never reaches href ─────────────────

test('link destinations that the URL parser would turn into a scheme are refused', () => {
  const payloads = [
    'java\tscript:alert(1)',          // a real TAB inside the scheme
    'java\nscript:alert(1)',          // a real LF inside the scheme
    'java\rscript:alert(1)',          // a real CR inside the scheme
    '\u0001javascript:alert(1)',      // a leading C0 control
    'java\u0000script:alert(1)',      // a NUL in the middle
    'JaVaScRiPt:alert(1)',            // case must not matter
    'data:text/html,<script>alert(1)</script>',
    'vbscript://host/payload',
    '\\evil.com',                     // a backslash reads as `//` to the parser
    '/\\evil.com',                    // so does a slash followed by one
    '\\/evil.com',
    '//evil.com',                     // protocol-relative
    'javascript:alert(1)',
    'a:b',                           // any scheme is a scheme, not a path
    'about:blank',
  ]
  for (const payload of payloads) {
    assert.equal(safeLink(payload), undefined, `refused: ${JSON.stringify(payload)}`)
  }
})

test('the angle-bracket destination form carries its payload through to the same check', () => {
  assert.equal(safeLink(parseDestination('<java\tscript:alert(1)>')), undefined, 'tab inside <>')
  assert.equal(safeLink(parseDestination('<\u0001javascript:alert(1)>')), undefined, 'control inside <>')
  const doc = parseMarkdown('[x](<java\tscript:alert(1)>)')
  assert.deepEqual(all(doc, 'a'), [], 'the document renders no link at all')
  assert.ok(textOf(doc[0]).includes('x'), 'the label survives as plain text')
  const controlled = parseMarkdown('[x](\u0001javascript:alert(1)>)')
  assert.deepEqual(all(controlled, 'a'), [], 'and so does the unbracketed control-character form')
})

test('the destinations a preview may follow all pass', () => {
  const allowed = [
    'https://example.com/a',
    'http://example.com',
    'HTTPS://EXAMPLE.COM',            // the parser lowercases the protocol
    'mailto:someone@example.com',
    './relative/path.md',
    '../up.md',
    'plain-name.md',
    'a/b.md',
    '#section',
    '?query=1',
  ]
  for (const destination of allowed) {
    assert.equal(safeLink(destination), destination, `allowed: ${destination}`)
  }
  const doc = parseMarkdown('[home](#sec)')
  const anchor = all(doc, 'a')[0]
  assert.equal(anchor.attrs.href, '#sec', 'a same-document jump keeps its target')
  assert.equal(anchor.attrs.target, undefined, 'and does not open a tab')
})

test('only web, mail and same-document destinations render as anchors', () => {
  assert.deepEqual(all(parseMarkdown('[web](https://example.com/a)'), 'a').map((a) => a.attrs.href), ['https://example.com/a'])
  assert.deepEqual(all(parseMarkdown('[mail](mailto:a@b.com)'), 'a').map((a) => a.attrs.href), ['mailto:a@b.com'])
  for (const destination of ['./relative/path.md', '../up.md', 'plain-name.md', 'a/b.md', '/rooted.md']) {
    const doc = parseMarkdown(`[local](${destination})`)
    assert.deepEqual(all(doc, 'a'), [], `${destination} has no in-panel navigation, so it stays text`)
    assert.ok(textOf(doc[0]).includes('local'), 'and its label survives')
  }
})

// ── C1: the image whitelist keeps its width, gains the same checks ──────────

test('safeImage keeps the http(s) / document-resolver surface', () => {
  const pathImages = { resolve: (destination) => (destination === 'fig.png' ? '/api/file?path=repo/fig.png' : undefined) }
  assert.equal(safeImage('https://example.com/a.png', undefined), 'https://example.com/a.png', 'http(s) passes')
  assert.equal(safeImage('http://example.com/a.jpg', undefined), 'http://example.com/a.jpg')
  assert.equal(safeImage('data:image/png;base64,AAAA', undefined), undefined, 'no data: image')
  assert.equal(safeImage('data:image/webp;base64,AAAA', undefined), undefined)
  assert.equal(safeImage('data:image/svg+xml;base64,AAAA', undefined), undefined)
  assert.equal(safeImage('data:text/html,<script>alert(1)</script>', undefined), undefined)
  assert.equal(safeImage('javascript:alert(1)', undefined), undefined, 'no script scheme')
  assert.equal(safeImage('/\\evil.png', undefined), undefined, 'no protocol-relative picture')
  assert.equal(safeImage('https://example.com/a\tb.png', undefined), undefined, 'control characters never reach src')
  assert.equal(safeImage('fig.png', pathImages), '/api/file?path=repo/fig.png', 'the document resolver wins')
  assert.equal(safeImage('other.png', pathImages), undefined, 'and without it a relative figure loads nothing')
  assert.equal(safeImage('fig.png', undefined), undefined)
  const doc = parseMarkdown('![x](data:image/svg+xml;base64,AAA)')
  assert.deepEqual(all(doc, 'img'), [], 'the document renders no picture for a refused source')
})

// ── The helpers the two passes are built from ───────────────────────────────

test('parseDestination reads the angle form verbatim and respects parens and escapes', () => {
  assert.equal(parseDestination('<foo bar.md>'), 'foo bar.md', 'the angle form keeps its spaces')
  assert.equal(parseDestination('a(b)c d'), 'a(b)c', 'a paren pair holds the spaces inside it')
  assert.equal(parseDestination('x\\(y'), 'x(y', 'an escaped paren is text')
  assert.equal(parseDestination('  spaced.md  '), 'spaced.md', 'the outside is trimmed')
  assert.equal(parseDestination('<a\\>b>'), 'a\\', 'the angle form closes at the first `>`, even an escaped one')
})

test('findBalanced walks nested pairs and skips escaped brackets', () => {
  assert.equal(findBalanced('[x]', 1, '[', ']'), 2, 'a plain pair closes at its own bracket')
  assert.equal(findBalanced('[a[b]]', 1, '[', ']'), 5, 'nested pairs balance to the outer close')
  assert.equal(findBalanced('[a[b', 1, '[', ']'), -1, 'an unclosed pair has no close')
  assert.equal(findBalanced('[a\\]]', 1, '[', ']'), 4, 'an escaped bracket does not count')
})

test('emphasisClose enforces the word boundary on the outside of `_`', () => {
  assert.equal(emphasisClose('a *b* c', '*', 2, false), 4, 'a plain marker closes')
  assert.equal(emphasisClose('x * y*', '*', 2, false), 5, 'a marker preceded by whitespace does not close')
  assert.equal(emphasisClose('a *b', '*', 2, false), -1, 'no closer at all')
  assert.equal(emphasisClose('foo_bar_end', '_', 4, true), -1, 'underscore emphasis never closes into a word')
  assert.equal(emphasisClose('_a_ ', '_', 1, true), 2, 'but does when the far side is not a word char')
  assert.equal(isWordChar('a'), true, 'letters count as word characters')
  assert.equal(isWordChar('5'), true, 'and so do digits')
  assert.equal(isWordChar(' '), false)
  assert.equal(isWordChar(undefined), false)
})

test('extractFootnotes pulls definitions out but leaves fenced examples alone', () => {
  const { lines, definitions } = extractFootnotes([
    '[^a]: the definition',
    '```',
    '[^b]: inside a fence',
    '```',
    'see [^a]',
  ])
  assert.deepEqual([...definitions], [['a', 'the definition']], 'one definition, body included')
  assert.deepEqual(lines, ['```', '[^b]: inside a fence', '```', 'see [^a]'], 'fenced lines stay body text')
})

test('splitTableRow trims cells and drops the outer pipes', () => {
  assert.deepEqual(splitTableRow('| a | b |'), ['a', 'b'])
  assert.deepEqual(splitTableRow('a | b'), ['a', 'b'], 'the outer pipes are optional')
  assert.deepEqual(splitTableRow('|single|'), ['single'], 'one column needs no padding')
})

// ── Required: hard line breaks survive collection ───────────────────────────

test('two trailing spaces and a trailing backslash both keep their hard break', () => {
  const hard = parseMarkdown('line one  \nline two')
  assert.equal(hard.length, 1)
  assert.equal(hard[0].tag, 'p')
  assert.ok(hard[0].children.some((node) => node.tag === 'br'), 'two trailing spaces are a hard break')
  assert.equal(textOf(hard[0]), 'line oneline two', 'and the marker itself is not text')

  const backslash = parseMarkdown('line one\\\nline two')
  assert.ok(backslash[0].children.some((node) => node.tag === 'br'), 'a trailing backslash is a hard break too')
  assert.equal(textOf(backslash[0]), 'line oneline two')

  const crlf = parseMarkdown('line one  \r\nline two')
  assert.ok(crlf[0].children.some((node) => node.tag === 'br'), 'CRLF documents keep their breaks')

  const soft = parseMarkdown('line one\nline two')
  assert.ok(!soft[0].children.some((node) => node.tag === 'br'), 'a plain line break is soft')
  assert.equal(textOf(soft[0]), 'line one line two')

  const single = parseMarkdown('one \ntwo')
  assert.equal(textOf(single[0]), 'one two', 'one trailing space is not text either')

  const indented = parseMarkdown('  indented line\nnext line')
  assert.ok(textOf(indented[0]).startsWith('indented line'), 'the leading indent leaves the text')
})

// ── Optional O1: a single column or single dash still splits a table ────────

test('a GFM delimiter row of any width splits a table', () => {
  const wide = parseMarkdown('| a | b |\n| --- | --- |')
  assert.equal(wide[0].tag, 'table', 'the classic two-column table')
  assert.equal(all(wide, 'th').length, 2, 'with its two header cells')

  const single = parseMarkdown('| a |\n| - |')
  assert.equal(single[0].tag, 'table', 'one column is still a table')
  assert.equal(all(single, 'th').length, 1)

  const tight = parseMarkdown('| a |\n|-|')
  assert.equal(tight[0].tag, 'table', 'and the dashes need no padding')

  const mismatch = parseMarkdown('Foo | bar\n---')
  assert.equal(mismatch[0].tag, 'h2', 'a delimiter that does not match the header is a setext underline')
  assert.equal(mismatch.length, 1, 'and nothing else')
})

// ── Optional O2: a setext underline takes the whole paragraph ───────────────

test('a setext underline turns the whole leading paragraph into one heading', () => {
  const multi = parseMarkdown('Foo\nBar\n---')
  assert.equal(multi.length, 1, 'the heading, and nothing after it')
  assert.equal(multi[0].tag, 'h2')
  assert.equal(textOf(multi[0]), 'Foo Bar', 'both lines belong to the heading')

  assert.equal(parseMarkdown('Foo\n---')[0].tag, 'h2', 'one line, one h2')
  assert.equal(parseMarkdown('Foo\n===')[0].tag, 'h1', 'equals sign is level one')
  assert.equal(parseMarkdown('Foo\n-')[0].tag, 'h2', 'a single dash is a CommonMark underline')

  const rule = parseMarkdown('Foo\n- - -')
  assert.equal(rule[0].tag, 'p', 'a spaced rule does not underline')
  assert.equal(rule[1].tag, 'hr', 'it stays a thematic break')
  assert.equal(parseMarkdown('---')[0].tag, 'hr', 'at the start of a document it is a rule')
  assert.equal(parseMarkdown('===')[0].tag, 'p', 'an orphan underline line is just text')
})

// ── Optional O3: no anchor inside an anchor, images still live ──────────────

test('a link inside a link label stays text while the badge image survives', () => {
  const nested = parseMarkdown('[outer [inner](https://b.com) tail](https://a.com)')
  const anchors = all(nested, 'a')
  assert.equal(anchors.length, 1, 'one link, not nested anchors')
  assert.equal(anchors[0].attrs.href, 'https://a.com')
  assert.ok(textOf(nested[0]).includes('[inner](https://b.com)'), 'the inner link renders as its literal text')

  const badge = parseMarkdown('[![alt](https://x/p.png)](https://a.com)')
  assert.equal(all(badge, 'a').length, 1, 'the badge is still one link')
  const pictures = all(badge, 'img')
  assert.equal(pictures.length, 1, 'with its picture inside')
  assert.equal(pictures[0].attrs.src, 'https://x/p.png')
  assert.equal(pictures[0].attrs.alt, 'alt')
})

// ── Required N1 / N2: footnote ids and footnote bodies ──────────────────────

test('a footnote cited twice keeps one reference id and one list row', () => {
  const doc = parseMarkdown('first [^x] then [^x]\n\n[^x]: the note')
  const citations = all(doc, 'a').filter((anchor) => (anchor.attrs?.href ?? '').startsWith('#gp-fn-'))
  assert.equal(citations.length, 2, 'both citations link to the note')
  assert.equal(citations.filter((anchor) => anchor.attrs.id !== undefined).length, 1,
    'but only the first one carries the scroll target')
  const section = doc.find((node) => node.tag === 'gp-footnotes')
  assert.equal(section.children.length, 1, 'and the note is listed once')
  assert.equal(section.children[0].attrs.id, 'gp-fn-x')
})

test('a footnote referenced from inside a definition stays literal text', () => {
  const doc = parseMarkdown('[^a]\n\n[^a]: body [^b]\n[^b]: second')
  const section = doc.find((node) => node.tag === 'gp-footnotes')
  assert.ok(section, 'the cited note still gets its section')
  assert.equal(section.children.length, 1, 'with only the cited note in it')
  const body = textOf(section.children[0])
  assert.ok(body.includes('[^b]'), 'the inner citation renders as its literal text')
  assert.ok(!body.includes('#gp-fn-b'), 'and links nowhere')
})

// ── Required C2: deep input parses without throwing ─────────────────────────

test('input nested past the depth cap renders as text instead of overflowing', () => {
  assert.ok(MAX_MD_DEPTH >= 8 && MAX_MD_DEPTH <= 64, `the cap is a sane small number (${MAX_MD_DEPTH})`)

  const deepQuote = parseMarkdown('>'.repeat(15000))
  assert.equal(deepQuote[0].tag, 'blockquote', 'the nesting still renders')
  assert.ok(countNodes(deepQuote) < 500, `the cap bounds the tree (${countNodes(deepQuote)} nodes)`)

  const deepList = parseMarkdown(Array.from({ length: 800 }, (_, i) => ' '.repeat(i * 2) + '- item').join('\n'))
  assert.ok(countNodes(deepList) < 500, `800 nested list levels stay bounded (${countNodes(deepList)} nodes)`)

  const deepLinks = parseMarkdown('['.repeat(5000) + 'a' + '](https://x)'.repeat(5000))
  assert.ok(countNodes(deepLinks) < 500, `5000 nested links stay bounded (${countNodes(deepLinks)} nodes)`)

  const deepEmphasis = parseMarkdown('**'.repeat(4000) + 'x' + '**'.repeat(4000))
  assert.ok(countNodes(deepEmphasis) < 8000, `a wall of markers stays linear (${countNodes(deepEmphasis)} nodes)`)
})

// ── Repeated unclosed markers scan linearly, not quadratically ─────────────

test('documents full of unclosed inline markers parse in bounded time without losing text', () => {
  const inputs = [
    ['emphasis', '*a '.repeat(16000)],
    ['underscore', '_a '.repeat(16000)],
    ['strong', '**a '.repeat(16000)],
    ['link', '[a '.repeat(16000)],
    ['image', '![a '.repeat(16000)],
    ['footnote', '[^a '.repeat(16000)],
  ]
  for (const [name, input] of inputs) {
    const started = performance.now()
    const doc = parseMarkdown(input)
    const elapsed = performance.now() - started
    const text = textOf(doc[0])
    assert.equal(doc.length, 1, `${name}: one paragraph`)
    assert.equal(text.replace(/[*_!\[\]^]/g, ''), input.replace(/[*_!\[\]^]/g, ''),
      `${name}: content characters survive`)
    assert.ok(text.includes(input.slice(-4096)),
      `${name}: once the scan budget is spent the tail stays literal text`)
    assert.ok(elapsed < 1500, `${name}: ${input.length} bytes parse in <1500ms (took ${elapsed.toFixed(1)}ms)`)
  }
})
