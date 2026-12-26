/**
 * File-browser blame: hovering a source line shows the commit that last
 * changed it, the toolbar's Blame button adds a standing column, and the
 * plugin setting and an older host take both away.
 *
 * The host is a scripted RPC: every `blame` query is recorded, so each step
 * also proves how many queries it cost — nothing is asked for until the
 * pointer rests on a line, and one answer serves the card and the column.
 */
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const E2E = dirname(fileURLToPath(import.meta.url))
const harness = 'file://' + resolve(E2E, 'harness.html')
const THEME = `body{margin:0;font:13px system-ui,sans-serif;
--dsw-alias-bg-base:#fff;--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#f7f8fa;
--dsw-alias-bg-layer-3:#fff;--dsw-alias-bg-module-platform:#e9eaec;
--dsw-alias-border-l1:#0000000a;--dsw-alias-border-l2:#0000001a;
--dsw-alias-interactive-bg-hover:#2631480f;--dsw-alias-label-primary:#0f1115;
--dsw-alias-label-secondary:#61666b;--dsw-alias-label-tertiary:#81858c;
--dsw-alias-state-business-primary:#4176e6;--dsw-alias-state-error-primary:#ec1313;
--dsw-alias-state-success-primary:#22c55e;--dsw-alias-state-warn-primary:#f59e0b;
background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
#panel{border:0!important}`

