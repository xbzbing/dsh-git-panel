/**
 * Column set of the wide commit row.
 *
 * Invariants: no tier overflows the measured width (the graph and subject tracks
 * are shrinkable), the row sheds the author before the hash, and the date track
 * closes every tier. The constants are checked against the CSS they mirror — a
 * drift makes every threshold wrong at once and nothing else would notice.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  COMMIT_AUTHOR_W, COMMIT_GRAPH_COMFORT_LANES, COMMIT_GAP, COMMIT_HASH_W, COMMIT_ROW_PAD, COMMIT_SUBJECT_COMFORT,
  CSS_PARTS, GRAPH_LANE_W, commitColumns, compactGraphWidth,
} from '../../lib/testkit.mjs'

const GRAPH = GRAPH_LANE_W
const TIME = 58
const five = GRAPH + COMMIT_SUBJECT_COMFORT + COMMIT_HASH_W + COMMIT_AUTHOR_W + TIME + 4 * COMMIT_GAP + COMMIT_ROW_PAD
const four = GRAPH + COMMIT_SUBJECT_COMFORT + COMMIT_HASH_W + TIME + 3 * COMMIT_GAP + COMMIT_ROW_PAD
/** Width the tracks claim when nothing shrinks. */
const claimed = (template) => template.split(' ').reduce((sum, part) => sum + (Number.parseFloat(part) || 0), 0)
  + (template.split(' ').length - 1) * COMMIT_GAP + COMMIT_ROW_PAD
const trackCount = (template) => template.split(' ').length

test('a wide enough list keeps all five columns', () => {
  const full = commitColumns(five, GRAPH, TIME)
  assert.deepEqual({ showHash: full.showHash, showAuthor: full.showAuthor }, { showHash: true, showAuthor: true })
  assert.equal(trackCount(full.template), 5)
  assert.equal(commitColumns(2000, GRAPH, TIME).showAuthor, true, 'a wide list is not degraded')
})

test('the author goes first, then the hash — the date never', () => {
  const mid = commitColumns(four, GRAPH, TIME)
  assert.deepEqual({ showHash: mid.showHash, showAuthor: mid.showAuthor }, { showHash: true, showAuthor: false })
  assert.equal(trackCount(mid.template), 4)

  const narrow = commitColumns(four - 1, GRAPH, TIME)
  assert.deepEqual({ showHash: narrow.showHash, showAuthor: narrow.showAuthor }, { showHash: false, showAuthor: false })
  assert.equal(trackCount(narrow.template), 3)
  assert.match(narrow.template, new RegExp(`${TIME}px$`), 'the date track closes every tier')
})

test('every tier fits the width that chose it, and its fixed tracks can give way', () => {
  // The bug was an overflowing grid: the date column ended up past the row's
  // right edge, outside the selection fill. Every tier must therefore (a) be
  // chosen only above its comfort width and (b) consist of shrinkable tracks, so
  // rounding or a wider graph cannot push the row out.
  // 150 is the CSS floor of the history column (`.gp-col--mid{min-width:150px}`),
  // tested against below.
  for (const available of [five, four, 460, 300, 240, 200, 150]) {
    const columns = commitColumns(available, GRAPH, TIME)
    assert.match(columns.template, /minmax\(0,1fr\)/, `${available}: the subject absorbs the remainder`)
    // `claimed` sums only the tracks that cannot shrink (the graph and the
    // subject parse as 0): that floor is the widest the row can be at its most
    // compressed, and it must still fit.
    assert.ok(claimed(columns.template) <= Math.max(available, COMMIT_ROW_PAD),
      `${available}: template ${columns.template} floors at ${claimed(columns.template)}`)
    if (columns.showAuthor) assert.ok(available >= five, `${available}: five columns only above their comfort width`)
    else if (columns.showHash) assert.ok(available >= four, `${available}: four columns only above their comfort width`)
  }
})

/** The graph track's max parsed out of a template, and the subject it leaves. */
const graphTrack = (template) => Number(/minmax\(0,([\d.]+)px\)/.exec(template)[1])
const subjectWidth = (template, available, fixed = 0, count = 3) =>
  available - graphTrack(template) - fixed - TIME - (count - 1) * COMMIT_GAP - COMMIT_ROW_PAD

test('the graph track yields the row to the subject floor and the date', () => {
  // A graph wider than the column would take its full max and leave the subject
  // track at 0px. In the three-column tier there is no column left to drop, so
  // the graph gives way exactly down to the subject's comfort floor.
  const wideGraph = 20 * GRAPH
  const available = 460
  const columns = commitColumns(available, wideGraph, TIME)
  assert.equal(columns.showHash, false)
  assert.equal(columns.showAuthor, false)
  assert.equal(trackCount(columns.template), 3)
  assert.equal(subjectWidth(columns.template, available), COMMIT_SUBJECT_COMFORT)
  assert.equal(graphTrack(columns.template), available - TIME - COMMIT_SUBJECT_COMFORT - 2 * COMMIT_GAP - COMMIT_ROW_PAD)
  assert.match(columns.template, new RegExp(`${TIME}px$`), 'the date track closes the tier')
})

