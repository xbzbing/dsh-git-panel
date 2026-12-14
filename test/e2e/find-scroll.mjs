/**
 * In-diff Find keeps the row window honest while the reader scrolls (issue
 * #201): the window must follow the viewport, never stay snapped onto the
 * active match. A window pinned to the match leaves the viewport inside the
 * spacer band, which paints as an empty (blank) pane — the reported black
 * screen. The snap is only allowed for the frame that reveals a match from
 * Find navigation.
 *
 * Also pins the remaining navigation contract: next-match still scrolls the
 * active hit into view, and closing Find releases the window immediately.
 *
 * Isolated file:// harness, no dsh server. Requires test/e2e/setup.mjs first.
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
  --dsw-alias-label-caption:#81858c;
  --dsw-alias-state-business-primary:#4176e6;--dsw-alias-state-error-primary:#ec1313;
  --dsw-alias-state-success-primary:#22c55e;--dsw-alias-state-warn-primary:#f59e0b;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
  #panel{border:0!important}`

const SNAP = {
  root: '/work/fixture-repo', branch: 'main', head: 'ba78eb4', unborn: false, dirty: true,
  staged: 0, modified: 1, untracked: 0, ahead: 0, behind: 0, hasUpstream: true,
  remote: null, lastCommit: null,
  changes: [{ path: 'a.txt', status: 'modified', staged: false, isDirectory: false }],
  stats: { fileCount: 1, staged: 0, modified: 1, untracked: 0, insertions: 300, deletions: 0, lastChangeAt: Date.now(), headCommittedAt: null },
  truncated: false, refreshIntervalMs: 0, showInputPill: true, suggestEnabled: true,
  defaultDiffView: 'unified', checkedAt: Date.now(),
}

// One hunk of 300 added lines; every 20th carries the search term, so 15
// matches sit far apart and a single match spans only one row.
const LINES = ['diff --git a/a.txt b/a.txt', '--- a/a.txt', '+++ b/a.txt', '@@ -1 +1,300 @@']
for (let i = 1; i <= 300; i++) LINES.push(i % 20 === 0 ? `+whitelist line ${i}` : `+line ${i} of the big fixture file`)
const DIFF = { text: LINES.join('\n') + '\n', newLines: 300 }

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
const errors = []
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message))

await page.goto(harness)
await page.addStyleTag({ content: THEME })
await page.addScriptTag({ path: resolve(E2E, 'mock-rpc.mjs') })
await page.addScriptTag({ path: resolve(E2E, 'client.js') })

await page.evaluate(async ({ snap, diff }) => {
  const { connection, fixture } = window.createGitPanelMock(snap)
  fixture.diffFullText = diff.text
  fixture.diffFullNewLines = diff.newLines
  const registered = {}
  const dictionaries = {}
  const ctx = {
    get: (k) => ({ connection })[k],
    effect: (cb) => { try { cb() } catch { /* ignore */ } },
    on: () => () => {},
    inject: (_d, cb) => cb(ctx),
    slots: { inject: (_n, p) => p(), register: (reg, component) => { registered[reg.name] = { reg, component }; return () => {} } },
    locale: {
      register: (ns, dict) => { dictionaries[ns] = dict },
      bind: (ns) => (key, params) => {
        const text = dictionaries[ns]?.zh?.[key] ?? key
        return params === undefined ? text : text.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m))
      },
    },
  }
  window.__getLoaded().apply(ctx)
  await new Promise((r) => setTimeout(r, 500))
  const panelHost = document.getElementById('panel')
  panelHost.style.width = '960px'
  panelHost.style.height = '720px'
  window.ReactDOM.createRoot(panelHost).render(registered['conversation.view'].component({ sessionId: 'sess-1' }))
  await new Promise((r) => setTimeout(r, 700))
  document.querySelector('.gp-changes .gp-file-row')?.click()
  await new Promise((r) => setTimeout(r, 600))
}, { snap: SNAP, diff: DIFF })

/** What the diff scroller currently paints: the mounted window and the element
 * under the viewport's centre (a spacer/body means the reader sees blank). */
const measure = () => page.evaluate(() => {
  const scroll = document.querySelector('.gp-diff__scroll')
  if (scroll === null) return { missing: true }
  const rows = [...scroll.querySelectorAll('[data-r]')].map((n) => Number(n.dataset.r))
  const rect = scroll.getBoundingClientRect()
  const centre = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
  return {
    top: scroll.scrollTop,
    client: scroll.clientHeight,
    full: scroll.scrollHeight,
    mounted: rows.length,
    rowMin: rows.length === 0 ? -1 : Math.min(...rows),
    rowMax: rows.length === 0 ? -1 : Math.max(...rows),
    centre: centre === null ? '' : `${centre.tagName}:${String(centre.className)}`,
  }
})

const initial = await measure()
assert.ok(initial.mounted > 0 && initial.mounted < 60, `the diff is windowed, not fully mounted (${initial.mounted})`)
assert.ok(initial.full > 5000, `the scroller keeps its full height (${initial.full})`)

// Ctrl/Cmd+F opens Find over the diff; the query matches lines spread across
// the whole 300-line hunk.
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f')
await page.waitForSelector('.gp-find__input')
await page.locator('.gp-find__input').fill('whitelist')
await page.waitForFunction(() => document.querySelector('.gp-find__count')?.textContent === '1/15')
const afterFind = await measure()
assert.ok(afterFind.top > 0, 'the first match was revealed by scrolling')

