/**
 * A later history page must not squeeze the commit message out of the row.
 *
 * A branch-heavy checkout can open dozens of graph lanes only after scrolling
 * far enough to load another page (observed: 44 lanes on page 2, 205 branches).
 * The graph column used to reserve `lanes × 14px` with no bound; at the history
 * column's real width that took the whole row, left the subject track at 0px,
 * and dropped hash/author — scrolling back up showed graph + date with no text.
 * The graph now caps its lane budget and shrinks before the subject collapses.
 */
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const GRAPH_LANE_W = 14
const GRAPH_MAX_LANES = 15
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
  await page.evaluate(({ pageSize }) => {
    const hash = (n) => n.toString(16).padStart(8, '0').repeat(5)
    // Page 1 is a linear chain (one lane). Commit 100, on page 2, is a 44-parent
    // octopus merge: only then does the loaded window open 44 lanes.
    const commits = []
    for (let i = 0; i < pageSize; i++) {
      commits.push({ hash: hash(i), shortHash: hash(i).slice(0, 7), subject: `Commit ${i}`, author: 'Tester', dateIso: new Date(Date.now() - i * 60_000).toISOString(), parents: [hash(i + 1)], refs: [] })
    }
    const parents = Array.from({ length: 44 }, (_, i) => hash(pageSize + 1 + i))
    commits.push({ hash: hash(pageSize), shortHash: hash(pageSize).slice(0, 7), subject: 'Octopus merge opens 44 lanes', author: 'Tester', dateIso: new Date(Date.now() - pageSize * 60_000).toISOString(), parents, refs: [] })
    for (let i = 0; i < parents.length; i++) {
      const n = pageSize + 1 + i
      commits.push({ hash: hash(n), shortHash: hash(n).slice(0, 7), subject: `Side commit ${i}`, author: 'Tester', dateIso: new Date(Date.now() - n * 60_000).toISOString(), parents: [], refs: [] })
    }
    commits[0].refs = [{ kind: 'branch', name: 'main', head: true }]
    const { fixture, connection } = window.createGitPanelMock({
      root: '/mock/graph-width', branch: 'main', head: commits[0].shortHash, remote: null,
      dirty: false, unborn: false, changes: [], ahead: 0, behind: 0, hasUpstream: false,
      refreshIntervalMs: 0, checkedAt: Date.now(),
      stats: { fileCount: 0, staged: 0, modified: 0, untracked: 0, insertions: 0, deletions: 0, lastChangeAt: null, headCommittedAt: null },
    })
    const control = { pages: [], commits, fullHistory: commits }
    window.graphWidth = control
    const call = connection.rpc.call
    connection.rpc.call = (channel, endpoint, payload) => {
      const query = payload?.args?.request?.query
      if (endpoint !== 'dbGitPanel/query' || query?.kind !== 'history') return call(channel, endpoint, payload)
      const { skip, limit } = query
      control.pages.push({ skip, limit })
      return Promise.resolve({ ok: true, value: { ok: true, value: { kind: 'history', total: control.commits.length, commits: control.commits.slice(skip, skip + limit), pathSearchSupported: true } } })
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
  }, { pageSize: PAGE })

  const list = page.locator('.gp-history__list')
  await list.waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.gp-history__list .gp-commit-row').length > 0)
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
      subjectW: subject.getBoundingClientRect().width,
      subjectTextW: subjectRange.getBoundingClientRect().width,
      subjectText: subject.textContent,
      hasHash: row.querySelector('.gp-commit-hash') !== null,
      dateW: date.getBoundingClientRect().width,
      tracks: getComputedStyle(row).gridTemplateColumns.split(' ').length,
      listOverflow: listEl.scrollWidth - listEl.clientWidth,
    }
  })

  const before = await measure()
  assert.deepEqual(before.pages, [0], 'first page only')
  assert.equal(before.tracks, 5, 'one lane keeps all five columns')
  assert.ok(before.subjectW >= 100, `first page keeps a readable subject (${before.subjectW})`)
  assert.equal(before.graphW, GRAPH_LANE_W, 'one-lane graph takes one lane')

  // Load page 2: commit 100 opens 44 lanes. The virtual list scrolls the merged
  // rows into view; then the reader scrolls back to the top, where the bug showed.
  await list.evaluate((el) => { el.scrollTop = el.scrollHeight })
  await page.waitForFunction(() => window.graphWidth.pages.length >= 2)
  await page.waitForFunction(() => window.graphWidth.pages.some(({ skip }) => skip === 100))
  await page.waitForFunction((count) => document.querySelectorAll('.gp-history__list .gp-commit-row').length > 0, PAGE + 45)
  await page.waitForTimeout(100)
  await list.evaluate((el) => { el.scrollTop = 0 })
  await page.waitForFunction(() => document.querySelector('.gp-history__list')?.scrollTop === 0)
  await page.waitForFunction(() => document.querySelector('.gp-history__list .gp-commit-subject')?.textContent?.includes('Commit 0'))

  const after = await measure()
  assert.deepEqual(after.pages, [0, 100], 'the second page was appended')
  assert.equal(after.scrollTop, 0, 'the list is back at the top')
  // The capped graph leaves room for all five columns at this width; without
  // the cap the 44-lane graph dropped hash/author and squeezed the subject to
  // a sliver.
  assert.equal(after.tracks, 5, 'a capped graph still leaves the full column set')
  assert.ok(after.hasHash, 'the hash stays')
  assert.ok(after.subjectText.includes('Commit 0'), `the top row is still the first commit (${after.subjectText})`)
  assert.ok(after.subjectW >= SUBJECT_COMFORT, `the subject keeps its comfort width after page 2 (${after.subjectW}px)`)
  assert.ok(after.subjectTextW > 0, 'the subject text is actually laid out, not zero-width')
  assert.ok(after.graphW <= GRAPH_MAX_LANES * GRAPH_LANE_W + 0.5,
    `the graph column is capped at ${GRAPH_MAX_LANES} lanes (${after.graphW}px for 44 lanes)`)
  assert.ok(after.graphW >= GRAPH_LANE_W, 'the graph still gets at least one lane')
  assert.ok(after.listOverflow <= 0, 'the row never overflows the history list')
  assert.deepEqual(errors, [], 'graph-width fixture has no frontend errors')
  console.log('history graph width: PASS', JSON.stringify({ before: before.graphW, after: after.graphW, subject: after.subjectW }))
} finally {
  await browser.close()
}