test('an oversized graph never collapses the subject to zero', () => {
  // A many-branch repo can open 30+ lanes on an older page. Taking the graph's
  // full max leaves the subject track at 0px: the commit message disappears
  // while the graph and the date stay (observed on a 205-branch checkout). The
  // three-column tier has no hash/author left to drop, so the graph must shrink
  // and leave the subject at least its comfort width.
  const wideGraph = 33 * GRAPH
  for (const available of [460, 400, 350, 300, 200, 150]) {
    const columns = commitColumns(available, wideGraph, TIME)
    assert.equal(columns.showHash, false)
    assert.equal(columns.showAuthor, false)
    assert.equal(trackCount(columns.template), 3)
    const floor = Math.min(COMMIT_SUBJECT_COMFORT, Math.max(0, available - TIME - 2 * COMMIT_GAP - COMMIT_ROW_PAD))
    assert.ok(subjectWidth(columns.template, available) >= floor - 0.001,
      `${available}: the subject keeps its floor (${subjectWidth(columns.template, available)} < ${floor})`)
    assert.ok(graphTrack(columns.template) <= wideGraph, `${available}: the graph never grows past its lanes`)
  }
})

test('a huge graph keeps the columns its comfort reserve allows, then grows with the row', () => {
  const wideGraph = 44 * GRAPH
  const columns = commitColumns(650, wideGraph, TIME)
  assert.equal(columns.showHash, true)
  assert.equal(columns.showAuthor, true)
  assert.equal(trackCount(columns.template), 5)
  const fixed = COMMIT_HASH_W + COMMIT_AUTHOR_W
  assert.equal(subjectWidth(columns.template, 650, fixed, 5), COMMIT_SUBJECT_COMFORT)
  assert.equal(graphTrack(columns.template), 650 - TIME - fixed - COMMIT_SUBJECT_COMFORT - 4 * COMMIT_GAP - COMMIT_ROW_PAD)
  assert.ok(graphTrack(columns.template) > COMMIT_GRAPH_COMFORT_LANES * GRAPH,
    'the track uses room beyond the 15-lane tier reserve')

  const full = commitColumns(1200, wideGraph, TIME)
  assert.equal(trackCount(full.template), 5)
  assert.equal(graphTrack(full.template), wideGraph, 'a wide row shows every loaded lane')
  assert.equal(subjectWidth(full.template, 1200, fixed, 5),
    1200 - wideGraph - fixed - TIME - 4 * COMMIT_GAP - COMMIT_ROW_PAD)
})

test('compact rows give the graph a width-aware track and keep the text floor', () => {
  const wideGraph = 44 * GRAPH
  const chrome = COMMIT_GAP + COMMIT_ROW_PAD
  assert.equal(compactGraphWidth(1200, wideGraph), wideGraph)
  assert.equal(compactGraphWidth(300, wideGraph), 300 - COMMIT_SUBJECT_COMFORT - chrome)
  assert.equal(compactGraphWidth(150, wideGraph), 150 - COMMIT_SUBJECT_COMFORT - chrome)
  assert.equal(compactGraphWidth(120, wideGraph), 0)
  assert.equal(compactGraphWidth(0, wideGraph), COMMIT_GRAPH_COMFORT_LANES * GRAPH)
})

test('the row floor fits the narrowest history column the layout allows', () => {
  // The date and the hash cannot shrink below their tracks, so the compressed
  // row bottoms out at date + gaps + padding. That floor must still fit the
  // column's own minimum, or the narrowest legal panel would clip the date.
  const overview = CSS_PARTS.find(([name]) => name === 'overview')
  const mid = /\.gp-col--mid\{([^}]*)\}/.exec(overview[1])
  assert.ok(mid !== null, 'the history column still declares its floor')
  const floor = Number(/\.gp-col--mid\{[^}]*min-width:(\d+)px/.exec(overview[1])?.[1])
  assert.ok(floor > 0, 'min-width is a pixel value')
  assert.ok(claimed(commitColumns(floor, GRAPH, TIME).template) <= floor,
    `the three-column floor is ${claimed(commitColumns(floor, GRAPH, TIME).template)} in a ${floor}px column`)
  // A wide graph is what would break it: it must still fit at the floor.
  assert.ok(claimed(commitColumns(floor, 12 * GRAPH, TIME).template) <= floor, 'a twelve-lane graph fits the floor too')
})

test('an unmeasured list keeps the full set', () => {
  for (const available of [0, Number.NaN, -5]) {
    const columns = commitColumns(available, GRAPH, TIME)
    assert.equal(columns.showAuthor, true)
    assert.equal(trackCount(columns.template), 5)
  }
})

test('the track count matches the flags', () => {
  // Hand-editing a template without its flags would leave a track with no cell
  // (or a cell with no track), which the row renders as an empty column.
  for (const available of [2000, five, four, 300, 150, 0]) {
    const columns = commitColumns(available, GRAPH, TIME)
    assert.equal(trackCount(columns.template), 3 + Number(columns.showHash) + Number(columns.showAuthor), `${available}: ${columns.template}`)
  }
})

test('the constants match the row rule they mirror', () => {
  const overview = CSS_PARTS.find(([name]) => name === 'overview')
  assert.ok(overview !== undefined)
  // Anchor on the standalone rule: `.gp-history__vrow>.gp-commit-row` comes first
  // and carries neither the gap nor the table's padding.
  const row = /(?:^|\n)\.gp-commit-row\{([^}]*)\}/.exec(overview[1])
  assert.ok(row !== null, '.gp-commit-row is still declared')
  const gap = /gap:(\d+)px/.exec(row[1])
  const padding = /padding:0 (\d+)px/.exec(row[1])
  assert.ok(gap !== null && padding !== null, 'the row still sets its gap and horizontal padding')
  assert.equal(Number(gap[1]), COMMIT_GAP)
  assert.equal(Number(padding[1]) * 2, COMMIT_ROW_PAD)
})