const ROOT = 'fixture-repo'
const C1 = '1'.repeat(40)
const C2 = '2'.repeat(40)
const C3 = '3'.repeat(40)
const SHA1 = 'a'.repeat(64)
const SHA2 = 'b'.repeat(64)
const DAY = 86_400_000
/** The card's time as a date and a clock time, in the browser's zone (the machine's). */
const clock = (ms) => {
  const d = new Date(ms)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
// Longer than the code area is tall, so the view really scrolls.
// Line 3 is indented: the blank part of a row raises no card.
const LINES = ['one', 'two', '    three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  ...Array.from({ length: 28 }, (_, i) => `line ${i + 13}`)]
const NOW = Date.now()
const COMMITS = [
  { hash: C1, author: 'Ann Author', time: Math.floor((NOW - 3 * DAY) / 1000), subject: 'refactor: split the parser out' },
  { hash: C2, author: 'Bob Builder', time: Math.floor((NOW - 70 * DAY) / 1000), subject: 'fix: off-by-one' },
  { hash: C3, author: 'Ann Author', time: Math.floor((NOW - 800 * DAY) / 1000), subject: 'feat: first version' },
]
const blameOf = () => ({
  kind: 'blame', path: 'app.txt', contentSha256: SHA1, lines: LINES.length,
  ranges: [
    { start: 1, count: 3, commit: C1, origPath: 'app.txt' },
    { start: 4, count: 1, commit: C2, origPath: 'app.txt' },
    { start: 5, count: 4, commit: C1, origPath: 'app.txt' },
    { start: 9, count: 1, commit: null, origPath: 'app.txt' },
    { start: 10, count: 3, commit: C3, origPath: 'old.txt' },
    { start: 13, count: 28, commit: C1, origPath: 'app.txt' },
  ],
  commits: COMMITS,
})
const change = (path, status) => ({ path, status, staged: false, isDirectory: false })
const sample = (extra = {}) => ({
  root: ROOT, branch: 'main', head: '44638f7', unborn: false, dirty: true,
  staged: 0, modified: 1, untracked: 1, ahead: 0, behind: 0, hasUpstream: true,
  remote: { name: 'origin', webUrl: 'https://github.com/example/repo', hostKind: 'github' }, lastCommit: null,
  changes: [change('app.txt', 'modified'), change('new.txt', 'untracked')],
  stats: { fileCount: 2, staged: 0, modified: 1, untracked: 1, insertions: 0, deletions: 0, lastChangeAt: null, headCommittedAt: null },
  truncated: false, refreshIntervalMs: 3_600_000, showInputPill: true,
  defaultDiffView: 'unified', checkedAt: Date.now(), capabilities: { blame: true }, filesBlame: true, ...extra,
})

const browser = await chromium.launch()

async function boot(page, { snap = sample() } = {}) {
  await page.goto(harness)
  await page.addStyleTag({ content: THEME })
  await page.addScriptTag({ path: resolve(E2E, 'client.js') })
  await page.evaluate(async ({ snap, lines, commits }) => {
    const ctl = {
      snap, dirCalls: [], fileCalls: [], blameCalls: [], historyCalls: [], diffCalls: [], showCalls: [],
      // How the next blame query answers: ok | stale | fail | hold.
      blameMode: 'ok', readRoot: snap.root,
      tree: { '': [['app.txt', false], ['new.txt', false], ['big.txt', false], ['huge.txt', false], ['blank.txt', false]] },
      files: {
        'app.txt': { content: lines.join('\n') + '\n', lines: lines.length, root: snap.root, contentSha256: 'a'.repeat(64),
          lineChanges: [{ kind: 'modified', start: 9, count: 1 }], lineChangesHead: '44638f7' + 'a'.repeat(33) },
        'new.txt': { content: 'brand new\n', lines: 1, root: snap.root, contentSha256: 'c'.repeat(64) },
        'big.txt': { content: 'x\n', lines: 10001, root: snap.root, contentSha256: 'd'.repeat(64) },
        // Longer than the wrap cap: the code view falls back to its virtual window.
        'huge.txt': { content: Array.from({ length: 2500 }, (_, i) => `row ${i + 1}`).join('\n') + '\n', lines: 2500, root: snap.root, contentSha256: 'e'.repeat(64) },
        // An empty line in the middle, with blame for every line.
        'blank.txt': { content: 'first\n\nthird\n', lines: 3, root: snap.root, contentSha256: 'f'.repeat(64) },
      },
    }
    window.__ctl = ctl
    const connection = { rpc: { call: async (_channel, endpoint, payload) => {
      const request = payload && payload.args && payload.args.request
      if (endpoint === 'dbGitPanel/snapshot') return { ok: true, value: { ok: true, value: ctl.snap } }
      if (endpoint === 'dbGitPanel/query') {
        const q = request.query
        if (q.kind === 'dir-list') {
          ctl.dirCalls.push(q.path)
          const entries = (ctl.tree[q.path] ?? []).map(([name, dir]) => ({ name, dir, ...(dir ? {} : { size: 12 }) }))
          return { ok: true, value: { ok: true, value: { kind: 'dir-list', path: q.path, root: ctl.readRoot, truncated: false, entries } } }
        }
        if (q.kind === 'file-content') {
          ctl.fileCalls.push(q)
          const body = { ...ctl.files[q.path] }
          // A re-read asked for by a stale answer finds the file changed.
          if (ctl.reread === q.path) { body.contentSha256 = 'b'.repeat(64); ctl.reread = undefined }
          if (ctl.blameMode === 'hold' && ctl.held === undefined) {
            ctl.held = new Promise((resolve) => { ctl.release = resolve })
          }
          return { ok: true, value: { ok: true, value: { kind: 'file-content', path: q.path, variant: 'text', ...body } } }
        }
        if (q.kind === 'blame') {
          ctl.blameCalls.push(q)
          const mode = ctl.blameMode
          ctl.blameMode = 'ok'
          if (mode === 'fail') return { ok: false, error: { code: 'timeout' } }
          if (mode === 'stale') { ctl.reread = q.path; return { ok: false, error: { code: 'blame-stale' } } }
          if (q.path === 'blank.txt') return { ok: true, value: { ok: true, value: {
            kind: 'blame', path: 'blank.txt', contentSha256: q.expectedSha256, lines: 3,
            ranges: [{ start: 1, count: 3, commit: '1'.repeat(40), origPath: 'blank.txt' }],
            commits: [{ hash: '1'.repeat(40), author: 'Ann Author', time: Math.floor((Date.now() - 86_400_000) / 1000), subject: 'refactor: split the parser out' }],
          } } }
          // Two runs: a long one, and one whose first line is inside a window
          // scrolled near the end of the file.
          if (q.path === 'huge.txt') return { ok: true, value: { ok: true, value: {
            kind: 'blame', path: 'huge.txt', contentSha256: q.expectedSha256, lines: 2500,
            ranges: [
              { start: 1, count: 2000, commit: commits[0].hash, origPath: 'huge.txt' },
              { start: 2001, count: 500, commit: commits[2].hash, origPath: 'huge.txt' },
            ],
            commits: [commits[0], commits[2]],
          } } }
          if (q.path !== 'app.txt') return { ok: false, error: { code: 'not-tracked' } }
          const value = q.expectedSha256 === 'a'.repeat(64) ? window.__blame : { ...window.__blame, contentSha256: q.expectedSha256 }
          return { ok: true, value: { ok: true, value } }
        }
        if (q.kind === 'history') {
          ctl.historyCalls.push(q)
          const commit = window.__commits.find((c) => c.hash === q.search)
          const commits = q.search !== undefined && q.search !== '' ? (commit === undefined ? [] : [commit]) : window.__commits
          return { ok: true, value: { ok: true, value: { kind: 'history', total: commits.length, commits, pathSearchSupported: true } } }
        }
        if (q.kind === 'show') {
          ctl.showCalls.push(q)
          const commit = window.__commits.find((c) => c.hash === q.ref)
          return { ok: true, value: { ok: true, value: { kind: 'show', ref: q.ref, commit: commit ?? null, body: '', stats: [{ path: 'app.txt', status: 'modified' }], insertions: 1, deletions: 0 } } }
        }
        if (q.kind === 'diff') { ctl.diffCalls.push(q); return { ok: true, value: { ok: true, value: { kind: 'diff', path: q.path, text: '', newLines: 0 } } } }
        if (q.kind === 'branches') return { ok: true, value: { ok: true, value: { kind: 'branches', current: 'main', defaultBranch: null, local: [{ name: 'main', shortHash: '44638f7' }], remote: [] } } }
        if (q.kind === 'tags') return { ok: true, value: { ok: true, value: { kind: 'tags', tags: [] } } }
        if (q.kind === 'authors') return { ok: true, value: { ok: true, value: { kind: 'authors', authors: [] } } }
        if (q.kind === 'last-commit-message') return { ok: true, value: { ok: true, value: { kind: 'last-commit-message', message: '' } } }
      }
      if (endpoint === 'dbGitPanel/run') return { ok: true, value: { ok: true, snapshot: ctl.snap } }
      if (endpoint === 'dbGitPanel/version') return { ok: true, value: { current: '1.8.1', repositoryUrl: '', updateAvailable: false, checkedRemote: false } }
      return { ok: false, error: { code: 'git-error', message: 'unhandled ' + endpoint } }
    } } }
    const registered = {}
    const dictionaries = {}
    const ctx = {
      get: (key) => ({ connection })[key],
      effect: (cb) => { try { cb() } catch { /* ignore */ } },
      on: () => () => {},
      inject: (_deps, cb) => cb(ctx),
      slots: { inject: (_name, provider) => provider(), register: (reg, component) => { registered[reg.name] = { reg, component }; return () => {} } },
      locale: {
        register: (ns, dict) => { dictionaries[ns] = dict },
        bind: (ns) => (key, params) => {
          const text = dictionaries[ns]?.zh?.[key] ?? key
          return params === undefined ? text : text.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m))
        },
      },
    }
    window.__getLoaded().apply(ctx)
    await new Promise((r) => setTimeout(r, 300))
    const host = document.getElementById('panel')
    host.style.width = '960px'
    host.style.height = '640px'
    window.ReactDOM.createRoot(host).render(registered['conversation.view'].component({ sessionId: 'sess-1' }))
    await new Promise((r) => setTimeout(r, 500))
  }, { snap, lines: LINES, commits: COMMITS })
  await page.evaluate(({ blame, commits }) => { window.__blame = blame; window.__commits = commits }, {
    blame: blameOf(),
    commits: [C1, C2, C3].map((hash, i) => ({ hash, shortHash: hash.slice(0, 7), subject: ['refactor: split the parser out', 'fix: off-by-one', 'feat: first version'][i], author: 'Ann Author', email: 'a@x', dateIso: '2026-01-0' + (i + 1) + 'T00:00:00Z', parents: [], refs: [] })),
  })
}

const openFiles = async (page, file) => {
  await page.evaluate(() => {
    ;[...document.querySelectorAll('.gp-tabbar [role="tab"]')].find((t) => (t.textContent || '').includes('文件'))?.click()
  })
  await page.waitForSelector('.gp-files__tree .gp-files__entry')
  await page.locator('.gp-files__tree').getByText(file, { exact: true }).click()
  await page.locator('.gp-files__code .gp-files__row').first().waitFor()
}
const row = (page, line) => page.locator(`.gp-files__row[data-line="${line - 1}"]`)
const blameButton = (page) => page.locator('.gp-files__bar-end button[aria-label="逐行追溯（Blame）"]')
const card = (page) => page.locator('.gp-blame-card')
/** Wait for the card to say `text` (it may still be reading, or be the previous line's). */
const cardShows = (page, text) => page.waitForFunction((t) => (document.querySelector('.gp-blame-card')?.textContent ?? '').includes(t), text, { timeout: 5000 })
const cardGone = (page) => page.waitForFunction(() => document.querySelector('.gp-blame-card') === null, null, { timeout: 5000 })
/** Rest the pointer on a line: no card before the dwell, one after it. */
const restOn = async (page, line) => {
  await row(page, line).locator('.gp-diff-cell').hover({ position: { x: 8, y: 10 } })
}

