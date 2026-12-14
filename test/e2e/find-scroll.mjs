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
  stats: { fileCount: 1, staged: 0, modified: 1, untracked: 0, insertions: 2, deletions: 2, lastChangeAt: Date.now(), headCommittedAt: null },
  truncated: false, refreshIntervalMs: 0, showInputPill: true, suggestEnabled: true,
  defaultDiffView: 'unified', checkedAt: Date.now(),
}

// The first two split hits share a visual row but belong to different cells.
const LINES = ['diff --git a/a.txt b/a.txt', '--- a/a.txt', '+++ b/a.txt', '@@ -1,300 +1,300 @@']
for (let i = 1; i <= 300; i++) {
  if (i === 20) LINES.push('-whitelist old at 20', '+whitelist new at 20')
  else if (i === 260) LINES.push('-old at 260', '+whitelist new at 260')
  else LINES.push(` context line ${i}`)
}
const DIFF = { text: LINES.join('\n') + '\n', newLines: 300 }

const FILE = 'find-scroll.txt'
const CONTENT = Array.from({ length: 5101 }, (_, i) => {
  if (i === 1234) return 'whitelist then whitelist at 1234'
  if (i === 3800) return 'whitelist at 3800'
  return `line ${i}`
}).join('\n') + '\n'

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
const errors = []
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message))

await page.goto(harness)
await page.addStyleTag({ content: THEME })
await page.addScriptTag({ path: resolve(E2E, 'mock-rpc.mjs') })
await page.addScriptTag({ path: resolve(E2E, 'client.js') })

await page.evaluate(({ snap, diff, file, content }) => {
  const { connection, fixture } = window.createGitPanelMock(snap)
  fixture.diffFullText = diff.text
  fixture.diffFullNewLines = diff.newLines
  fixture.rootExtraEntries.push({ name: file, dir: false, size: content.length })
  fixture.textOverrides[file] = content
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
  const panelHost = document.getElementById('panel')
  panelHost.style.width = '960px'
  panelHost.style.height = '720px'
  window.ReactDOM.createRoot(panelHost).render(registered['conversation.view'].component({ sessionId: 'sess-1' }))
}, { snap: SNAP, diff: DIFF, file: FILE, content: CONTENT })

const panel = page.locator('#panel .gp-panel')
const shortcut = process.platform === 'darwin' ? 'Meta+f' : 'Control+f'

function reader(scope, scrollSelector, rowSelector, rowAttr, mountLimit, xFraction = 0.5) {
  const scroll = page.locator(scrollSelector)
  const bar = scope.locator('.gp-find')
  const input = bar.getByRole('textbox', { name: '在此文件中查找', exact: true })
  return {
    scroll,
    async openFind() {
      await page.keyboard.press(shortcut)
      await input.fill('whitelist')
    },
    async closeFind() {
      await input.press('Escape')
      await bar.waitFor({ state: 'detached' })
    },
    next: () => input.press('Enter'),
    async revealed(index, markSelector) {
      await bar.getByText(`${index}/3`, { exact: true }).waitFor()
      await page.waitForFunction(({ scrollSelector, markSelector }) => {
        const scroller = document.querySelector(scrollSelector)
        const mark = scroller?.querySelector(`${markSelector}.gp-find-hit--active`)
        if (mark == null) return false
        const box = scroller.getBoundingClientRect()
        const hit = mark.getBoundingClientRect()
        const painted = document.elementFromPoint((hit.left + hit.right) / 2, (hit.top + hit.bottom) / 2)
        return hit.top >= box.top && hit.bottom <= box.top + scroller.clientHeight &&
          hit.left >= box.left && hit.right <= box.left + scroller.clientWidth && mark.contains(painted)
      }, { scrollSelector, markSelector })
    },
    // Hit-test an actual row, not an overscan row that merely exists in the DOM.
    // Split probes at the viewport's mid-height in the right code column.
    async atOffset(top, minRow, maxRow, { move = true } = {}) {
      if (move) await scroll.evaluate((el, y) => { el.scrollTop = y }, top)
      const result = await page.waitForFunction(({ scrollSelector, rowSelector, rowAttr, xFraction, top, minRow, maxRow }) => {
        const el = document.querySelector(scrollSelector)
        if (el === null || el.scrollTop !== top) return false
        const rect = el.getBoundingClientRect()
        const node = document.elementFromPoint(rect.left + el.clientWidth * xFraction, rect.top + el.clientHeight / 2)
        const row = node?.closest(rowSelector)
        if (!row || !el.contains(row)) return false
        const centreRow = Number(row.getAttribute(rowAttr))
        if (centreRow < minRow || centreRow > maxRow) return false
        const mounted = new Set([...el.querySelectorAll(rowSelector)].map((r) => r.getAttribute(rowAttr))).size
        return { centreRow, mounted, full: el.scrollHeight }
      }, { scrollSelector, rowSelector, rowAttr, xFraction, top, minRow, maxRow })
      const view = await result.jsonValue()
      await result.dispose()
      assert.ok(view.mounted > 0 && view.mounted < mountLimit, `at ${top}px in ${scrollSelector}, mounted ${view.mounted} rows (limit ${mountLimit})`)
      return view
    },
  }
}

