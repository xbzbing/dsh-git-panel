/** History pagination and refresh against deferred RPCs in a real scrollport. */
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()) })
  await page.goto(new URL('./harness.html', import.meta.url).href)
  for (const file of ['client.js', 'mock-rpc.mjs']) {
    await page.addScriptTag({ path: fileURLToPath(new URL(file, import.meta.url)) })
  }
  await page.evaluate(() => {
    const hash = (n) => n.toString(16).padStart(7, '0').padEnd(40, '0')
    const commits = Array.from({ length: 200 }, (_, i) => ({
      hash: hash(i + 1), shortHash: hash(i + 1).slice(0, 7), subject: `Commit ${i + 1}`,
      parents: i === 199 ? [] : [hash(i + 2)], author: 'Tester', dateIso: '2026-01-01T10:00:00Z', refs: [],
    }))
    const { fixture, connection } = window.createGitPanelMock({
      root: '/mock/paged', branch: 'main', head: commits[0].shortHash, remote: null,
      dirty: false, unborn: false, changes: [], ahead: 0, behind: 0, hasUpstream: false,
      refreshIntervalMs: 60_000, checkedAt: Date.now(),
      stats: { fileCount: 0, staged: 0, modified: 0, untracked: 0, insertions: 0, deletions: 0, lastChangeAt: null, headCommittedAt: null },
    })
    fixture.fingerprints = true
    fixture.repos = [
      { path: '', root: '/mock/paged', kind: 'workspace' },
      { path: 'other', root: '/mock/paged/other', kind: 'nested' },
    ]
    const control = { fixture, requests: [], commits, fullHistory: commits }
    window.pagination = control
    const call = connection.rpc.call
    connection.rpc.call = (channel, endpoint, payload) => {
      const request = payload?.args?.request
      if (endpoint === 'dbGitPanel/snapshot' && control.switchReads !== undefined) {
        const repo = request?.repo ?? ''
        const root = repo === '' ? '/mock/paged' : '/mock/paged/other'
        const value = { ...fixture.snapshot, root, stateFingerprint: root }
        const reply = { ok: true, value: { ok: true, value } }
        // Only the initial switch calibration is immediate. Each toolbar read
        // can be released independently, even if its checkout was abandoned.
        if (repo === 'other' && control.switchReads.length === 1) {
          control.switchReads.push({ repo })
          return Promise.resolve(reply)
        }
        return new Promise((resolve) => control.switchReads.push({ repo, release: () => resolve(reply) }))
      }
      const query = request?.query
      if (endpoint !== 'dbGitPanel/query' || query?.kind !== 'history') return call(channel, endpoint, payload)
      const { skip, limit } = query
      const value = { kind: 'history', total: control.commits.length, commits: control.commits.slice(skip, skip + limit) }
      return new Promise((resolve) => control.requests.push({ skip, limit, release(fail) {
        resolve(fail ? { ok: true, value: { ok: false, error: { code: 'git-error' } } } : { ok: true, value: { ok: true, value } })
      } }))
    }
    const slots = {}
    const ctx = {
      get: (key) => key === 'connection' ? connection : undefined,
      on: () => () => {}, effect: (cb) => cb(), inject: (_deps, cb) => cb(ctx),
      slots: { inject: (_name, cb) => cb(), register: (reg, component) => { slots[reg.name] = component; return () => {} } },
      locale: { register: () => () => {}, bind: () => (key) => key },
    }
    window.__getLoaded().apply(ctx)
    window.ReactDOM.createRoot(document.getElementById('panel')).render(slots['conversation.view']({ sessionId: 'pagination' }))
  })

  const list = page.locator('.gp-history__list')
  const footer = list.locator('.gp-history__footer')
  const activity = (text) => footer.getByRole('status').getByText(text, { exact: true })
  const commit = (n) => list.getByText(`Commit ${n}`, { exact: true })
  const request = async (id, skip) => {
    await page.waitForFunction((id) => window.pagination.requests.length > id, id)
    assert.equal(await page.evaluate((id) => window.pagination.requests[id].skip, id), skip)
  }
  const release = (id, fail = false) => page.evaluate(({ id, fail }) => window.pagination.requests[id].release(fail), { id, fail })
  const scrollEnd = () => list.evaluate((el) => { el.scrollTop = el.scrollHeight })
  const requestOffsets = () => page.evaluate(() => window.pagination.requests.map(({ skip }) => skip))

  await request(0, 0)
  assert.equal(await page.evaluate(() => window.pagination.requests[0].limit), 100)
  await release(0)
  await commit(1).waitFor()
  await footer.getByRole('button', { name: 'common.loadMore' }).waitFor()
  // Trigger before the footer enters the viewport: 220px from the last row,
  // but more than 240px from the scroll extent including the footer.
  const remaining = await list.evaluate((el) => {
    el.scrollTop = el.querySelector('.gp-history__vlist').offsetHeight - el.clientHeight - 220
    return el.scrollHeight - el.clientHeight - el.scrollTop
  })
  assert.ok(remaining > 240, 'fixture distinguishes row-end and footer-end thresholds')
  await request(1, 100)
  await scrollEnd()
  await activity('common.loading').waitFor()
  await commit(100).waitFor()
  assert.ok(await footer.evaluate((el) => {
    const rows = el.previousElementSibling.getBoundingClientRect()
    const viewport = el.parentElement.getBoundingClientRect()
    const rect = el.getBoundingClientRect()
    return rect.height > 0 && Math.abs(rows.bottom - rect.top) < 1 && rect.bottom <= viewport.bottom + 1
  }), 'the loading footer is in flow after the virtual rows and reachable at the bottom')

  await release(1, true)
  // Distinguish a product retry race from a missing status element if the
  // browser cannot reach the expected state on one of the compatibility lanes.
  try {
    await activity('overview.loadFailed').waitFor()
  } catch (error) {
    const observed = await list.evaluate((el) => ({
      offsets: window.pagination.requests.map(({ skip }) => skip),
      footer: el.querySelector('.gp-history__footer')?.textContent ?? null,
      visible: !document.hidden,
    }))
    throw new Error(`second page did not show its failure: ${JSON.stringify(observed)}`, { cause: error })
  }
  const retry = footer.getByRole('button', { name: 'common.retry' })
  await retry.waitFor()
  // Scroll away and back while at the failed boundary; only explicit retry is allowed.
  await list.evaluate((el) => { el.scrollTop = 0 })
  await commit(1).waitFor()
  await scrollEnd()
  await commit(100).waitFor()
  assert.deepEqual(await requestOffsets(), [0, 100])
  await retry.focus()
  await retry.press('Enter')
  await request(2, 100)
  await activity('common.loading').waitFor()
  await release(2)
  await footer.waitFor({ state: 'detached' })
  await scrollEnd()
  await commit(200).click()
  await list.locator('.gp-commit-row--active').getByText('Commit 200', { exact: true }).waitFor()

  // Without a remote, the toolbar re-samples local state. A matching snapshot
  // fingerprint is not allowed to suppress a retry of the history request.
  const refresh = page.locator('.gp-history .gp-toolbar').getByRole('button', { name: 'changes.refresh', exact: true })
  const busyRefresh = refresh.and(page.locator('[aria-busy="true"][aria-disabled="true"]'))
  const readyRefresh = refresh.and(page.locator('[aria-busy="false"]:enabled'))
  const completeHeight = await list.evaluate((el) => el.scrollHeight)
  const startRefresh = async ({ keyboard = false } = {}) => {
    const before = await page.evaluate(() => {
      const { fixture } = window.pagination
      fixture.holdSnapshot = true
      return fixture.snapshotCalls
    })
    if (keyboard) {
      await refresh.focus()
      await page.keyboard.press('Enter')
    } else {
      // Dispatch two same-turn clicks so the guard is exercised before React
      // can publish the busy state.
      await refresh.evaluate((button) => { button.click(); button.click() })
    }
    await page.waitForFunction(() => window.pagination.fixture.releaseSnapshot !== null)
    await busyRefresh.waitFor()
    await refresh.locator('[data-state="ongoing"]').waitFor()
    assert.equal(await page.evaluate(() => window.pagination.fixture.snapshotCalls), before + 1)
    return before
  }
  const releaseSnapshot = async (error = null) => {
    await page.evaluate((error) => {
      const { fixture } = window.pagination
      fixture.snapshotError = error
      fixture.holdSnapshot = false
      fixture.releaseSnapshot()
    }, error)
    await readyRefresh.waitFor()
  }
  let before = await startRefresh()
  assert.equal(await footer.count(), 0, 'a held snapshot reports busy in the toolbar, not the footer')
  await releaseSnapshot({ code: 'transport' })
  assert.deepEqual(await requestOffsets(), [0, 100, 100], 'a failed snapshot does not launch a history read')
  assert.equal(await page.evaluate(() => window.pagination.fixture.snapshotCalls), before + 1, 'duplicates never queue a follow-up snapshot')

  before = await startRefresh({ keyboard: true })
  assert.ok(await refresh.evaluate((button) => document.activeElement === button), 'Enter leaves focus on the busy button')
  await page.keyboard.press('Enter')
  await releaseSnapshot()
  assert.ok(await refresh.evaluate((button) => document.activeElement === button), 'the settled button retains keyboard focus')
  await request(3, 0)
  // Leave the read unresolved for two paints so the assertion samples the
  // pending UI, not just the frame before React commits the update.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert.equal(await footer.count(), 0, 'resampling a complete history does not mount or announce a loading footer')
  assert.equal(await list.evaluate((el) => el.scrollHeight), completeHeight, 'a same-scope resample leaves the scroll extent stable')
  assert.equal(await page.evaluate(() => window.pagination.fixture.snapshotCalls), before + 1)
  await release(3, true)
  await activity('overview.loadFailed').waitFor()
  await commit(200).waitFor()
  await page.evaluate(() => { window.pagination.commits = window.pagination.commits.slice(0, 95) })
  await refresh.click()
  await request(4, 0)
  await release(4)
  await footer.waitFor({ state: 'detached' })
  await commit(95).waitFor()
  const { height, expected, scrolledToEnd } = await list.evaluate((el) => ({
    height: el.scrollHeight, expected: Math.max(el.clientHeight, el.querySelector('.gp-history__vlist').offsetHeight),
    scrolledToEnd: Math.abs(el.scrollTop + el.clientHeight - el.scrollHeight) <= 1,
  }))
  assert.equal(height, expected, 'the hidden selection fill cannot extend the shortened list')
  assert.ok(scrolledToEnd, 'the viewport clamps to the real last row instead of landing on blank space')

  // More history becomes available while already close to the row boundary.
  // Re-measure on refresh completion instead of requiring another scroll event.
  await page.evaluate(() => { window.pagination.commits = window.pagination.fullHistory })
  await refresh.click()
  await request(5, 0)
  await release(5)
  await request(6, 100)
  await release(6, true)
  await scrollEnd()
  await activity('overview.loadFailed').waitFor()
  await refresh.click()
  await request(7, 100)
  await activity('common.loading').waitFor()
  await release(7)
  await request(8, 0)
  await release(8)
  await footer.waitFor({ state: 'detached' })
  await scrollEnd()
  await commit(200).waitFor()
  assert.deepEqual(await requestOffsets(), [0, 100, 100, 0, 0, 0, 100, 100, 0])

  const other = page.locator('.gp-repolist__row button').filter({ hasText: 'other' })
  const repoToggle = page.locator('button.gp-repolist__head[aria-expanded="false"]')
  if (await repoToggle.count() > 0) await repoToggle.click()
  await other.waitFor()
  const switchReads = () => page.evaluate(() => window.pagination.switchReads.map(({ repo }) => repo))
  const releaseSwitchRead = (index) => page.evaluate((i) => window.pagination.switchReads[i].release(), index)
  await page.evaluate(() => { window.pagination.switchReads = [] })
  await refresh.click()
  await busyRefresh.waitFor()
  assert.deepEqual(await switchReads(), [''])
  await other.click()
  await request(9, 0)
  await readyRefresh.waitFor()
  await release(9)
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  // The list kept its old scroll position at the bottom. Loading the new
  // checkout's first page may legitimately ask for its next page before the
  // toolbar refresh; consume that append so it cannot be mistaken for the
  // refresh below. (The pre-fix duplicate page-zero request no longer exists.)
  let nextRequest = 10
  if (await page.evaluate(() => window.pagination.requests.length > 10 && window.pagination.requests[10].skip === 100)) {
    await release(10)
    nextRequest = 11
  }
  await refresh.click()
  await busyRefresh.waitFor()
  assert.deepEqual(await switchReads(), ['', 'other', 'other'], 'another checkout can start its own local refresh')
  await releaseSwitchRead(0)
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert.equal(await busyRefresh.count(), 1, 'late completion of the old checkout does not unlock the current button')
  await releaseSwitchRead(2)
  await readyRefresh.waitFor()
  await request(nextRequest, 0)
  await release(nextRequest)
  assert.equal(await page.evaluate(() => window.pagination.fixture.actions.length), 0, 'a local refresh never invokes Git fetch')
  assert.deepEqual(errors, [], 'frontend has no uncaught or console errors')
  console.log('history pagination: 100 → 200, deferred append error & keyboard retry, and local refresh recovery PASS')
} finally {
  await browser.close()
}