{
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await boot(page)
  await openFiles(page, 'app.txt')

  // Offered, off, and costing nothing.
  assert.equal(await blameButton(page).getAttribute('aria-pressed'), 'false')
  assert.equal(await page.locator('.gp-files__blame').count(), 0, 'no column until it is switched on')
  assert.equal(await page.evaluate(() => window.__ctl.blameCalls.length), 0, 'opening a file asks nothing')
  await page.mouse.move(2, 2)

  // Hover: the card opens after a dwell on the line.
  await restOn(page, 4)
  await page.waitForTimeout(250)
  assert.equal(await card(page).count(), 0, 'no card before the pointer has rested')
  await page.waitForTimeout(350)
  await card(page).waitFor()
  assert.equal(await page.evaluate(() => window.__ctl.blameCalls.length), 1)
  assert.deepEqual(await page.evaluate(() => window.__ctl.blameCalls[0]),
    { kind: 'blame', path: 'app.txt', expectedSha256: 'a'.repeat(64), expectedRoot: 'fixture-repo' }, 'the host is told which checkout the browser is showing')
  let text = await card(page).innerText()
  assert.ok(text.includes('fix: off-by-one'), text)
  assert.ok(text.includes('Bob Builder'), 'the card names the author')
  assert.ok(!text.includes('@'), 'the mail address never leaves the host')
  assert.ok(text.includes('2222222'), 'the card names the commit by its short hash')
  // The time is a date and a clock time; how long ago that was is not spelled out.
  assert.ok(text.includes(clock(NOW - 70 * DAY)), text)
  assert.ok(!/\d+\s*(天|个月|年)前/.test(text), text)
  // A run of one line is the line the card sits by: the card does not say so again.
  assert.ok(!text.includes('第 4 行'), text)
  // Three lines — the subject, who and when, the actions — so that the card
  // covers as little of the code as it can.
  let box = await card(page).boundingBox()
  assert.ok(box.height <= 104, `the card keeps to three lines (${Math.round(box.height)}px)`)
  assert.equal(await card(page).locator('.gp-blame-card__subject').evaluate((el) => Math.round(el.getBoundingClientRect().height)), 18, 'the subject is one line')
  // The actions are icons: their text is the hover hint and the accessible name.
  assert.equal(await card(page).locator('.gp-blame-card__actions').innerText(), '')
  assert.deepEqual(await card(page).locator('.gp-blame-card__actions button').evaluateAll((els) => els.map((el) => [el.getAttribute('aria-label'), el.textContent])),
    [['查看本次改动', ''], ['在 Git 总览中定位', ''], ['复制完整哈希', '']])
  // The card sits at the head of the line — where its text begins, past the
  // line numbers — and above the line, so that the line stays readable. A
  // line too close to the top of the view gets the card below it.
  const lineBoxes = async (line) => ({
    row: await row(page, line).boundingBox(),
    cell: await row(page, line).locator('.gp-diff-cell').boundingBox(),
    // Where the line's text begins: past the code cell's padding, which keeps the text clear of the line numbers.
    text: await row(page, line).locator('.gp-diff-cell').evaluate((el) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft)),
    numbers: await row(page, line).locator('.gp-diff-no').boundingBox(),
  })
  box = await card(page).boundingBox()
  const top = await lineBoxes(4)
  assert.ok(box.y >= top.row.y + top.row.height - 1, 'a line near the top gets the card below it')
  assert.ok(Math.abs(box.x - top.text) <= 1, `the card starts where the line's text starts (${Math.round(box.x)} vs ${Math.round(top.text)})`)
  assert.ok(box.x - top.cell.x >= 2, `a code cell's padding keeps the card off the line numbers (${(box.x - top.cell.x).toFixed(1)}px)`)
  assert.ok(box.x >= top.numbers.x + top.numbers.width - 1, 'the line numbers stay uncovered')
  await page.mouse.move(2, 2)
  await cardGone(page)
  await restOn(page, 15)
  await card(page).waitFor()
  const mid = await lineBoxes(15)
  box = await card(page).boundingBox()
  assert.ok(Math.abs(box.y + box.height - (mid.row.y - 4)) <= 1.5, `the card sits just above the line (${Math.round(box.y + box.height)} vs ${Math.round(mid.row.y - 4)})`)
  assert.ok(Math.abs(box.x - mid.text) <= 1, 'at the head of the line, where its text begins')
  assert.ok(box.x >= mid.numbers.x + mid.numbers.width - 1, 'the line numbers stay uncovered')
  assert.equal(Math.round(box.width), 420)
  // Gliding along a run keeps the card, and reaching it — upward, now — keeps
  // it open too. The card covers the lines above its own, so the glide goes
  // to the line below: line 7, with room over it for the card, to line 8.
  await page.locator('.gp-files__code').evaluate((el) => { el.scrollTop = 0 })
  await page.mouse.move(2, 2)
  await cardGone(page)
  await restOn(page, 7)
  await card(page).waitFor()
  assert.ok((await card(page).boundingBox()).y + (await card(page).boundingBox()).height <= (await row(page, 7).boundingBox()).y, 'the card is above line 7')
  await row(page, 8).locator('.gp-diff-cell').hover({ position: { x: 8, y: 10 } })
  await page.waitForTimeout(260)
  assert.equal(await card(page).count(), 1, 'gliding along a run keeps the card')
  await cardShows(page, '第 5–8 行')
  box = await card(page).boundingBox()
  await page.mouse.move(box.x + 12, box.y + box.height - 8, { steps: 4 })
  await page.waitForTimeout(260)
  assert.equal(await card(page).count(), 1, 'the pointer may move onto the card')
  await page.mouse.move(2, 2)
  await cardGone(page)

  // Only where the line shows something does the pointer raise a card: the
  // empty stretch after the text, a line's indentation, an empty line and the
  // line-number column are all blank. Moving from the text onto the blank part
  // of the same row closes the card.
  const cellOf = (line) => row(page, line).locator('.gp-diff-cell')
  const blankAt = async (target, x, what) => {
    await page.mouse.move(2, 2)
    await cardGone(page)
    await target.hover({ position: { x, y: 10 } })
    await page.waitForTimeout(650)
    assert.equal(await card(page).count(), 0, `no card over ${what}`)
  }
  await blankAt(cellOf(15), (await cellOf(15).boundingBox()).width - 10, 'the empty stretch after the text')
  await blankAt(cellOf(3), 2, 'a line\u2019s indentation')
  await blankAt(row(page, 15).locator('.gp-diff-no'), 2, 'the line numbers')
  // The text after an indentation does count.
  await cellOf(3).hover({ position: { x: 40, y: 10 } })
  await card(page).waitFor()
  assert.ok((await card(page).innerText()).includes('refactor: split the parser out'), 'line 3 is asked about once its text is under the pointer')
  await page.mouse.move(2, 2)
  await cardGone(page)
  await restOn(page, 15)
  await card(page).waitFor()
  await cellOf(15).hover({ position: { x: (await cellOf(15).boundingBox()).width - 10, y: 10 } })
  await cardGone(page)

  // Another line of another commit replaces the card, from the same answer.
  await restOn(page, 10)
  await cardShows(page, 'feat: first version')
  text = await card(page).innerText()
  assert.equal(await page.evaluate(() => window.__ctl.blameCalls.length), 1, 'one answer serves every line')
  // A scroll dismisses it at once (the pointer is moved aside first: a
  // pointer left resting on the code is, after a scroll, resting on a line).
  await page.mouse.move(2, 2)
  await cardGone(page)
  await restOn(page, 10)
  await cardShows(page, 'feat: first version')
  await page.locator('.gp-files__code').evaluate((el) => { el.scrollTop = 40 })
  await page.waitForTimeout(120)
  assert.equal(await card(page).count(), 0, 'the card does not survive the scroll')
  // Escape closes a hover card too, wherever the focus is.
  await page.locator('.gp-files__code').evaluate((el) => { el.scrollTop = 0 })
  await page.mouse.move(2, 2)
  await restOn(page, 10)
  await cardShows(page, 'feat: first version')
  await page.keyboard.press('Escape')
  await cardGone(page)

  // An uncommitted line says so and offers no commit actions.
  await page.locator('.gp-files__code').evaluate((el) => { el.scrollTop = 0 })
  await restOn(page, 9)
  await cardShows(page, '未提交的本地改动')
  text = await card(page).innerText()
  assert.equal(await card(page).locator('button:not(.gp-blame-card__close)').count(), 0, 'nothing to open for a change that is not committed yet')
  await page.mouse.move(2, 2)
  await page.waitForTimeout(300)

  // "Show this change": the overview opens with that file's diff in the commit.
  await restOn(page, 4)
  await cardShows(page, 'fix: off-by-one')
  await card(page).getByRole('button', { name: '查看本次改动' }).click()
  await page.locator('.gp-modal .gp-modal__path').first().waitFor()
  assert.ok(await page.evaluate(() => window.__ctl.diffCalls.some((q) => q.kind === 'diff' && q.base === 'commit' && q.commit === '2'.repeat(40) && q.path === 'app.txt')), 'the diff is the commit\u2019s change to the file')
  assert.equal(await card(page).count(), 0)
  await page.keyboard.press('Escape')
  await page.locator('.gp-modal').waitFor({ state: 'detached' })

  // "Locate in Git overview": the overview narrows to the commit and selects it.
  await page.evaluate(() => {
    ;[...document.querySelectorAll('.gp-tabbar [role="tab"]')].find((t) => (t.textContent || '').includes('文件'))?.click()
  })
  await page.mouse.move(2, 2)
  await restOn(page, 2)
  await cardShows(page, 'refactor: split the parser out')
  assert.ok((await card(page).innerText()).includes('第 1–3 行'), 'a run of several lines says which ones it covers')
  await card(page).getByRole('button', { name: '在 Git 总览中定位' }).click()
  await page.waitForFunction(() => [...document.querySelectorAll('.gp-commit-row')].some((r) => (r.textContent || '').includes('refactor: split the parser out')))
  assert.ok(await page.evaluate(() => window.__ctl.historyCalls.some((q) => q.search === '1'.repeat(40))), 'the commit is found by its hash')
  // The list narrows first; the commit is selected once it is the list's.
  await page.waitForFunction(() => window.__ctl.showCalls.some((q) => q.ref === '1'.repeat(40)), null, { timeout: 5000 })
  assert.ok(await page.locator('.gp-commit-row.gp-commit-row--active').count() === 1, 'the commit is the selected row')
  assert.equal(await page.evaluate(() => window.__ctl.diffCalls.length), 1, 'locating opens no diff')

  // Back to the file. A line from before the file was renamed opens that
  // commit's change under the name the file had then.
  await page.evaluate(() => {
    ;[...document.querySelectorAll('.gp-tabbar [role="tab"]')].find((t) => (t.textContent || '').includes('文件'))?.click()
  })
  await page.mouse.move(2, 2)
  await page.locator('.gp-files__code').evaluate((el) => { el.scrollTop = 0 })
  // "Copy full hash": the icon gives way to a check, the hint and the live
  // region say so, and the clipboard holds the whole hash.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copied = text } } })
  })
  await restOn(page, 2)
  await cardShows(page, 'refactor: split the parser out')
  await card(page).getByRole('button', { name: '复制完整哈希' }).click()
  await page.waitForFunction(() => document.querySelector('.gp-blame-card__act--copied') !== null)
  assert.equal(await page.evaluate(() => window.__copied), '1'.repeat(40), 'the whole hash is copied')
  assert.ok((await card(page).locator('.gp-copy-live').textContent()).length > 0, 'the outcome is announced')
  await page.mouse.move(2, 2)
  await cardGone(page)
  await restOn(page, 10)
  await cardShows(page, 'feat: first version')
  await card(page).getByRole('button', { name: '查看本次改动' }).click()
  await page.locator('.gp-modal .gp-modal__path').first().waitFor()
  assert.ok(await page.evaluate(() => window.__ctl.diffCalls.slice(1).some((q) => q.path === 'old.txt' && q.commit === '3'.repeat(40))), 'the diff is asked for the path of that commit')
  await page.keyboard.press('Escape')
  await page.locator('.gp-modal').waitFor({ state: 'detached' })
  await page.evaluate(() => {
    ;[...document.querySelectorAll('.gp-tabbar [role="tab"]')].find((t) => (t.textContent || '').includes('文件'))?.click()
  })
  await page.mouse.move(2, 2)

  // The standing column, from the answer already held.
  await blameButton(page).click()
  assert.equal(await blameButton(page).getAttribute('aria-pressed'), 'true')
  await page.locator('.gp-files__blame').first().waitFor()
  assert.equal(await page.evaluate(() => window.__ctl.blameCalls.length), 1, 'the column reuses the answer')
  const cells = page.locator('.gp-files__row .gp-files__blame')
  assert.equal(await cells.count(), 40, 'every row carries its share of the column')
  assert.equal(await page.locator('.gp-files__row .gp-files__blame--open').count(), 6, 'one opening cell per run')
  // By default a cell says the date its commit was authored, and nothing else.
  const day = (ms) => clock(ms).slice(0, 10)
  const D1 = day(NOW - 3 * DAY)
  const D2 = day(NOW - 70 * DAY)
  const D3 = day(NOW - 800 * DAY)
  const dates = [D1, D2, D1, '', D3, D1]
  const openedText = () => page.evaluate(() => [...document.querySelectorAll('.gp-files__row .gp-files__blame--open')].map((el) => el.textContent))
  assert.deepEqual(await openedText(), dates, 'at the default width a cell shows its commit\u2019s date, and an uncommitted run no date')
  const columns = await row(page, 1).evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)
  assert.equal(columns, 3, 'the column is a grid column in front of the line numbers')
  assert.equal(await page.locator('.gp-files__row button.gp-files__blame').count(), 6, 'only the opening cells are controls')
  assert.ok(await page.locator('.gp-files__row[data-line="8"] .gp-files__line-change').count() === 1, 'the uncommitted-change marker stays in the line-number column')

  // Picking a run pins its commit and lights up every line of it.
  // (The pointer has to leave the code first: a hover card would be in the way.)
  await row(page, 10).locator('.gp-files__blame').click()
  assert.equal(await page.locator('.gp-files__row[data-blame-same]').count(), 3, 'the oldest commit owns lines 10-12')
  await row(page, 1).locator('.gp-files__blame').click()
  assert.equal(await page.locator('.gp-files__row[data-blame-same]').count(), 35, 'lines 1-3, 5-8 and 13-40 share the newest commit')
  await card(page).waitFor()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(80)
  assert.equal(await page.locator('.gp-files__row[data-blame-same]').count(), 0, 'Escape releases the pin')
  assert.equal(await card(page).count(), 0)

  // Escape does not depend on where the focus is: the card is raised by the
  // pointer, and the focus may be on a toolbar button, on the find bar's
  // input, or on nothing. Nor on where the key was typed: one typed outside
  // the panel is not this view's. The standing column is never Escape's to
  // close — it has its own switch.
  const pinnedRows = () => page.locator('.gp-files__row[data-blame-same]').count()
  await row(page, 1).locator('.gp-files__blame').click()
  await page.locator('.gp-files__refresh').focus()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(80)
  assert.equal(await pinnedRows(), 0, 'Escape typed with the focus on a toolbar button releases the pin')
  await row(page, 1).locator('.gp-files__blame').click()
  await page.evaluate(() => { document.activeElement?.blur?.() })
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true, 'nothing is focused')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(80)
  assert.equal(await pinnedRows(), 0, 'Escape typed with nothing focused releases the pin')
  await row(page, 1).locator('.gp-files__blame').click()
  await page.keyboard.press('Control+f')
  await page.locator('.gp-find input').waitFor()
  await page.locator('.gp-find input').press('Escape')
  await page.locator('.gp-find').waitFor({ state: 'detached' })
  assert.equal(await pinnedRows(), 35, 'the find bar keeps its own Escape: closing it leaves the pin')
  await page.evaluate(() => {
    const field = document.createElement('input')
    field.id = 'outside-panel'
    document.body.appendChild(field)
    field.focus()
  })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(80)
  assert.equal(await pinnedRows(), 35, 'Escape typed outside the panel is not answered')
  await page.locator('#outside-panel').evaluate((el) => el.remove())
  await page.locator('.gp-files__refresh').focus()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(80)
  assert.equal(await pinnedRows(), 0)
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.gp-files__row .gp-files__blame').count(), 40, 'with nothing pinned, Escape leaves the column as it is')
  assert.equal(await blameButton(page).getAttribute('aria-pressed'), 'true')

  // The column opens as wide as the date it shows and no wider: the date is
  // whole, with the cell's padding and edge around it and nothing more.
  const storedWidth = () => page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith('gp.files.')) ?? null
    return key === null ? null : localStorage.getItem(key)
  })
  const columnWidth = () => row(page, 1).locator('.gp-files__blame').evaluate((el) => el.getBoundingClientRect().width)
  const defaultWidth = await columnWidth()
  const dateRoom = () => row(page, 1).locator('.gp-files__blame').evaluate((cell) => {
    const cs = getComputedStyle(cell)
    const padding = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
    const edge = parseFloat(cs.borderRightWidth)
    const date = cell.querySelector('.gp-files__blame-date').getBoundingClientRect()
    return {
      // What the date takes in the column: its own width, the padding around it and the cell's edge.
      room: date.width + padding + edge,
      whole: date.right <= cell.getBoundingClientRect().right - parseFloat(cs.paddingRight) - edge + 0.5,
    }
  })
  const fits = await dateRoom()
  assert.equal(fits.whole, true, 'the date is shown whole')
  assert.ok(Math.abs(defaultWidth - fits.room) <= 1, `the default width is the date\u2019s own (${defaultWidth.toFixed(1)}px, the date with its padding and edge ${fits.room.toFixed(1)}px)`)

  // The column's edge is a drag handle. Dragging moves the edge, and the
  // width is kept for the next file; dragged wide, the cells add the hash and
  // the author; dragged narrow, the column stops at the date's width; a
  // double-click restores the default.
  assert.equal(await storedWidth(), null, 'nothing is stored before the column is dragged')
  const handle = page.locator('.gp-files__blame-resize')
  const handleBox = await handle.boundingBox()
  const edge = await row(page, 1).locator('.gp-files__blame').evaluate((el) => el.getBoundingClientRect().right)
  assert.ok(Math.abs(handleBox.x + handleBox.width / 2 - edge) <= 1, `the handle sits on the column\u2019s edge (${Math.round(handleBox.x + handleBox.width / 2)} vs ${Math.round(edge)})`)
  assert.equal(await handle.getAttribute('role'), 'separator')
  assert.ok((await handle.getAttribute('title')).includes('双击'), 'the handle explains the double-click')
  const drag = async (dx) => {
    const at = await handle.boundingBox()
    await page.mouse.move(at.x + at.width / 2, at.y + 60)
    await page.mouse.down()
    await page.mouse.move(at.x + at.width / 2 + dx, at.y + 60, { steps: 5 })
    await page.mouse.up()
  }
  const dragTo = async (width) => drag(width - (await columnWidth()))
  const wideWidth = defaultWidth + 180
  await dragTo(wideWidth)
  assert.ok(Math.abs(await columnWidth() - wideWidth) <= 1.5, `the column follows the drag (${Math.round(await columnWidth())} vs ${Math.round(wideWidth)})`)
  assert.equal(await storedWidth(), String(Math.round(wideWidth)), 'the width is stored')
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.gp-files__row .gp-files__blame--open')]
    .map((cell) => [...cell.children].map((part) => part.textContent))), [
    ['1111111', 'Ann Author', D1],
    ['2222222', 'Bob Builder', D2],
    ['1111111', 'Ann Author', D1],
    [],
    ['3333333', 'Ann Author', D3],
    ['1111111', 'Ann Author', D1],
  ], 'dragged wide, a cell says the hash, the author and the date')
  await page.locator('.gp-files__tree').getByText('new.txt', { exact: true }).click()
  await page.locator('.gp-files__tree').getByText('app.txt', { exact: true }).click()
  await row(page, 1).locator('.gp-files__blame').waitFor()
  assert.ok(Math.abs(await columnWidth() - wideWidth) <= 1.5, 'the dragged width is kept across files')
  await dragTo(150)
  assert.ok(Math.abs(await columnWidth() - 150) <= 1.5, `the column follows the drag back (${Math.round(await columnWidth())}px)`)
  assert.deepEqual(await openedText(), dates, 'dragged under the width the full text needs, the cells keep to the date')
  // Narrower than the date the column does not go, however far the drag reaches.
  await drag(-400)
  assert.ok(Math.abs(await columnWidth() - defaultWidth) <= 1, `the column stops at the date\u2019s width (${(await columnWidth()).toFixed(1)}px vs ${defaultWidth.toFixed(1)}px)`)
  assert.deepEqual(await openedText(), dates, 'and the date is still shown whole')
  assert.equal(await dateRoom().then((r) => r.whole), true)
  await handle.dblclick()
  await page.waitForFunction((w) => Math.abs(document.querySelector('.gp-files__row .gp-files__blame').getBoundingClientRect().width - w) < 1, defaultWidth)
  assert.equal(await storedWidth(), null, 'a double-click restores the default')
  assert.deepEqual(await openedText(), dates, 'and the cells say the date alone again')

  // A column dragged wide leaves the card less room than it wants: the card
  // gives up width before it covers the columns in front of the code.
  await drag(600)
  await page.mouse.move(2, 2)
  await cardGone(page)
  await restOn(page, 15)
  await card(page).waitFor()
  const squeezed = await lineBoxes(15)
  const frameNow = await page.locator('.gp-files__codewrap').boundingBox()
  box = await card(page).boundingBox()
  assert.ok(box.x >= squeezed.numbers.x + squeezed.numbers.width - 1, 'clear of the line numbers')
  assert.ok(box.width < 420, `the card gives up width (${Math.round(box.width)}px) before it covers the line numbers`)
  assert.ok(Math.abs(box.x + box.width - (frameNow.x + frameNow.width - 6)) <= 1.5, 'and takes all the room there is')
  await page.mouse.move(2, 2)
  await cardGone(page)
  await handle.dblclick()
  await page.waitForFunction((w) => Math.abs(document.querySelector('.gp-files__row .gp-files__blame').getBoundingClientRect().width - w) < 1, defaultWidth)

  // The frame around the code view changes none of the code view's ways.
  // Select-all copies the code only: the column stays out of the selection.
  await page.locator('.gp-files__row[data-line="2"] .gp-diff-cell').click({ position: { x: 4, y: 10 } })
  await page.keyboard.press('Control+a')
  const selection = await page.evaluate(() => window.getSelection()?.toString() ?? '')
  assert.equal(selection.split('\n').length, 40, 'select-all covers every line of a file that is mounted whole')
  assert.ok(selection.startsWith('one\n') && selection.endsWith('line 40'), selection.slice(0, 40))
  assert.ok(!/1111111|Ann Author|天前|未提交|\d{4}-\d{2}-\d{2}/.test(selection), 'the blame column is not part of the copied text')
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  // Find still opens in the framed view and reaches the code.
  await page.keyboard.press('Control+f')
  await page.locator('.gp-find input').waitFor()
  await page.locator('.gp-find input').fill('line 1')
  await page.waitForFunction(() => document.querySelectorAll('.gp-find-hit').length > 0)
  await page.locator('.gp-find input').press('Escape')
  await page.locator('.gp-find').waitFor({ state: 'detached' })
  // Past the wrap cap the view is a virtual window again: not every row is
  // mounted, and select-all says so.
  await page.locator('.gp-files__tree').getByText('huge.txt', { exact: true }).click()
  await page.locator('.gp-files__row[data-line="2499"]').waitFor({ state: 'detached' }).catch(() => {})
  await page.waitForFunction(() => document.querySelectorAll('.gp-files__row').length > 0 && document.querySelectorAll('.gp-files__row').length < 300)
  await page.locator('.gp-files__row[data-line="2"] .gp-diff-cell').click({ position: { x: 4, y: 10 } })
  await page.keyboard.press('Control+a')
  await page.waitForFunction(() => (document.querySelector('.gp-files__header')?.textContent ?? '').includes('文件较大'))
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  // The reader keeps the framed view inside the card it puts on top.
  await page.locator('.gp-files__bar-end button[aria-label="全屏查看文件"]').click()
  await page.locator('.gp-files__preview--full').waitFor()
  assert.equal(await page.locator('.gp-files__preview--full .gp-files__codewrap > .gp-files__code').count(), 1)
  await page.keyboard.press('Escape')
  await page.locator('.gp-files__preview--full').waitFor({ state: 'detached' })
  await page.locator('.gp-files__tree').getByText('app.txt', { exact: true }).click()
  await row(page, 1).waitFor()
  // Inside the full-screen reader a pinned card takes the first Escape as
  // well: the reader, which owns Escape there, closes on the next one.
  await page.mouse.move(2, 2)
  await page.locator('.gp-files__bar-end button[aria-label="全屏查看文件"]').click()
  await page.locator('.gp-files__preview--full').waitFor()
  // Let the reader's entrance animation finish before pressing a row. A click
  // while it is still scaling makes Playwright scroll the row into view; the
  // scroll event then lands after the click and dismisses the pin it just set.
  await page.evaluate(() => Promise.all(
    (document.querySelector('.gp-files__preview--full')?.getAnimations() ?? []).map((a) => a.finished.catch(() => {})),
  ))
  await row(page, 10).locator('.gp-files__blame').click()
  assert.equal(await page.locator('.gp-files__row[data-blame-same]').count(), 3, 'the pin is set inside the reader')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(80)
  assert.equal(await page.locator('.gp-files__row[data-blame-same]').count(), 0, 'the first Escape releases the pin')
  assert.equal(await page.locator('.gp-files__preview--full').count(), 1, 'and leaves the reader open')
  await page.keyboard.press('Escape')
  await page.locator('.gp-files__preview--full').waitFor({ state: 'detached' })

  // A file that cannot be blamed keeps the button, disabled, with its reason.
  await page.locator('.gp-files__tree').getByText('new.txt', { exact: true }).click()
  await row(page, 1).waitFor()
  assert.ok(await blameButton(page).isDisabled())
  assert.equal(await page.locator('.gp-files__blame').count(), 0, 'the column preference does not reach a file without blame')
  // The frame is there all the same: whether it exists must not depend on the
  // file, or a file gaining its blame would remount the code view.
  assert.equal(await page.locator('.gp-files__codewrap').count(), 1, 'every source view of a host that offers blame is framed')
  await page.evaluate(() => { document.querySelector('.gp-files__code').__framed = true })
  await restOn(page, 1)
  await page.waitForTimeout(650)
  assert.equal(await card(page).count(), 0)
  assert.ok(await page.evaluate(() => window.__ctl.blameCalls.every((q) => q.path !== 'new.txt')), 'an untracked file is never asked for')
  // Added to Git from here on: the same code view stays and gains its blame.
  await page.evaluate((changes) => {
    const ctl = window.__ctl
    ctl.snap = { ...ctl.snap, changes, checkedAt: ctl.snap.checkedAt + 1 }
  }, [change('app.txt', 'modified'), change('new.txt', 'modified')])
  await page.locator('.gp-files__refresh').click()
  await page.waitForFunction(() => document.querySelector('button[aria-label="逐行追溯（Blame）"]')?.disabled === false)
  assert.ok(await page.evaluate(() => document.querySelector('.gp-files__code').__framed === true), 'gaining blame does not remount the code view')
  await page.locator('.gp-files__tree').getByText('big.txt', { exact: true }).click()
  await row(page, 1).waitFor()
  assert.ok(await blameButton(page).isDisabled(), 'a file past the line limit is not offered either')
  assert.ok(await page.evaluate(() => window.__ctl.blameCalls.every((q) => q.path !== 'big.txt')), 'nor is a file past the line limit')

  // A finger is not a hover: its pointer events open nothing.
  await page.locator('.gp-files__tree').getByText('app.txt', { exact: true }).click()
  await row(page, 1).waitFor()
  await page.mouse.move(2, 2)
  assert.equal(await blameButton(page).getAttribute('aria-pressed'), 'true', 'the column preference is kept across files')
  await page.dispatchEvent('.gp-files__row[data-line="3"]', 'pointermove', { pointerType: 'touch', bubbles: true })
  await page.waitForTimeout(650)
  assert.equal(await card(page).count(), 0)
  // Tapping a blame cell is how a touch user opens the card.
  await page.dispatchEvent('.gp-files__row[data-line="0"] .gp-files__blame', 'click', { bubbles: true })
  await card(page).waitFor()
  assert.ok((await card(page).innerText()).includes('refactor: split the parser out'))

  // Switching the plugin setting off takes the blame away, and asks nothing more.
  const blamedBefore = await page.evaluate(() => window.__ctl.blameCalls.length)
  await page.evaluate(() => {
    const ctl = window.__ctl
    ctl.snap = { ...ctl.snap, filesBlame: false, checkedAt: ctl.snap.checkedAt + 1 }
  })
  // The sample polls hourly; the tree's refresh button asks for it now.
  await page.locator('.gp-files__refresh').click()
  await page.waitForFunction(() => document.querySelector('button[aria-label="逐行追溯（Blame）"]') === null)
  assert.equal(await page.locator('.gp-files__blame').count(), 0)
  assert.equal(await card(page).count(), 0)
  await restOn(page, 2)
  await page.waitForTimeout(650)
  assert.equal(await card(page).count(), 0)
  assert.equal(await page.evaluate(() => window.__ctl.blameCalls.length), blamedBefore, 'nothing is asked once the setting is off')
  assert.deepEqual(errors, [])
  await page.close()
}

