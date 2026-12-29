/**
 * The stylesheet's assembly, not its contents.
 *
 * The sheet is nine modules concatenated in a fixed order, and that order IS the
 * cascade: later modules deliberately override earlier ones. So dropping a
 * module from the array, reordering two of them, or changing the separator
 * silently changes which rule wins while every e2e runner stays green — geometry
 * assertions only cover the rules they happen to measure.
 *
 * This test pins the three things a refactor can break without any visual test
 * noticing: the parts exist, they are joined in the declared order, and the
 * assembly is exactly that join (nothing appended or dropped around them). It
 * deliberately does not hash the sheet — a golden hash would fail on every
 * legitimate rule edit and be updated mechanically, which trains the guard away.
 * Content regressions are covered by the e2e geometry assertions instead
 * (`changes-diff-modal` for the diff card, `sidebar-tab` for the stacked
 * divider, `stacked-detail-sticky` for the pinned summary).
 *
 * Pure design constants are deliberately not pinned: the stacked divider's
 * 5px hit area can move by a few pixels (its visible hairline, its full width
 * and its collapse-to-zero are all asserted) and that is a taste parameter, not
 * an invariant. Copying it here would only teach the next reader to update the
 * number whenever they nudge the padding.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { CSS_PARTS, STYLESHEET } from '../../lib/testkit.mjs'

const cssDir = fileURLToPath(new URL('../../src/client/css/', import.meta.url))

/** The template literal inside one module file, verbatim. */
function moduleLiteral(name) {
  const source = readFileSync(`${cssDir}${name}.ts`, 'utf8')
  const anchor = 'export const CSS = `'
  const open = source.indexOf(anchor)
  assert.ok(open >= 0, `css/${name}.ts must export its sheet as a template literal`)
  const start = open + anchor.length - 1
  const end = source.lastIndexOf('`')
  assert.ok(start >= 0 && end > start, `css/${name}.ts must hold one template literal`)
  return source.slice(start + 1, end)
}

/** Cascade order: base first, layout overrides last. */
const ORDER = ['base', 'controls', 'overview', 'changes', 'diff', 'modal', 'actions', 'config', 'info-tip', 'layout', 'repos', 'stacked']

test('the sheet is exactly the declared modules, in cascade order', () => {
  assert.deepEqual(CSS_PARTS.map(([name]) => name), ORDER)
})

test('the local UI sheet styles with host tokens instead of hardcoded colours', () => {
  const controls = moduleLiteral('controls')
  const tokens = new Set([...controls.matchAll(/var\((--(?:dsw|ds)-[a-z0-9-]+)/g)].map((match) => match[1]))
  for (const token of ['--dsw-alias-link', '--dsw-alias-tooltip-bg', '--dsw-alias-tooltip-label', '--dsw-elevation-soft']) {
    assert.ok(tokens.has(token), `controls.ts must keep using ${token}`)
  }
  assert.deepEqual(controls.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g) ?? [], [], 'controls.ts must not hardcode a colour')
})

test('each entry is bound to the module file it names (not just labelled)', () => {
  // Names and order alone would pass if two modules were swapped on the same
  // labels — the cascade would change with every assertion still green. Compare
  // the built value against the source file's own literal.
  for (const [name, part] of CSS_PARTS) {
    assert.equal(part, moduleLiteral(name), `CSS_PARTS['${name}'] must be css/${name}.ts`)
  }
})

test('every module carries rules and its own section boundary', () => {
  for (const [name, part] of CSS_PARTS) {
    assert.ok(part.trim().length > 0, `${name} must not be empty`)
    // Each module's literal starts and ends with a newline, which is what keeps
    // one blank line between sections after a plain join.
    // Exactly one newline on each side — the join depends on it: a second one
    // would widen the gap between sections, none at all would weld two
    // sections onto one line (which happens to still parse, hiding the bug).
    assert.equal(part[0], '\n', `${name} must start with a newline`)
    assert.notEqual(part[1], '\n', `${name} must not start with a blank line`)
    assert.equal(part[part.length - 1], '\n', `${name} must end with a newline`)
    assert.notEqual(part[part.length - 2], '\n', `${name} must not end with a blank line`)
  }
})

