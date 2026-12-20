/**
 * A tag row is a history filter, not only a push/delete target: clicking it in
 * the branch/tag tree must keep the filter applied and clicking it again must
 * clear it. The ref-pruning effect that drops a vanished branch after a
 * checkout switch must count tags as well, so a tag pick is not immediately
 * cleared as an unknown branch. The compact branch sheet reaches the same
 * row through the same callbacks.
 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { fileURLToPath } from 'node:url'

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
  const errors = []
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()) })
  page.on('pageerror', (error) => errors.push('PAGEERROR ' + error.message))
  await page.goto(new URL('./harness.html', import.meta.url).href)
  for (const file of ['client.js', 'mock-rpc.mjs']) {
    await page.addScriptTag({ path: fileURLToPath(new URL(file, import.meta.url)) })
  }

  await page.evaluate(async (snap) => {
    const { connection, fixture } = window.createGitPanelMock(snap)
    window.__fixture = fixture
    const inner = connection.rpc.call.bind(connection.rpc)
    const commits = [
      { hash: 'a'.repeat(40), shortHash: 'aaaaaaa', subject: 'main tip', author: 'Tester', dateIso: '2026-01-03T00:00:00Z', parents: ['b'.repeat(40)], refs: [{ kind: 'branch', name: 'main', head: true }] },
      { hash: 'b'.repeat(40), shortHash: 'bbbbbbb', subject: 'tagged commit', author: 'Tester', dateIso: '2026-01-02T00:00:00Z', parents: ['c'.repeat(40)], refs: [{ kind: 'tag', name: 'v1.0' }] },
      { hash: 'c'.repeat(40), shortHash: 'ccccccc', subject: 'old commit', author: 'Tester', dateIso: '2026-01-01T00:00:00Z', parents: [], refs: [{ kind: 'tag', name: 'v2.0' }] },
    ]
    window.__historyQueries = []
    connection.rpc.call = async (channel, endpoint, payload) => {
      const request = payload && payload.args && payload.args.request
      if (endpoint === 'dbGitPanel/query') {
        const q = request.query
        if (q.kind === 'branches') {
          return { ok: true, value: { ok: true, value: { kind: 'branches', current: 'main', defaultBranch: 'main', local: [{ name: 'main', shortHash: 'aaaaaaa' }, { name: 'feature', shortHash: 'ddddddd' }], remote: [{ name: 'origin/main', shortHash: 'aaaaaaa' }] } } }
        }
        if (q.kind === 'tags') {
          return { ok: true, value: { ok: true, value: { kind: 'tags', tags: [{ name: 'v1.0', shortHash: 'bbbbbbb', ref: 'refs/tags/v1.0' }, { name: 'v2.0', shortHash: 'ccccccc', ref: 'refs/tags/v2.0' }] } } }
        }
        if (q.kind === 'authors') return { ok: true, value: { ok: true, value: { kind: 'authors', authors: ['Tester'] } } }
        if (q.kind === 'history') {
          window.__historyQueries.push({ ...q, repo: request.repo ?? '' })
          return { ok: true, value: { ok: true, value: { kind: 'history', total: commits.length, commits } } }
        }
        if (q.kind === 'show') {
          return { ok: true, value: { ok: true, value: { kind: 'show', ref: q.ref, commit: { hash: q.ref, shortHash: q.ref.slice(0, 7), subject: 'tagged commit', author: 'Tester', dateIso: '2026-01-02T00:00:00Z' }, body: '', stats: [], insertions: 0, deletions: 0 } } }
        }
      }
      return inner(channel, endpoint, payload)
    }
    const registered = {}
    const ctx = {
      get: (name) => name === 'connection' ? connection : undefined,
      effect: (callback) => callback(), on: () => () => {}, inject: (_deps, callback) => callback(ctx),
      slots: { inject: (_name, provider) => provider(), register: (reg, component) => { registered[reg.name] = { reg, component }; return () => {} } },
      locale: { register: () => () => {}, bind: () => (key) => key },
    }
    window.__getLoaded().apply(ctx)
    const view = registered['conversation.view']
    const root = window.ReactDOM.createRoot(document.getElementById('panel'))
    root.render(view.component({ sessionId: 'tag-filter' }))
    window.__tagFilterRoot = root
    await new Promise((r) => setTimeout(r, 800))
  }, {
    root: 'fixture-repo', branch: 'main', head: 'aaaaaaa', unborn: false, dirty: false,
    staged: 0, modified: 0, untracked: 0, ahead: 0, behind: 0, hasUpstream: true,
    remote: null, lastCommit: null, changes: [],
    stats: { fileCount: 0, staged: 0, modified: 0, untracked: 0, insertions: 0, deletions: 0, lastChangeAt: null, headCommittedAt: null },
    truncated: false, refreshIntervalMs: 0, showInputPill: true, defaultDiffView: 'unified', checkedAt: Date.now(),
  })

  await page.waitForSelector('.gp-history__list .gp-commit-row')

  const state = () => page.evaluate(() => {
    const active = [...document.querySelectorAll('.gp-panel .gp-branch-row--active')].map((n) => n.getAttribute('title'))
    const all = document.querySelector('.gp-panel .gp-branch-head__filter')
    const filterButton = document.querySelector('.gp-panel .gp-overview--compact .gp-toolbar button[title="overview.filterBranch"]')
    return {
      layout: document.querySelector('.gp-panel')?.getAttribute('data-layout'),
      active,
      allBranchesPressed: all?.getAttribute('aria-pressed') ?? null,
      filterButtonLabel: filterButton?.textContent?.trim() ?? null,
      historyQueries: window.__historyQueries.map((q) => ({ ref: q.ref ?? null, repo: q.repo })),
      commitSubjects: [...document.querySelectorAll('.gp-commit-subject')].map((n) => n.textContent),
      sheetOpen: document.querySelector('.gp-sheet') !== null,
    }
  })
  const waitFor = (check, timeout = 3000) => page.waitForFunction(check, undefined, { timeout })

  // ── wide: the tag row applies its filter and keeps it ────────────────────
  let before = await state()
  assert.equal(before.layout, 'wide')
  assert.equal(before.allBranchesPressed, 'true', 'no ref filter initially')
  assert.equal(before.commitSubjects.length, 3)

  await page.locator('.gp-panel .gp-branch-group__head', { hasText: 'overview.tags' }).click()
  const tagRow = page.locator('.gp-panel .gp-branch-row[title="v1.0"]')
  await tagRow.waitFor()
  await tagRow.click()
  await waitFor(() => document.querySelector('.gp-branch-row--active[title="v1.0"]') !== null)
  await page.waitForTimeout(500)
  const afterTag = await state()
  assert.deepEqual(afterTag.active, ['v1.0'], 'the tag row stays the active filter')
  assert.equal(afterTag.allBranchesPressed, 'false', 'the all-branches row is no longer pressed')
  assert.equal(await tagRow.getAttribute('aria-pressed'), 'true', 'the tag row reports its pressed state')
  const refQueries = afterTag.historyQueries.slice(before.historyQueries.length)
  assert.ok(refQueries.some((q) => q.ref === 'v1.0'), 'the history is queried with the tag ref')
  assert.equal(refQueries.at(-1).ref, 'v1.0', 'no ref-less refresh follows the tag pick: ' + JSON.stringify(refQueries))

  // Toggling the same row off clears the filter.
  await tagRow.click()
  await waitFor(() => document.querySelector('.gp-branch-row--active[title="v1.0"]') === null)
  const cleared = await state()
  assert.deepEqual(cleared.active, [], 'clicking the active tag clears the filter')
  assert.equal(cleared.allBranchesPressed, 'true')
  assert.equal(cleared.historyQueries.at(-1).ref, null, 'the cleared filter asks for the unfiltered history')

  // A tag replaces a branch filter just like another branch would.
  const featureRow = page.locator('.gp-panel .gp-branch-row[title="feature"]')
  await featureRow.click()
  await waitFor(() => document.querySelector('.gp-branch-row--active[title="feature"]') !== null)
  await tagRow.click()
  await waitFor(() => document.querySelector('.gp-branch-row--active[title="v1.0"]') !== null)
  const switched = await state()
  assert.deepEqual(switched.active, ['v1.0'], 'the tag replaces the branch filter')
  assert.equal(switched.historyQueries.at(-1).ref, 'v1.0')

  // Clear the wide filter before switching layout: the sheet reads the same
  // activeRef, so clicking the active tag there would toggle it off.
  await tagRow.click()
  await waitFor(() => document.querySelector('.gp-branch-row--active[title="v1.0"]') === null)
  await waitFor(() => window.__historyQueries.at(-1).ref === undefined)

  // ── compact: the same row through the branch sheet ───────────────────────
  await page.evaluate(() => {
    const panel = document.getElementById('panel')
    panel.style.width = '500px'
    panel.style.height = '760px'
  })
  await waitFor(() => document.querySelector('.gp-panel')?.getAttribute('data-layout') === 'compact')
  const openSheet = async () => {
    const button = page.locator('.gp-panel .gp-overview--compact .gp-toolbar button[title="overview.filterBranch"]')
    await button.click()
    await page.locator('.gp-sheet').waitFor()
  }
  await openSheet()
  const sheetTag = page.locator('.gp-sheet .gp-branch-row[title="v1.0"]')
  await sheetTag.waitFor()
  // The tag section state is shared with the wide tree: it is already open.
  await sheetTag.click()
  await waitFor(() => document.querySelector('.gp-sheet') === null)
  await waitFor(() => {
    const button = document.querySelector('.gp-panel .gp-overview--compact .gp-toolbar button[title="overview.filterBranch"]')
    return button !== null && (button.textContent || '').includes('v1.0')
  })
  const compactOn = await state()
  assert.equal(compactOn.filterButtonLabel.includes('v1.0'), true, 'the compact filter button names the active tag')
  assert.equal(compactOn.historyQueries.at(-1).ref, 'v1.0', 'the sheet applies the tag filter')

  await openSheet()
  await page.locator('.gp-sheet .gp-branch-row[title="v1.0"]').click()
  await waitFor(() => document.querySelector('.gp-sheet') === null)
  await waitFor(() => {
    const button = document.querySelector('.gp-panel .gp-overview--compact .gp-toolbar button[title="overview.filterBranch"]')
    return button !== null && !(button.textContent || '').includes('v1.0')
  })
  const compactOff = await state()
  assert.equal(compactOff.filterButtonLabel.includes('v1.0'), false, 'clicking the tag again in the sheet clears the filter')
  assert.equal(compactOff.historyQueries.at(-1).ref, null)

  assert.deepEqual(errors, [], 'no console errors')
  console.log('e2e tag-filter: PASS')
} finally {
  await browser.close()
}