{
  // A file past the wrap cap mounts a window of its rows, and a window often
  // begins in the middle of a run. Its first row is then a middle row of that
  // run: the run's one opening cell stays on the run's own first line, whether
  // that line is in the window or far above it.
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  await boot(page)
  await openFiles(page, 'huge.txt')
  await page.mouse.move(2, 2)
  await blameButton(page).click()
  await page.locator('.gp-files__row .gp-files__blame').first().waitFor()
  // What the view shows, read at once: the rows mounted, and which of them
  // carry an opening cell and a control.
  const view = () => page.evaluate(() => {
    const rows = [...document.querySelectorAll('.gp-files__row')]
    const lineOf = (el) => Number(el.getAttribute('data-line')) + 1
    return {
      lines: rows.map(lineOf),
      cells: rows.filter((el) => el.querySelector('.gp-files__blame') !== null).length,
      opened: rows.filter((el) => el.querySelector('.gp-files__blame--open') !== null).map(lineOf),
      controls: document.querySelectorAll('.gp-files__row button.gp-files__blame').length,
    }
  })
  const scrolled = async (top) => {
    await page.locator('.gp-files__code').evaluate((el, t) => { el.scrollTop = t }, top)
    // The mounted rows cover the view once the window has followed the scroll.
    await page.waitForFunction(() => {
      const code = document.querySelector('.gp-files__code')
      const rows = document.querySelectorAll('.gp-files__row')
      if (code === null || rows.length === 0) return false
      const box = code.getBoundingClientRect()
      const end = Math.min(box.bottom, box.top + code.scrollHeight - code.scrollTop)
      return rows[0].getBoundingClientRect().top <= box.top + 1 && rows[rows.length - 1].getBoundingClientRect().bottom >= end - 1
    })
  }
  let shown = await view()
  assert.deepEqual(shown.opened, [1], 'the first run opens on the first line')
  assert.ok(shown.lines.length < 300, `only a window of the rows is mounted (${shown.lines.length})`)
  for (const top of [4000, 4020, 8000, 38000, 39700, 49000]) {
    await scrolled(top)
    shown = await view()
    const first = shown.lines[0]
    const last = shown.lines[shown.lines.length - 1]
    // The runs begin on lines 1 and 2001: the one of them the window holds,
    // if any, is its only opening cell.
    const starts = [1, 2001].filter((line) => line >= first && line <= last)
    assert.deepEqual(shown.opened, starts, `scrollTop ${top}: a run opens only on its own first line (window ${first}-${last})`)
    assert.equal(shown.cells, shown.lines.length, 'every mounted row still carries its share of the column')
    assert.equal(shown.controls, starts.length, 'and only an opening cell is a control')
  }
  // Back at the top, the first run's opening cell is there again, alone.
  await scrolled(0)
  shown = await view()
  assert.deepEqual(shown.opened, [1])
  await page.close()
}