/** Scroll to `top` and let the tracker + window settle. */
const scrollTo = async (top) => {
  await page.evaluate((value) => { document.querySelector('.gp-diff__scroll').scrollTop = value }, top)
  await page.waitForTimeout(350)
  return measure()
}

// The reported bug: scroll far away from the active match with Find open. The
// window has to follow the viewport; pinning it to the match leaves an empty
// spacer under the pointer.
const far = await scrollTo(4200)
assert.ok(far.rowMin > 150, `the window followed the scroll (mounted ${far.rowMin}..${far.rowMax})`)
assert.ok(far.mounted < 60, `the window stays bounded (${far.mounted} rows)`)
assert.match(far.centre, /gp-diff-cell/, 'the viewport centre paints a code row, not the spacer')

// Closing Find must not leave the window tied to the old match either.
await page.locator('.gp-find__input').press('Escape')
await page.waitForFunction(() => document.querySelector('.gp-find') === null)
const afterClose = await scrollTo(800)
assert.ok(afterClose.rowMin < 60 && afterClose.rowMax > 40, `the window follows the viewport after closing Find (mounted ${afterClose.rowMin}..${afterClose.rowMax})`)
assert.match(afterClose.centre, /gp-diff-cell/, 'the viewport centre still paints a code row after closing Find')

// Reopening Find and stepping to the next match must still reveal it: the
// active hit has to sit inside the scroller's visible box.
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f')
await page.waitForSelector('.gp-find__input')
await page.locator('.gp-find__input').fill('whitelist')
await page.waitForFunction(() => document.querySelector('.gp-find__count')?.textContent === '1/15')
await page.locator('.gp-find__input').press('Enter')
await page.waitForFunction(() => document.querySelector('.gp-find__count')?.textContent === '2/15')
await page.waitForTimeout(250)
const revealed = await page.evaluate(() => {
  const scroll = document.querySelector('.gp-diff__scroll')
  const hit = document.querySelector('.gp-find-hit--active')
  if (scroll === null || hit === null) return { hit: hit !== null, inside: false }
  const box = scroll.getBoundingClientRect()
  const r = hit.getBoundingClientRect()
  return { hit: true, inside: r.top >= box.top && r.bottom <= box.bottom, top: r.top, boxTop: box.top, boxBottom: box.bottom }
})
assert.equal(revealed.hit, true, 'the active hit is mounted after stepping')
assert.equal(revealed.inside, true, 'stepping to the next match scrolls the hit into view')

// The same contract in the Files preview (CodePreview), whose rows are a
// uniform-height virtual grid: a search in a 5100-line file must not pin the
// window to the hit once the reader scrolls away.
await page.locator('.gp-find__input').press('Escape')
await page.waitForFunction(() => document.querySelector('.gp-find') === null)
await page.evaluate(() => {
  const tabs = [...document.querySelectorAll('.gp-panel [role="tab"]')]
  tabs.find((tab) => (tab.textContent || '').includes('files') || (tab.textContent || '').includes('文件'))?.click()
})
await page.waitForSelector('.gp-files__tree .gp-tree-row')
await page.evaluate(() => {
  const row = [...document.querySelectorAll('.gp-files__tree .gp-tree-row')]
    .find((r) => (r.textContent || '').includes('big.js'))
  row?.click()
})
await page.waitForSelector('.gp-files__code')
await page.waitForTimeout(400)

const preview = () => page.evaluate(() => {
  const scroll = document.querySelector('.gp-files__code')
  if (scroll === null) return { missing: true }
  const rows = [...scroll.querySelectorAll('.gp-files__row')].map((n) => Number(n.dataset.line))
  const rect = scroll.getBoundingClientRect()
  const centre = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
  return {
    top: scroll.scrollTop,
    client: scroll.clientHeight,
    full: scroll.scrollHeight,
    mounted: rows.length,
    rowMin: rows.length === 0 ? -1 : Math.min(...rows),
    rowMax: rows.length === 0 ? -1 : Math.max(...rows),
    centre: centre === null ? '' : `${centre.tagName}:${String(centre.className)}`,
  }
})

const previewBefore = await preview()
assert.ok(previewBefore.mounted > 0 && previewBefore.mounted < 80, `the preview is windowed (${previewBefore.mounted} rows)`)
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f')
await page.waitForSelector('.gp-find__input')
await page.locator('.gp-find__input').fill('line 1234')
await page.waitForFunction(() => document.querySelector('.gp-find__count')?.textContent === '1/1')
await page.waitForTimeout(300)
const previewHit = await page.evaluate(() => {
  const scroll = document.querySelector('.gp-files__code')
  const hit = document.querySelector('.gp-find-hit--active')
  if (scroll === null || hit === null) return { hit: hit !== null, inside: false }
  const box = scroll.getBoundingClientRect()
  const r = hit.getBoundingClientRect()
  return { hit: true, inside: r.top >= box.top && r.bottom <= box.bottom }
})
assert.deepEqual(previewHit, { hit: true, inside: true }, 'the preview reveals the match it just found')

await page.evaluate(() => { document.querySelector('.gp-files__code').scrollTop = 30000 })
await page.waitForTimeout(350)
const previewFar = await preview()
assert.ok(previewFar.rowMin > 800, `the preview window followed the scroll (mounted ${previewFar.rowMin}..${previewFar.rowMax})`)
assert.ok(previewFar.mounted < 80, `the preview window stays bounded (${previewFar.mounted} rows)`)
assert.match(previewFar.centre, /gp-files__row|gp-diff-cell/, 'the preview paints code rows, not the spacer')

assert.deepEqual(errors, [])
await browser.close()