test('the assembled sheet is the join of the parts, nothing around them', () => {
  assert.equal(STYLESHEET, CSS_PARTS.map(([, part]) => part).join(''))
  assert.ok(STYLESHEET.startsWith(CSS_PARTS[0][1]), 'the sheet starts with the first module')
  assert.ok(STYLESHEET.endsWith(CSS_PARTS[CSS_PARTS.length - 1][1]), 'and ends with the last one')
})

test('the module boundaries are the declared ones, with no overlap or gap', () => {
  // Walk the sheet: each module must start exactly where the previous ended.
  let at = 0
  for (const [name, part] of CSS_PARTS) {
    assert.equal(STYLESHEET.slice(at, at + part.length), part, `${name} must sit at offset ${at}`)
    at += part.length
  }
  assert.equal(at, STYLESHEET.length, 'the parts must cover the whole sheet')
})

test('the assembled sheet is syntactically closed: comments and blocks balance', () => {
  // A comment opener typed as `/ *`, or a comment left unclosed, does not throw:
  // the CSS parser skips from the bad token to the next `*/` — or to the end of
  // the sheet — and every rule after it silently stops existing. The per-module
  // checks above cannot see that (the literal is still intact), and a geometry
  // assertion only notices if it happens to measure a swallowed rule. So the
  // sheet is walked the way the parser walks it.
  assert.equal(STYLESHEET.includes('/ *'), false, 'no comment opener with a space in it')
  let inComment = false
  let depth = 0
  for (let i = 0; i < STYLESHEET.length; i++) {
    const pair = STYLESHEET.slice(i, i + 2)
    if (!inComment && pair === '/*') { inComment = true; i += 1; continue }
    if (inComment && pair === '*/') { inComment = false; i += 1; continue }
    if (inComment) continue
    const char = STYLESHEET[i]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      assert.ok(depth >= 0, `a closing brace at offset ${i} has no opener`)
    }
  }
  assert.equal(inComment, false, 'every comment opener has its closer')
  assert.equal(depth, 0, 'every rule block is closed')
})

test('a module cannot silently swallow another (each part appears once)', () => {
  for (const [name, part] of CSS_PARTS) {
    const needle = part.trim()
    const first = STYLESHEET.indexOf(needle)
    assert.ok(first >= 0, `${name}'s body must be in the sheet`)
    assert.equal(STYLESHEET.indexOf(needle, first + 1), -1, `${name}'s body must appear exactly once`)
  }
})

test('disabled toolbar controls leave hover hit-testing to their tooltip anchor', () => {
  assert.match(STYLESHEET, /\.gp-tip-wrap>button:disabled\{pointer-events:none\}/,
    'file/edit/find buttons use the same disabled-anchor contract as Git action buttons')
})

test('press feedback keeps its bubble styles without the unused repository information rules', () => {
  for (const selector of ['.gp-tip', '.gp-tip__note', '.gp-tip--sb', '.gp-tip--center']) {
    assert.ok(STYLESHEET.includes(`${selector}{`), `${selector} still styles press feedback and pill notices`)
  }
  assert.doesNotMatch(STYLESHEET, /\.gp-tip__(?:lines|line|ic|text|sep|path)\b/,
    'repository information is plain text and has no icon-led bubble markup')
})

test('the Files refresh tooltip anchor owns trailing alignment, not its inner button', () => {
  assert.match(STYLESHEET, /\.gp-files__refresh-slot\{[^}]*flex:none;[^}]*margin-left:auto[;}]/,
    'the real status-bar flex item stays right-aligned without a browse-root trigger')
  const refresh = STYLESHEET.match(/\.gp-files__refresh\{([^}]*)\}/)?.[1]
  assert.ok(refresh, 'the refresh control retains its own appearance rule')
  assert.doesNotMatch(refresh, /margin-left:auto/,
    'alignment belongs to the tooltip anchor in both public-tooltip and native-title hosts')
})