{
  // A drag of the column's edge moves the text of every line. A pinned card
  // is placed by where its line's text begins, so it is let go when the drag
  // begins — as a resized view lets it go — rather than left over other text.
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  await boot(page)
  await openFiles(page, 'app.txt')
  await page.mouse.move(2, 2)
  await blameButton(page).click()
  await page.locator('.gp-files__row .gp-files__blame').first().waitFor()
  const textStart = (line) => row(page, line).locator('.gp-diff-cell')
    .evaluate((el) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft))
  await row(page, 10).locator('.gp-files__blame').click()
  await card(page).waitFor()
  const wasLeft = (await card(page).boundingBox()).x
  assert.ok(Math.abs(wasLeft - (await textStart(10))) <= 1, 'the pinned card starts where line 10 begins')
  const at = await page.locator('.gp-files__blame-resize').boundingBox()
  await page.mouse.move(at.x + at.width / 2, at.y + 60)
  await page.mouse.down()
  await page.mouse.move(at.x + at.width / 2 + 120, at.y + 60, { steps: 4 })
  assert.equal(await card(page).count(), 0, 'the drag lets the pinned card go at once')
  await page.mouse.up()
  const nowLeft = await textStart(10)
  assert.ok(Math.abs(nowLeft - wasLeft - 120) <= 2, `the drag moved the line's text by its width (${Math.round(nowLeft)} vs ${Math.round(wasLeft)})`)
  // Pinned again, the card sits by the text where the drag left it.
  await row(page, 10).locator('.gp-files__blame').click()
  await card(page).waitFor()
  assert.ok(Math.abs((await card(page).boundingBox()).x - nowLeft) <= 1, 'a card pinned after the drag starts where the text begins now')
  await page.close()
}

