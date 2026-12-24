/**
 * Review capture: Files preview toolbar at phone and desktop widths. Compact at
 * a phone width drills into a single bar (plain files have no source/render
 * switcher, so the trailing icons must stay pinned to the right edge); the wide
 * bar keeps the path, both copy buttons, the official source/render switcher
 * and the fullscreen reading entry. Also locks the wrap contract: the trailing
 * cluster is one flex item, so a narrow preview moves it whole instead of
 * splitting its buttons across rows. The tree status bar also keeps refresh
 * right-aligned with an unresolved root or an elided path in all three layouts.
 * Run setup.mjs first.
 */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const DIR = dirname(fileURLToPath(import.meta.url))
const OUT = resolve(DIR, '../../docs/local/review')
const harness = 'file://' + resolve(DIR, 'harness.html')
const THEME = `body{margin:0;font:13px system-ui,sans-serif;
--dsw-alias-bg-base:#fff;--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#fff;
--dsw-alias-bg-layer-3:#fff;--dsw-alias-border-l1:#0000000a;--dsw-alias-border-l2:#0000001a;
--dsw-alias-interactive-bg-hover:#2631480f;--dsw-alias-label-primary:#0f1115;
--dsw-alias-label-secondary:#61666b;--dsw-alias-label-tertiary:#81858c;
--dsw-alias-state-business-primary:#4176e6;--dsw-alias-state-error-primary:#ec1313;
--dsw-alias-state-success-primary:#22c55e;--dsw-alias-state-warn-primary:#f59e0b;
background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
#panel{border:0!important}`

const SNAP = {
  root: 'fixture-repo', branch: 'main', head: 'de54fc0', unborn: false, dirty: false,
  staged: 0, modified: 0, untracked: 0, ahead: 0, behind: 0, hasUpstream: true,
  remote: { name: 'origin', webUrl: 'https://github.com/example/repo', hostKind: 'github' },
  lastCommit: null, changes: [],
  stats: { fileCount: 0, staged: 0, modified: 0, untracked: 0, insertions: 0, deletions: 0, lastChangeAt: null, headCommittedAt: null },
  truncated: false, refreshIntervalMs: 0, showInputPill: true,
  defaultDiffView: 'unified', checkedAt: Date.now(),
}

mkdirSync(OUT, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 900, height: 900 } })
const errors = []
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message))
await page.goto(harness)
await page.addStyleTag({ content: THEME })
await page.addScriptTag({ path: resolve(DIR, 'client.js') })