const changesTab = panel.getByRole('tab', { name: '变更记录', exact: true })
const filesTab = panel.getByRole('tab', { name: '文件浏览', exact: true })
await changesTab.click()
await panel.locator('.gp-changes .gp-file-row .gp-tree-name[title="a.txt"]').click()
const diff = reader(panel.locator('.gp-changes .gp-diff__wrap'), '.gp-changes .gp-diff__scroll', '[data-r]', 'data-r', 60, 0.75)
const initial = await diff.atOffset(0, 1, 35, { move: false })
assert.ok(initial.full > 5000, `the diff scroller keeps its full height (${initial.full})`)

// The original unified black screen: with Find open, scrolling away must put
// a real row in the viewport centre and unmount the old hit, not paint spacer.
const unifiedFirst = '.gp-diff__unified .gp-diff-cell[data-r="20"].gp-diff-row--del'
await diff.openFind()
await diff.revealed(1, `${unifiedFirst} > mark`)
assert.ok(await diff.scroll.evaluate((el) => el.scrollTop) > 0, 'the first diff match was revealed by scrolling')
await diff.atOffset(4200, 200, 250)
assert.equal(await diff.scroll.locator(unifiedFirst).count(), 0, 'unified Find does not keep the old row mounted')
await diff.closeFind()
await diff.atOffset(800, 35, 75)

await panel.getByRole('button', { name: '切换为左右对比', exact: true }).click()
const diffFirst = '.gp-diff__side .gp-diff-cell[data-r="20"]'
const diffDistant = '.gp-diff__side .gp-diff-cell[data-r="260"].gp-diff-row--add'
await diff.openFind()
await diff.revealed(1, `${diffFirst}.gp-diff-row--del > mark`)

// The active row must unmount when the reader scrolls away with Find still open.
await diff.atOffset(4200, 200, 250)
assert.equal(await diff.scroll.locator(diffFirst).count(), 0, 'both split hits are offscreen before Enter')
await diff.next()
await diff.revealed(2, `${diffFirst}.gp-diff-row--add > mark`)
assert.equal(await diff.scroll.locator(diffDistant).count(), 0, 'the distant diff hit is offscreen before Enter')
await diff.next()
await diff.revealed(3, `${diffDistant} > mark`)
await diff.closeFind()
await diff.atOffset(800, 35, 75)

// The same contract in Files, including two occurrences in the very same cell.
await filesTab.click()
await panel.locator('.gp-files__tree').getByRole('button', { name: FILE, exact: true }).click()
const previewSelector = `.gp-files__code[aria-label="文件预览：${FILE}"]`
const preview = reader(panel.locator(previewSelector), previewSelector, '.gp-files__row[data-line]', 'data-line', 80)
const previewFirst = '.gp-files__row[data-line="1234"]'
const previewDistant = '.gp-files__row[data-line="3800"]'
await preview.atOffset(0, 1, 35, { move: false })

await preview.openFind()
await preview.revealed(1, `${previewFirst} mark:nth-of-type(1)`)
const previewFar = await preview.atOffset(30000, 1500, 1540)
assert.equal(await preview.scroll.locator(previewFirst).count(), 0, `the first preview hit is offscreen at centre row ${previewFar.centreRow}`)

// The retained preview can hide and return with Find still open. A completed
// reveal must not replay and jump the user back from their reading position.
await changesTab.click()
await preview.scroll.waitFor({ state: 'hidden' })
await filesTab.click()
const previewRestored = await preview.atOffset(30000, 1500, 1540, { move: false })
assert.equal(previewRestored.centreRow, previewFar.centreRow, 'returning to Files preserves the same reading position')

await preview.next()
await preview.revealed(2, `${previewFirst} mark:nth-of-type(2)`)
assert.equal(await preview.scroll.locator(previewDistant).count(), 0, 'the distant preview hit is offscreen before Enter')
await preview.next()
await preview.revealed(3, `${previewDistant} mark`)
await preview.closeFind()
await preview.atOffset(10000, 500, 540)

assert.deepEqual(errors, [])
await browser.close()