{
  // A line with nothing on it raises no card, though its row is there and the
  // file has blame for it; the lines around it still do.
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  await boot(page)
  await openFiles(page, 'blank.txt')
  await page.mouse.move(2, 2)
  await row(page, 2).locator('.gp-diff-cell').hover({ position: { x: 8, y: 10 } })
  await page.waitForTimeout(650)
  assert.equal(await card(page).count(), 0, 'an empty line raises no card')
  assert.equal(await page.evaluate(() => window.__ctl.blameCalls.length), 0, 'and asks nothing')
  await restOn(page, 3)
  await cardShows(page, 'refactor: split the parser out')
  // Select-all and the copy that follows keep the empty line: the copied text
  // has the same lines as the file, without the NBSP a placeholder would bring
  // and without the line numbers or the blame column.
  await page.keyboard.press('Escape')
  await page.mouse.move(2, 2)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await blameButton(page).click()
  await page.locator('.gp-files__row .gp-files__blame').first().waitFor()
  await row(page, 1).locator('.gp-diff-cell').click({ position: { x: 4, y: 10 } })
  await page.keyboard.press('Control+a')
  const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '')
  assert.equal(selected, 'first\n\nthird', 'select-all copies the empty line as an empty line')
  assert.ok(!selected.includes('\u00a0'), 'no NBSP placeholder is copied')
  await page.keyboard.press('ControlOrMeta+c')
  await page.waitForFunction(async () => (await navigator.clipboard.readText()) === 'first\n\nthird')
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'first\n\nthird', 'the clipboard receives the empty line too')
  // A selection that starts and ends inside lines, with the empty line between
  // them, is serialized the same way: the browser's own range text keeps it.
  const partial = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('.gp-files__row .gp-diff-cell')]
    const textNode = (element) => document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()
    const range = document.createRange()
    range.setStart(textNode(cells[0]), 2)
    range.setEnd(textNode(cells[2]), 2)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    return selection.toString()
  })
  assert.equal(partial, 'rst\n\nth', 'a partial selection across the empty line keeps it as well')
  await page.close()
}