await page.evaluate(async (snap) => {
  const entry = window.__getLoaded()
  const connection = {
    rpc: {
      call: async (_c, endpoint, payload) => {
        const request = payload && payload.args && payload.args.request
        const statusFixture = window.__statusFixture?.sessionId === request?.sessionId ? window.__statusFixture : null
        if (endpoint === 'dbGitPanel/snapshot') return statusFixture === null
          ? { ok: true, value: { ok: true, value: snap } }
          : { ok: true, value: { ok: false, error: { code: 'not-a-git-repo', ...(statusFixture.root === null ? {} : { cwd: statusFixture.root }) } } }
        if (endpoint === 'dbGitPanel/query') {
          const q = request.query
          // No scan-derived cwd: the rootless case represents an older host
          // whose non-Git failure omits cwd, with no root-menu candidates.
          if (statusFixture !== null && q.kind === 'repo-list') return { ok: true, value: { ok: false, error: { code: 'not-a-git-repo' } } }
          if (q.kind === 'history') return { ok: true, value: { ok: true, value: { kind: 'history', total: 0, commits: [] } } }
          if (q.kind === 'branches') return { ok: true, value: { ok: true, value: { kind: 'branches', current: 'main', defaultBranch: null, local: [{ name: 'main', shortHash: 'de54fc0' }], remote: [] } } }
          if (q.kind === 'tags') return { ok: true, value: { ok: true, value: { kind: 'tags', tags: [] } } }
          if (q.kind === 'authors') return { ok: true, value: { ok: true, value: { kind: 'authors', authors: [] } } }
          if (q.kind === 'dir-list') {
            if (statusFixture?.holdRead) await new Promise((done) => { statusFixture.releaseRead = done })
            return { ok: true, value: { ok: true, value: { kind: 'dir-list', path: q.path, truncated: false, entries: q.path === ''
              ? ['README.md', 'b.md', 'a.txt', 'large.txt', 'a.html', 'picture.png'].map((name) => ({ name, dir: false, size: 24 }))
              : [] } } }
          }
          if (q.kind === 'file-content') {
            // The switch-stability scenario parks this read to make the loading
            // state observable; every other read answers at once.
            const delay = window.__fileContentDelay || 0
            if (delay > 0) await new Promise((r) => setTimeout(r, delay))
            if (q.path === 'picture.png') return { ok: true, value: { ok: true, value: {
              kind: 'file-content', path: q.path, variant: 'image',
              dataUrl: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="blue"/></svg>'),
            } } }
            const md = typeof q.path === 'string' && q.path.endsWith('.md')
            const content = q.path === 'large.txt' ? 'line\n'.repeat(2001)
              : q.path === 'a.html' ? '<!doctype html><h1>Preview</h1>'
              : md ? `# ${q.path}\n\nbody line\n` : 'const x = 1\n'
            return { ok: true, value: { ok: true, value: {
              kind: 'file-content', path: q.path, variant: 'text', content, lines: content.split('\n').length,
            } } }
          }
          if (q.kind === 'last-commit-message') return { ok: true, value: { ok: true, value: { kind: 'last-commit-message', message: '' } } }
        }
        if (endpoint === 'dbGitPanel/run') return { ok: true, value: { ok: true, snapshot: snap } }
        if (endpoint === 'dbGitPanel/version') return { ok: true, value: { current: '0.1.0', repositoryUrl: 'https://github.com/xbzbing/dsh-git-panel', updateAvailable: false, checkedRemote: false } }
        return { ok: false, error: { code: 'git-error', message: 'unhandled ' + endpoint } }
      },
    },
  }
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
  entry.apply(ctx)
  const ns = Object.keys(dictionaries)[0]
  window.__t = (key) => dictionaries[ns]?.zh?.[key] ?? key
  await new Promise((r) => setTimeout(r, 600))
  const panelHost = document.getElementById('panel')
  panelHost.style.width = '390px'
  window.ReactDOM.createRoot(panelHost).render(registered['conversation.view'].component({ sessionId: 'sess-1' }))
  await new Promise((r) => setTimeout(r, 600))
  window.__panelHost = panelHost
  window.__mountStatusPanel = ({ sessionId, width, host, root }) => {
    window.__statusFixture = { sessionId, root, holdRead: false }
    const container = document.createElement('div')
    container.id = 'files-status-fixture'
    container.style.cssText = `width:${width}px;height:600px`
    panelHost.before(container)
    const reactRoot = window.ReactDOM.createRoot(container)
    // Exercise the same Panel component on its conversation and sidebar hosts.
    reactRoot.render(window.React.cloneElement(registered['conversation.view'].component({ sessionId }), { host }))
    window.__unmountStatusPanel = () => { reactRoot.unmount(); container.remove() }
  }
  window.__openFile = async (name) => {
    if (!document.querySelector('.gp-files')) {
      const tab = [...document.querySelectorAll('.gp-tabbar [role="tab"], .gp-tabbar button')]
        .find((b) => /文件浏览|tab\.files/.test(b.textContent || ''))
      tab?.click()
      await new Promise((r) => setTimeout(r, 500))
    }
    document.querySelector('.gp-files__bar .gp-subhead__back')?.click()
    await new Promise((r) => setTimeout(r, 250))
    const row = [...document.querySelectorAll('.gp-files__tree .gp-tree-row')].find((r) => (r.textContent || '').includes(name))
    row?.click()
    await new Promise((r) => setTimeout(r, 400))
  }
  window.__measureBar = () => {
    const compact = document.querySelector('.gp-panel')?.getAttribute('data-layout') === 'compact'
    const bar = document.querySelector(compact ? '.gp-files__bar--compact' : '.gp-files__bar')
    if (!bar) return { error: 'no compact bar' }
    const box = bar.getBoundingClientRect()
    const padRight = parseFloat(getComputedStyle(bar).paddingRight)
    const rect = (n) => { const b = n?.getBoundingClientRect(); return b ? { left: Math.round(b.left), right: Math.round(b.right), top: Math.round(b.top), h: Math.round(b.height) } : null }
    const end = bar.querySelector('.gp-files__bar-end')
    const back = bar.querySelector('.gp-subhead__back')
    const seg = bar.querySelector('[role="tablist"]')
    return {
      barBox: { right: Math.round(box.right), left: Math.round(box.left), h: Math.round(box.height) },
      contentRight: Math.round(box.right - padRight),
      back: rect(back),
      seg: rect(seg),
      end: rect(end),
      full: rect(bar.querySelector('[aria-label="files.fullscreen"]')),
      props: rect(bar.querySelector('[aria-label="files.propsTitle"]')),
      rows: new Set(['.gp-subhead__back', '.gp-files__bar-end', '[role="tablist"]']
        .flatMap((sel) => [...bar.querySelectorAll(sel)]
          .map((n) => { const b = n.getBoundingClientRect(); return Math.round(b.top + b.height / 2) }))).size,
      // Trailing buttons loose in the bar (neither the path nor the back entry)
      // mean the cluster is not one item and a wrap can split it.
      stray: [...bar.children].filter((c) => c.tagName === 'BUTTON'
        && !c.classList.contains('gp-files__path') && !c.classList.contains('gp-subhead__back')).length,
      overflowX: bar.scrollWidth > bar.clientWidth + 1,
    }
  }
}, SNAP)

