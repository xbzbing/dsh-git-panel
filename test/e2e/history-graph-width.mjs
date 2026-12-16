/**
 * A later history page must not squeeze the commit message out of the row, and
 * a wide row must still show every graph lane the loaded history opened.
 *
 * A branch-heavy checkout can open dozens of graph lanes only after scrolling
 * far enough to load another page (observed: 44 lanes on page 2, 205 branches).
 * The graph column used to reserve `lanes × 14px` with no bound; at the history
 * column's real width that took the whole row, left the subject track at 0px,
 * and dropped hash/author — scrolling back up showed graph + date with no text.
 * The graph track now follows the space left after the subject's floor (and the
 * columns the width allows), while the SVG still covers all loaded lanes.
 */
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const GRAPH_LANE_W = 14
const OCTOPUS_PARENTS = 44
const SUBJECT_COMFORT = 100
const PAGE = 100

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 } })
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()) })
  await page.goto(new URL('./harness.html', import.meta.url).href)
  for (const file of ['client.js', 'mock-rpc.mjs']) {
    await page.addScriptTag({ path: fileURLToPath(new URL(file, import.meta.url)) })
  }
  await page.evaluate(({ pageSize, parentsCount }) => {
    const hash = (n) => n.toString(16).padStart(8, '0').repeat(5)
    // Page 1 is a linear chain (one lane). Commit 100, on page 2, is a 44-parent
    // octopus merge: only then does the loaded window open 44 lanes.
    const commits = []
    for (let i = 0; i < pageSize; i++) {
      commits.push({ hash: hash(i), shortHash: hash(i).slice(0, 7), subject: `Commit ${i}`, author: 'Tester', dateIso: new Date(Date.now() - i * 60_000).toISOString(), parents: [hash(i + 1)], refs: [] })
    }
    const parents = Array.from({ length: parentsCount }, (_, i) => hash(pageSize + 1 + i))
    commits.push({ hash: hash(pageSize), shortHash: hash(pageSize).slice(0, 7), subject: 'Octopus merge opens many lanes', author: 'Tester', dateIso: new Date(Date.now() - pageSize * 60_000).toISOString(), parents, refs: [] })
    for (let i = 0; i < parents.length; i++) {
      const n = pageSize + 1 + i
      commits.push({ hash: hash(n), shortHash: hash(n).slice(0, 7), subject: `Side commit ${i}`, author: 'Tester', dateIso: new Date(Date.now() - n * 60_000).toISOString(), parents: [], refs: [] })
    }
    commits[0].refs = [{ kind: 'branch', name: 'main', head: true }]
    const { connection } = window.createGitPanelMock({
      root: '/mock/graph-width', branch: 'main', head: commits[0].shortHash, remote: null,
      dirty: false, unborn: false, changes: [], ahead: 0, behind: 0, hasUpstream: false,
      refreshIntervalMs: 0, checkedAt: Date.now(),
      stats: { fileCount: 0, staged: 0, modified: 0, untracked: 0, insertions: 0, deletions: 0, lastChangeAt: null, headCommittedAt: null },
    })
    const control = { pages: [], pending: [], commits }
    window.graphWidth = control
    const call = connection.rpc.call
    connection.rpc.call = (channel, endpoint, payload) => {
      const query = payload?.args?.request?.query
      if (endpoint !== 'dbGitPanel/query' || query?.kind !== 'history') return call(channel, endpoint, payload)
      const { skip, limit } = query
      const reply = { ok: true, value: { ok: true, value: { kind: 'history', total: control.commits.length, commits: control.commits.slice(skip, skip + limit), pathSearchSupported: true } } }
      control.pages.push({ skip, limit })
      return new Promise((resolve) => control.pending.push({ skip, resolve: () => resolve(reply) }))
    }
    const slots = {}
    const ctx = {
      get: (key) => key === 'connection' ? connection : undefined,
      on: () => () => {}, effect: (cb) => cb(), inject: (_deps, cb) => cb(ctx),
      slots: { inject: (_name, cb) => cb(), register: (reg, component) => { slots[reg.name] = component; return () => {} } },
      locale: { register: () => () => {}, bind: () => (key) => key },
    }
    window.__getLoaded().apply(ctx)
    const panel = document.getElementById('panel')
    panel.style.width = '1200px'
    panel.style.height = '720px'
    window.ReactDOM.createRoot(panel).render(slots['conversation.view']({ sessionId: 'graph-width' }))
  }, { pageSize: PAGE, parentsCount: OCTOPUS_PARENTS })

  const list = page.locator('.gp-history__list')
  const release = (skip) => page.evaluate((skip) => {
    const pending = window.graphWidth.pending.find((entry) => entry.skip === skip)
    if (pending === undefined) throw new Error(`no pending history request for skip ${skip}`)
    pending.resolve()
  }, skip)
  const waitForRequest = (skip) => page.waitForFunction((skip) => window.graphWidth.pending.some((entry) => entry.skip === skip), skip)
  const scrollEnd = () => list.evaluate((el) => { el.scrollTop = el.scrollHeight })
  const waitForSubject = (text) => page.waitForFunction((text) =>
    [...document.querySelectorAll('.gp-history__list .gp-commit-subject')].some((el) => el.textContent?.includes(text)), text)
  const measure = () => page.evaluate(() => {
    const listEl = document.querySelector('.gp-history__list')
    const row = listEl.querySelector('.gp-commit-row')
    const graph = row.querySelector('.gp-graph-cell')
    const subject = row.querySelector('.gp-commit-subject')
    const date = row.querySelector('.gp-commit-date')
    const subjectRange = document.createRange()
    subjectRange.selectNodeContents(subject)
    return {
      scrollTop: listEl.scrollTop,
      pages: window.graphWidth.pages.map(({ skip }) => skip),
      graphW: graph.getBoundingClientRect().width,
      svgW: Number(row.querySelector('.gp-graph-svg')?.getAttribute('width') ?? 0),
      subjectW: subject.getBoundingClientRect().width,
      subjectTextW: subjectRange.getBoundingClientRect().width,
      subjectText: subject.textContent,
      hasHash: row.querySelector('.gp-commit-hash') !== null,
      dateW: date.getBoundingClientRect().width,
      tracks: getComputedStyle(row).gridTemplateColumns.split(' ').length,
      listOverflow: listEl.scrollWidth - listEl.clientWidth,
    }
  })

  await waitForRequest(0)
  await release(0)
  await page.waitForFunction(() => document.querySelectorAll('.gp-history__list .gp-commit-row').length > 0)
  const before = await measure()
  assert.deepEqual(before.pages, [0], 'first page only')
  assert.equal(before.tracks, 5, 'one lane keeps all five columns')
  assert.ok(before.subjectW >= SUBJECT_COMFORT, `first page keeps a readable subject (${before.subjectW})`)
  assert.equal(before.graphW, GRAPH_LANE_W, 'one-lane graph takes one lane')
  assert.equal(before.svgW, GRAPH_LANE_W, 'the SVG covers the real lane count')

  // Load page 2: commit 100 opens 44 lanes. Release the request explicitly and
  // wait for the list to grow and a page-2 row to render before scrolling back
  // to the top, where the old column sizing showed the bug.
  const firstHeight = await list.evaluate((el) => el.scrollHeight)
  await scrollEnd()
  await waitForRequest(100)
  await release(100)
  await page.waitForFunction((height) => document.querySelector('.gp-history__list').scrollHeight > height, firstHeight)
  await scrollEnd()
  await waitForSubject('Side commit 43')
  await list.evaluate((el) => { el.scrollTop = 0 })
  await page.waitForFunction(() => document.querySelector('.gp-history__list')?.scrollTop === 0)
  await waitForSubject('Commit 0')
  const after = await measure()
  assert.deepEqual(after.pages, [0, 100], 'the second page was loaded')
  assert.equal(after.scrollTop, 0, 'the list is back at the top')
  assert.equal(after.tracks, 5, 'the graph budget still leaves the full column set')
  assert.ok(after.hasHash, 'the hash stays')
  assert.ok(after.subjectText.includes('Commit 0'), `the top row is still the first commit (${after.subjectText})`)
  assert.ok(after.subjectW >= SUBJECT_COMFORT - 0.001, `the subject keeps its comfort width after page 2 (${after.subjectW}px)`)
  assert.ok(after.subjectTextW > 0, 'the subject text is actually laid out, not zero-width')
  assert.equal(after.svgW, OCTOPUS_PARENTS * GRAPH_LANE_W, 'the SVG draws every loaded lane')
  assert.ok(after.graphW < after.svgW, 'the cell clips the full SVG when the row is narrow')
  assert.ok(after.graphW <= OCTOPUS_PARENTS * GRAPH_LANE_W + 0.5, 'the graph column never exceeds the loaded lanes')
  assert.ok(after.listOverflow <= 0, 'the row never overflows the history list')

  // A wide history column must show all 44 lanes: the column budget follows the
  // available width instead of stopping at the 15-lane tier reserve.
  await page.evaluate(() => { document.getElementById('panel').style.width = '2600px' })
  await page.waitForFunction((expected) => {
    const cell = document.querySelector('.gp-history__list .gp-graph-cell')
    return cell !== null && Math.abs(cell.getBoundingClientRect().width - expected) < 0.5
  }, OCTOPUS_PARENTS * GRAPH_LANE_W)
  const wide = await measure()
  assert.equal(wide.tracks, 5, 'the wide panel keeps all five columns')
  assert.ok(wide.hasHash, 'the wide panel keeps the hash')
  assert.ok(wide.subjectW >= SUBJECT_COMFORT - 0.001, `the wide panel still gives the subject room (${wide.subjectW}px)`)
  assert.ok(Math.abs(wide.graphW - OCTOPUS_PARENTS * GRAPH_LANE_W) < 0.5, `the wide graph column shows every lane (${wide.graphW}px)`)
  assert.equal(wide.svgW, OCTOPUS_PARENTS * GRAPH_LANE_W, 'the wide SVG covers every lane')
  assert.ok(wide.listOverflow <= 0, 'the wide row never overflows the history list')
  assert.deepEqual(errors, [], 'graph-width fixture has no frontend errors')
  console.log('history graph width: PASS', JSON.stringify({ before: before.graphW, after: after.graphW, wide: wide.graphW, subject: after.subjectW }))
} finally {
  await browser.close()
}