{
  // A file that changed since it was read: one silent re-read, then the answer.
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  await boot(page)
  await openFiles(page, 'app.txt')
  await page.mouse.move(2, 2)
  await page.evaluate(() => { window.__ctl.blameMode = 'stale' })
  const reads = await page.evaluate(() => window.__ctl.fileCalls.length)
  await restOn(page, 6)
  await page.waitForFunction(() => document.querySelector('.gp-blame-card')?.textContent?.includes('refactor: split the parser out'), null, { timeout: 5000 })
  assert.deepEqual(await page.evaluate(() => window.__ctl.blameCalls.map((q) => q.expectedSha256.slice(0, 1))), ['a', 'b'], 'the second query is for the text the re-read returned')
  assert.equal(await page.evaluate(() => window.__ctl.fileCalls.length), reads + 1, 'the file is read again once')
  await page.close()
}

{
  // A failed attempt says so and can be retried; an older host offers nothing.
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  await boot(page)
  await openFiles(page, 'app.txt')
  await page.mouse.move(2, 2)
  await page.evaluate(() => { window.__ctl.blameMode = 'fail' })
  await restOn(page, 2)
  await page.waitForFunction(() => document.querySelector('.gp-blame-card')?.textContent?.includes('读取逐行标注失败'), null, { timeout: 5000 })
  await card(page).getByRole('button', { name: '重试' }).click()
  await page.waitForFunction(() => document.querySelector('.gp-blame-card')?.textContent?.includes('refactor: split the parser out'), null, { timeout: 5000 })
  assert.equal(await page.evaluate(() => window.__ctl.blameCalls.length), 2)
  await page.close()

  const older = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  await boot(older, { snap: sample({ capabilities: { syncMerge: true } }) })
  await openFiles(older, 'app.txt')
  assert.equal(await blameButton(older).count(), 0, 'a host without the blame query offers no entry')
  await restOn(older, 2)
  await older.waitForTimeout(650)
  assert.equal(await card(older).count(), 0)
  assert.equal(await older.evaluate(() => window.__ctl.blameCalls.length), 0)
  await older.close()
}