const report = {}
for (const width of [1000, 640, 620, 390, 304]) {
  await page.evaluate((w) => { window.__panelHost.style.width = w + 'px' }, width)
  await page.waitForTimeout(250)
  report[width] = {}
  for (const name of ['a.txt', 'README.md']) {
    const key = name.endsWith('.md') ? 'rich' : 'plain'
    await page.evaluate((n) => window.__openFile(n), name)
    report[width][key] = await page.evaluate(() => window.__measureBar())
    const bar = resolve(OUT, `files-bar-${width}-${key}.png`)
    await page.locator('.gp-files__bar').screenshot({ path: bar })
    const panel = resolve(OUT, `files-panel-${width}-${key}.png`)
    await page.locator('.gp-panel').screenshot({ path: panel })
  }
}

console.log(JSON.stringify(report, null, 2))
if (errors.length) console.log('CONSOLE ERRORS:', errors)

// ── Wrap contract ──────────────────────────────────────────────────────────
const rowCenter = (r) => (r === null ? null : Math.round(r.top + r.h / 2))
for (const [width, keys] of Object.entries(report)) {
  for (const [key, m] of Object.entries(keys)) {
    const tag = `${width}/${key}`
    assert.equal(m.overflowX, false, `${tag}: the bar never scrolls sideways`)
    assert.equal(m.stray, 0, `${tag}: every trailing button sits inside .gp-files__bar-end (${m.stray} loose)`)
    if (m.end !== null) assert.ok(m.end.h <= 44, `${tag}: the cluster stays one row tall (${m.end.h}px)`)
    if (m.rows > 1 && m.seg !== null && rowCenter(m.end) !== rowCenter(m.seg)) {
      assert.ok(m.end.right >= m.contentRight - 8,
        `${tag}: a cluster on its own row hugs the right edge (right ${m.end.right} vs content ${m.contentRight})`)
    }
  }
}
// The reported case: a narrow wide-tier preview (640px panel) keeps the
// source/render switcher on row one and drops the whole cluster below it.
assert.notEqual(report[640].rich.end, null, 'the wide bar wraps its buttons as one group')
assert.equal(report[640].rich.rows, 2, 'at 640 the cluster wraps to its own row under the switcher')

// ── Switch stability ──────────────────────────────────────────────────────
// A document switch blanks the body to its loading state; the bar must keep
// the settled file's shape while the read is parked: the mode switch and the
// content actions must not unmount for the loading frame and come back with
// the content.
const switchStability = await page.evaluate(async () => {
  window.__panelHost.style.width = '900px'
  await new Promise((r) => setTimeout(r, 300))
  // The width loop ends in the compact drill-in: return to the tree first.
  document.querySelector('.gp-files__bar--compact .gp-subhead__back')?.click()
  await new Promise((r) => setTimeout(r, 250))
  const row = (name) => [...document.querySelectorAll('.gp-files__tree .gp-tree-row')]
    .find((r) => (r.textContent || '').includes(name))
  row('README.md')?.click()
  await new Promise((r) => setTimeout(r, 400))
  const shape = () => {
    const bar = document.querySelector('.gp-files__bar')
    const end = bar?.querySelector('.gp-files__bar-end') ?? null
    const endButtons = end === null ? [] : [...end.querySelectorAll('button')]
    const seg = bar?.querySelector('.gp-files__mode-seg') ?? null
    return {
      height: bar === null ? 0 : Math.round(bar.getBoundingClientRect().height),
      buttons: endButtons.map((b) => b.getAttribute('aria-label') || b.textContent || '').join('|'),
      seg: seg !== null,
      segWidth: seg === null ? 0 : Math.round(seg.getBoundingClientRect().width),
      endWidth: end === null ? 0 : Math.round(end.getBoundingClientRect().width),
      path: (bar?.querySelector('.gp-files__path')?.textContent || '').trim(),
      propsDisabled: endButtons.length === 0 ? null : endButtons[endButtons.length - 1].disabled,
      body: (document.querySelector('.gp-files__preview-content')?.textContent || '').trim().slice(0, 24),
    }
  }
  const before = shape()
  window.__fileContentDelay = 500
  row('b.md')?.click()
  await new Promise((r) => setTimeout(r, 120))
  const during = shape()
  await new Promise((r) => setTimeout(r, 700))
  const after = shape()
  window.__fileContentDelay = 0
  return { before, during, after }
})
assert.equal(switchStability.during.path, 'b.md', 'the bar follows the new path at once')
assert.match(switchStability.during.body, /加载中/, 'the parked read still shows the loading state in the body')
assert.equal(switchStability.during.height, switchStability.before.height, 'the bar keeps its height while the read is in flight')
assert.deepEqual(switchStability.during.buttons, switchStability.before.buttons, 'the content actions stay mounted while the read is in flight')
assert.equal(switchStability.during.seg, switchStability.before.seg, 'the mode switch stays mounted while the read is in flight')
assert.equal(switchStability.during.segWidth, switchStability.before.segWidth, 'the mode switch keeps its width while the read is in flight')
assert.equal(switchStability.during.endWidth, switchStability.before.endWidth, 'the trailing cluster keeps its width while the read is in flight')
assert.equal(switchStability.during.propsDisabled, false, 'the properties entry does not dim for the loading frame')
assert.equal(switchStability.after.height, switchStability.before.height, 'the bar height is unchanged once the document lands')
assert.deepEqual(switchStability.after.buttons, switchStability.before.buttons, 'the content actions are unchanged once the document lands')
assert.match(switchStability.after.body, /b\.md/, 'the new document replaces the loading placeholder')

// ── Public hints on browser, source, reader, Find and image controls ─────────
async function tip(selector, key, keyboard = false) {
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.activeElement?.blur())
  const button = page.locator(selector)
  const expected = await page.evaluate((k) => window.__t(k), key)
  assert.equal(await button.getAttribute('title'), null, `${key}: no native title competes with the public bubble`)
  assert.equal(await button.evaluate((b) => b.closest('[data-tip]')?.getAttribute('data-tip')), expected, `${key}: the public anchor names the action`)
  if (keyboard) {
    await page.keyboard.press('Tab')
    await button.focus()
  } else await (await button.isDisabled() ? button.locator('..') : button).hover()
  await page.waitForFunction((label) => [...document.querySelectorAll('[role="tooltip"]')].some((b) => b.textContent === label), expected)
  assert.equal(await page.locator('.gp-tip').count(), 0, `${key}: the old bubble is absent`)
}
const barButton = async (key) => `.gp-files__bar button[aria-label=${JSON.stringify(await page.evaluate((k) => window.__t(k), key))}]`
await page.evaluate(() => window.__openFile('a.txt'))
for (const key of ['files.copyContent', 'files.wrap', 'files.fullscreen', 'files.propsTitle']) await tip(await barButton(key), key)
await tip('.gp-files__refresh', 'files.refresh')
await tip(await barButton('files.fullscreen'), 'files.fullscreen', true)
await page.evaluate(() => {
  window.__tipButton = document.querySelector('.gp-files__bar button[aria-label="' + window.__t('files.fullscreen') + '"]')
  ;[...document.querySelectorAll('.gp-files__tree .gp-tree-row')].find((r) => r.textContent.includes('b.md'))?.click()
})
await page.waitForFunction(() => document.querySelector('.gp-files__path')?.textContent.includes('b.md'))
await page.waitForFunction(() => document.querySelector('[role="tooltip"]') === null)
assert.equal(await page.evaluate(() => window.__tipButton === document.querySelector('.gp-files__bar button[aria-label="' + window.__t('files.fullscreen') + '"]') && document.activeElement === window.__tipButton), true, 'file switching withdraws the hint without replacing the focused toolbar button')
await tip(await barButton('files.fullscreen'), 'files.fullscreen')
await page.evaluate(() => document.querySelector('.gp-files__mode-seg [role="tab"]')?.click())
await page.waitForFunction(() => document.querySelector('.gp-files__code') !== null)
await page.waitForFunction(() => document.querySelector('[role="tooltip"]') === null)