{
  // The standing column's separator is a focusable value control: arrows move
  // it like a drag while the pointer gesture stays unchanged.
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  await boot(page)
  await openFiles(page, 'app.txt')
  await page.mouse.move(2, 2)
  await blameButton(page).click()
  await page.locator('.gp-files__row .gp-files__blame').first().waitFor()
  const handle = page.locator('.gp-files__blame-resize')
  const valueNow = async () => Number(await handle.getAttribute('aria-valuenow'))
  const columnWidth = () => row(page, 1).locator('.gp-files__blame').evaluate((el) => el.getBoundingClientRect().width)
  assert.equal(await handle.getAttribute('role'), 'separator')
  assert.equal(await handle.getAttribute('tabindex'), '0', 'the blame separator is in the tab order')
  const beforeValue = await valueNow()
  const beforeWidth = await columnWidth()
  assert.ok(beforeValue > 0 && Number(await handle.getAttribute('aria-valuemax')) >= beforeValue,
    'the separator exposes its current width inside measurable bounds')
  await handle.focus()
  assert.equal(await handle.evaluate((el) => document.activeElement === el), true, 'the separator accepts keyboard focus')
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction((value) => Number(document.querySelector('.gp-files__blame-resize')?.getAttribute('aria-valuenow')) > value, beforeValue)
  const afterWidth = await columnWidth()
  assert.ok((await valueNow()) > beforeValue, 'ArrowRight advances aria-valuenow')
  assert.ok(Math.abs(afterWidth - beforeWidth - 10) <= 1.5, `ArrowRight widens the column by the keyboard step (${afterWidth - beforeWidth}px)`)
  await page.close()
}

await browser.close()