await page.evaluate(() => window.__openFile('large.txt'))
const wrapSelector = await barButton('files.wrap')
assert.equal(await page.locator(wrapSelector).isDisabled(), true, 'oversize source retains its unavailable wrap action')
await tip(wrapSelector, 'files.wrapDisabled')

await page.evaluate(() => window.__openFile('a.html'))
// The source/render preference is sticky between files.
await page.evaluate(() => [...document.querySelectorAll('.gp-files__mode-seg [role="tab"]')].find((b) => b.textContent === window.__t('files.render'))?.click())
await tip('.gp-files__scripts', 'files.scriptsOn')
await page.locator('.gp-files__scripts').click()
await tip('.gp-files__scripts', 'files.scriptsOff')

await page.evaluate(() => window.__openFile('a.txt'))
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f')
await page.waitForSelector('.gp-find__input')
const findNext = '.gp-find button[aria-label=' + JSON.stringify(await page.evaluate(() => window.__t('files.findNext'))) + ']'
assert.equal(await page.locator(findNext).isDisabled(), true, 'empty Find keeps match navigation disabled')
await tip(findNext, 'files.findNext')
await page.locator('.gp-find__input').fill('const')
await page.waitForFunction(() => document.querySelector('.gp-find__count')?.textContent === '1/1')
for (const key of ['files.findCase', 'files.findPrev', 'files.findNext', 'files.findClose']) {
  const selector = '.gp-find button[aria-label=' + JSON.stringify(await page.evaluate((k) => window.__t(k), key)) + ']'
  await tip(selector, key, key === 'files.findClose')
}
await page.keyboard.press('Escape')
await page.waitForFunction(() => document.querySelector('.gp-find') === null && document.querySelector('[role="tooltip"]') === null)

await page.evaluate(() => window.__openFile('picture.png'))
await page.waitForSelector('.gp-zoom__bar')
for (const key of ['files.zoomOut', 'files.zoomIn', 'files.zoomFullscreen']) {
  await tip('.gp-zoom__bar button[aria-label=' + JSON.stringify(await page.evaluate((k) => window.__t(k), key)) + ']', key)
}
await tip('.gp-zoom__pct', 'files.zoomActual', true)
await page.locator('.gp-zoom__bar button[aria-label=' + JSON.stringify(await page.evaluate(() => window.__t('files.zoomFullscreen'))) + ']').click()
await page.waitForSelector('.gp-zl-close')
await tip('.gp-zl-close', 'common.close', true)
await page.locator('.gp-zl-close').click()
const closeLabel = await page.evaluate(() => window.__t('common.close'))
await page.waitForFunction((label) => document.querySelector('.gp-zl-backdrop') === null
  && ![...document.querySelectorAll('[role="tooltip"]')].some((node) => node.textContent === label), closeLabel)

await page.evaluate(() => window.__openFile('a.txt'))
await page.locator(await barButton('files.fullscreen')).click()
await page.waitForSelector('.gp-files__fsbar')
await tip('.gp-files__fs-screen', 'files.enterFullscreen')
await tip('.gp-files__fsbar .gp-modal__close', 'common.close', true)
await page.keyboard.press('Escape')
await page.waitForFunction(() => document.querySelector('.gp-files__fsbar') === null)
await tip(await barButton('files.fullscreen'), 'files.fullscreen')
await page.evaluate(() => {
  window.__hiddenTipButton = document.querySelector('.gp-files__bar button[aria-label="' + window.__t('files.fullscreen') + '"]')
  document.querySelector('.gp-tabbar [role="tab"]')?.click()
})
await page.waitForFunction(() => document.querySelector('[role="tooltip"]') === null)
assert.equal(await page.evaluate(() => window.__hiddenTipButton?.isConnected), true, 'a visited hidden Files tab keeps its toolbar DOM')
await page.evaluate(() => [...document.querySelectorAll('.gp-tabbar [role="tab"]')].find((t) => t.textContent.includes('文件'))?.click())
await tip(await barButton('files.fullscreen'), 'files.fullscreen')
assert.equal(await page.evaluate(() => window.__hiddenTipButton === document.querySelector('.gp-files__bar button[aria-label="' + window.__t('files.fullscreen') + '"]')), true, 'returning to Files reuses the anchor and allows a fresh hint')
await page.mouse.move(0, 0)
await page.evaluate(() => {
  const button = document.querySelector('.gp-files__bar button[aria-label="' + window.__t('files.fullscreen') + '"]')
  document.activeElement?.blur()
  button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'touch' }))
  button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
  button.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'touch' }))
  button.focus()
})
await page.waitForFunction(() => document.querySelector('[role="tooltip"]') === null)
await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
assert.equal(await page.locator('[role="tooltip"], .gp-tip').count(), 0, 'touch and its resulting focus never show a toolbar hint')

// ── Tree status-bar alignment ──────────────────────────────────────────────
async function statusGeometry() {
  return page.locator('#files-status-fixture .gp-files__statusbar').evaluate((bar) => {
    const button = bar.querySelector('.gp-files__refresh')
    const path = bar.querySelector('.gp-files__status-body')
    const box = bar.getBoundingClientRect()
    const control = button.getBoundingClientRect()
    return {
      right: control.right, contentRight: box.right - parseFloat(getComputedStyle(bar).paddingRight),
      width: control.width, height: control.height,
      pathWidth: path?.getBoundingClientRect().width ?? null,
      pathElided: path === null ? false : path.scrollWidth > path.clientWidth,
      overflow: bar.scrollWidth > bar.clientWidth + 1,
      slotIsFlexItem: button.parentElement.parentElement === bar,
    }
  })
}
for (const [mode, width, host] of [['wide', 900, 'conversation'], ['compact', 300, 'conversation'], ['stacked', 300, 'sidebar']]) {
  for (const root of [null, '/workspace/' + 'long-directory/'.repeat(20) + 'checkout']) {
    const tag = `${mode}/${root === null ? 'rootless' : 'long-root'}`
    await page.evaluate((options) => window.__mountStatusPanel(options), { sessionId: 'status-' + tag, width, host, root })
    await page.waitForFunction((layout) => document.querySelector('#files-status-fixture .gp-panel')?.getAttribute('data-layout') === layout, mode)
    await page.waitForSelector('#files-status-fixture .gp-files__entry')
    const before = await statusGeometry()
    assert.equal(before.slotIsFlexItem, true, `${tag}: the tooltip anchor is the status bar's flex item`)
    assert.ok(Math.abs(before.right - before.contentRight) <= 1, `${tag}: refresh hugs the content's right edge`)
    assert.equal(before.width, mode === 'compact' ? 30 : 28, `${tag}: refresh retains its layout-specific width`)
    assert.equal(before.height, before.width, `${tag}: refresh retains its square hit target`)
    assert.equal(before.overflow, false, `${tag}: the status bar never overflows sideways`)
    if (root === null) assert.equal(before.pathWidth, null, `${tag}: no synthetic path or menu trigger takes up space`)
    else {
      assert.ok(before.pathWidth > 120, `${tag}: the path keeps the remaining space instead of being squeezed by auto margin`)
      assert.equal(before.pathElided, true, `${tag}: the long root elides rather than displacing refresh`)
    }
    const refresh = '#files-status-fixture .gp-files__refresh'
    await tip(refresh, 'files.refresh')
    assert.deepEqual(await statusGeometry(), before, `${tag}: hovering does not change the status-bar geometry`)
    await page.evaluate(() => {
      window.__statusRefreshButton = document.querySelector('#files-status-fixture .gp-files__refresh')
      window.__statusFixture.holdRead = true
    })
    await page.locator(refresh).click()
    await page.waitForFunction(() => window.__statusFixture.releaseRead !== undefined && window.__statusRefreshButton.disabled)
    assert.equal(await page.locator(refresh).getAttribute('aria-busy'), 'true', `${tag}: a parked refresh exposes its busy state`)
    assert.deepEqual(await statusGeometry(), before, `${tag}: refreshing keeps alignment and dimensions`)
    await page.evaluate(() => { window.__statusFixture.holdRead = false; window.__statusFixture.releaseRead() })
    await page.waitForFunction(() => !window.__statusRefreshButton.disabled)
    assert.equal(await page.evaluate(() => window.__statusRefreshButton === document.querySelector('#files-status-fixture .gp-files__refresh')), true,
      `${tag}: refresh settles without replacing its button`)
    assert.deepEqual(await statusGeometry(), before, `${tag}: the settled refresh preserves the same layout`)
    await page.evaluate(() => window.__unmountStatusPanel())
  }
}
assert.deepEqual(errors, [], 'toolbar and tooltip interactions report no console errors')

await browser.close()
console.log('e2e files-bar-review.mjs: PASS')
