/**
 * The input bar's marker appearances (issue #165).
 *
 * `markerStyle` has four values: off, pill, color, plain. Only the two text
 * appearances are new behaviour, and they are what this runner pins:
 *
 * - `color` drops the capsule's border and fill but keeps the repo/branch hues,
 *   the hover chip and the status dot when collapsed;
 * - `plain` drops the hues as well and collapses to its glyph alone;
 * - both stay one `<button>` (click, tooltip and context menu unchanged) and
 *   carry an accessible name, which the dot-only capsule never had;
 * - the leading glyph follows the panel's page: branch on Overview / Changes,
 *   repository on the file browser.
 *
 * `pill` is the default and is covered by the other runners; this one only
 * asserts that it keeps the capsule (no glyph, no text classes) so the default
 * cannot be dragged along by accident.
 *
 * Isolated file:// harness, no dsh server. Requires test/e2e/setup.mjs first.
 */
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const E2E = dirname(fileURLToPath(import.meta.url))
const harness = 'file://' + resolve(E2E, 'harness.html')

// The capsule's border and fill are theme tokens: without them the browser
// drops the declaration and every mode would look borderless, hiding the very
// difference under test. The hues are the ones the assertions compare.
const THEME = `body{margin:0;--dsw-alias-bg-base:#fff;--dsw-alias-bg-layer-1:#fff;
  --dsw-alias-border-l2:#0000001a;--dsw-alias-interactive-bg-hover:#2631480f;
  --dsw-alias-label-primary:#0f1115;--dsw-alias-label-secondary:#61666b;--dsw-alias-label-tertiary:#81858c;
  --dsw-alias-state-business-primary:#4176e6;--dsw-alias-state-success-primary:#22c55e;
  --dsw-alias-state-warn-primary:#f59e0b;background:#fff;color:var(--dsw-alias-label-primary)}`

const BASE = {
  root: 'fixture-repo', branch: 'main', head: 'de54fc0', unborn: false, dirty: false,
  staged: 0, modified: 0, untracked: 0, ahead: 0, behind: 0, hasUpstream: true,
  remote: { name: 'origin', url: 'git@github.com:owner/repo.git', webUrl: 'https://github.com/owner/repo', host: 'github.com', hostKind: 'github' },
  lastCommit: null, changes: [],
  stats: { fileCount: 0, staged: 0, modified: 0, untracked: 0, insertions: 0, deletions: 0, lastChangeAt: null, headCommittedAt: null },
  truncated: false, refreshIntervalMs: 0, defaultDiffView: 'unified', checkedAt: Date.now(),
}

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  const errors = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message))
  await page.goto(harness)
  await page.addStyleTag({ content: THEME })
  await page.addScriptTag({ path: resolve(E2E, 'client.js') })

  const out = await page.evaluate(async (base) => {
    const result = {}
    const entry = window.__getLoaded()
    const ReactDOM = window.ReactDOM
    const registered = {}
    const mkCtx = (conn) => {
      // The sidebar's page type registers only when the host exposes its tab
      // registry; the body seat is what mounts a Panel with a visibility prop.
      const sidebarTabs = { register: () => () => {} }
      const ctx = {
        get: (k) => (k === 'connection' ? conn : k === 'sidebarRightTabs' ? sidebarTabs : undefined),
        effect: (cb) => { try { cb() } catch { /* ignore */ } },
        on: () => () => {},
        inject: (_d, cb) => cb(ctx),
        slots: { inject: (n, p) => p(), register: (reg, component) => { registered[reg.name] = { reg, component }; return () => {} } },
        locale: { register: () => () => {}, bind: () => (k) => k },
      }
      return ctx
    }
    const settle = async (ms = 250) => { await new Promise((r) => setTimeout(r, ms)) }

    // One page per appearance: the plugin is re-applied with a connection whose
    // snapshot carries that style, so each marker is a real mount.
    const mount = async (style, sessionId) => {
      const snap = { ...base, markerStyle: style }
      const conn = { rpc: { call: async (_c, ep) => ep === 'dbGitPanel/snapshot'
        ? { ok: true, value: { ok: true, value: snap } }
        : { ok: true, value: { ok: true, value: { kind: 'branches', current: 'main', defaultBranch: null, local: [], remote: [] } } } } }
      entry.apply(mkCtx(conn))
      const region = document.createElement('div')
      region.setAttribute('data-conversation-region', '')
      region.style.width = '1000px'
      document.body.appendChild(region)
      const host = document.createElement('div')
      region.appendChild(host)
      ReactDOM.createRoot(host).render(registered['conversation.input.left'].component({ sessionId }))
      await settle()
      return { region, host }
    }

    // ── pill: the default stays the capsule, with no glyph ──────────────────
    const pill = await mount('pill', 's-pill')
    const pillEl = pill.host.querySelector('.gp-pill')
    result.pillKeepsCapsule = pillEl.classList.contains('gp-pill--text') === false
      && pillEl.querySelector('.gp-pill__ic') === null
      && getComputedStyle(pillEl).borderTopWidth === '1px'

    // ── color: chrome gone, hues kept, one button, glyph present ────────────
    const color = await mount('color', 's-color')
    const colorPill = color.host.querySelector('.gp-pill')
    const colorCss = getComputedStyle(colorPill)
    result.colorChrome = colorPill.classList.contains('gp-pill--text') && colorPill.classList.contains('gp-pill--color')
    result.colorBorder = colorCss.borderTopWidth
    result.colorBackground = colorCss.backgroundColor
    result.colorRadius = colorCss.borderTopLeftRadius
    result.colorHeight = Math.round(Number.parseFloat(colorCss.height))
    result.colorIsButton = colorPill.tagName === 'BUTTON' && colorPill.type === 'button'
    result.colorAria = colorPill.getAttribute('aria-label')
    result.colorGlyph = colorPill.querySelector('.gp-pill__ic')?.getAttribute('data-glyph')
    const colorRepo = getComputedStyle(colorPill.querySelector('.gp-pill__repo')).color
    // Exact hues, not merely "different": dropping the synced rule would still
    // leave the two spans unequal (repo business vs. inherited text colour).
    result.colorRepoColor = colorRepo
    result.colorGitColor = getComputedStyle(colorPill.querySelector('.gp-pill__git')).color

    // The panel publishes the page it shows; the glyph follows it. A clean
    // snapshot opens Overview, so the branch glyph must already be right.
    const panelHost = document.createElement('div')
    document.body.appendChild(panelHost)
    ReactDOM.createRoot(panelHost).render(registered['conversation.view'].component({ sessionId: 's-color' }))
    await settle()
    result.colorGlyphOnOverview = colorPill.querySelector('.gp-pill__ic')?.getAttribute('data-glyph')
    const filesTab = [...panelHost.querySelectorAll('[role="tab"]')]
      .find((b) => (b.textContent ?? '').includes('tab.files'))
    result.panelHasFilesTab = filesTab !== undefined
    filesTab?.click()
    await settle(200)
    result.colorGlyphOnFiles = colorPill.querySelector('.gp-pill__ic')?.getAttribute('data-glyph')

    // A hidden page must not decide the glyph: the sidebar keeps its pages
    // mounted while collapsed, and such a page can switch on its own. Mount one
    // with visible:false, drive it to Changes, and the marker must stay on the
    // visible panel's Files page; making it visible hands the marker over.
    const SidebarBody = registered['sidebar.right.pane.tab'].component
    const hiddenHost = document.createElement('div')
    document.body.appendChild(hiddenHost)
    const hiddenRoot = ReactDOM.createRoot(hiddenHost)
    const renderHidden = (visible) => hiddenRoot.render(SidebarBody({
      sessionId: 's-color',
      useTabInfo: () => ({ tab: { visible } }),
    }))
    renderHidden(false)
    await settle()
    const hiddenTabs = [...hiddenHost.querySelectorAll('[role="tab"]')]
    result.hiddenPanelHasTabs = hiddenTabs.length > 0
    const hiddenChanges = hiddenTabs.find((b) => (b.textContent ?? '').includes('tab.changes'))
    hiddenChanges?.click()
    await settle(200)
    result.glyphWhileHidden = colorPill.querySelector('.gp-pill__ic')?.getAttribute('data-glyph')
    renderHidden(true)
    await settle(250)
    result.glyphAfterShown = colorPill.querySelector('.gp-pill__ic')?.getAttribute('data-glyph')

    // ── plain: neutral hues, glyph alone when narrow ───────────────────────
    const plain = await mount('plain', 's-plain')
    const plainPill = plain.host.querySelector('.gp-pill')
    result.plainChrome = plainPill.classList.contains('gp-pill--text') && plainPill.classList.contains('gp-pill--plain')
    result.plainGlyph = plainPill.querySelector('.gp-pill__ic')?.getAttribute('data-glyph')
    const plainRepo = getComputedStyle(plainPill.querySelector('.gp-pill__repo')).color
    result.plainRepoColor = plainRepo
    result.plainGitColor = getComputedStyle(plainPill.querySelector('.gp-pill__git')).color

    // Narrow workspace: the capsule collapses to a dot; the text appearances
    // keep their glyph, and only color adds the status dot.
    color.region.style.width = '400px'
    plain.region.style.width = '400px'
    await settle(350)
    const colorCompact = color.host.querySelector('.gp-pill')
    result.colorCompact = colorCompact.classList.contains('gp-pill--compact')
      && colorCompact.querySelector('.gp-pill__ic') !== null
      && getComputedStyle(colorCompact.querySelector('.gp-pill__dot')).display !== 'none'
      && getComputedStyle(colorCompact.querySelector('.gp-pill__repo')).display === 'none'
    const plainCompact = plain.host.querySelector('.gp-pill')
    result.plainCompact = plainCompact.classList.contains('gp-pill--compact')
      && plainCompact.querySelector('.gp-pill__ic') !== null
      && getComputedStyle(plainCompact.querySelector('.gp-pill__dot')).display === 'none'
      && getComputedStyle(plainCompact.querySelector('.gp-pill__repo')).display === 'none'
    // The collapsed marker must stay a usable pointer target and keep the
    // hover chip's rounding instead of inheriting the capsule's 999px.
    const colorBox = colorCompact.getBoundingClientRect()
    const plainBox = plainCompact.getBoundingClientRect()
    result.colorCompactBox = [Math.round(colorBox.width), Math.round(colorBox.height)]
    result.plainCompactBox = [Math.round(plainBox.width), Math.round(plainBox.height)]
    result.colorCompactRadius = getComputedStyle(colorCompact).borderTopLeftRadius
    result.plainCompactRadius = getComputedStyle(plainCompact).borderTopLeftRadius
    result.colorCompactCss = {
      minHeight: getComputedStyle(colorCompact).minHeight,
      padding: getComputedStyle(colorCompact).padding,
      boxSizing: getComputedStyle(colorCompact).boxSizing,
      height: getComputedStyle(colorCompact).height,
    }

    // ── off: nothing renders (the tab dot case is in run.mjs)
    const off = await mount('off', 's-off')
    result.offHidden = off.host.querySelector('.gp-pill') === null

    return result
  }, BASE)

  assert.deepEqual(errors, [], 'the page stays error-free')
  assert.equal(out.pillKeepsCapsule, true, 'the default pill keeps the capsule and renders no glyph')
  assert.equal(out.colorChrome, true, 'color mode is a text appearance')
  assert.equal(out.colorBorder, '0px', 'color mode drops the capsule border')
  assert.equal(out.colorBackground, 'rgba(0, 0, 0, 0)', 'color mode drops the capsule fill')
  assert.equal(out.colorRadius, '8px', 'color mode uses the hover-chip rounding')
  assert.equal(out.colorHeight, 28, 'the text chip keeps the composer chips\' 28px height, so its hover box matches them')
  assert.equal(out.colorIsButton, true, 'the text marker stays one button')
  assert.equal(out.colorAria, 'fixture-repo (main)', 'the marker carries an accessible name')
  assert.equal(out.colorGlyph, 'branch', 'the marker opens on the branch glyph')
  // Exact hues: the theme's business cyan and synced green.
  assert.equal(out.colorRepoColor, 'rgb(65, 118, 230)', 'color mode keeps the repo in the business hue')
  assert.equal(out.colorGitColor, 'rgb(34, 197, 94)', 'color mode keeps the synced branch green')
  assert.equal(out.panelHasFilesTab, true, 'the panel renders a Files tab to switch to')
  assert.equal(out.colorGlyphOnOverview, 'branch', 'the overview page keeps the branch glyph')
  assert.equal(out.colorGlyphOnFiles, 'repo', 'the file browser switches the glyph to the repository')
  assert.equal(out.hiddenPanelHasTabs, true, 'the hidden sidebar panel still renders its tabs')
  assert.equal(out.glyphWhileHidden, 'repo', 'a hidden page does not publish its tab')
  assert.equal(out.glyphAfterShown, 'branch', 'becoming visible hands the marker to the page it shows')
  assert.equal(out.plainChrome, true, 'plain mode is a text appearance')
  assert.equal(out.plainGlyph, 'branch', 'plain mode keeps the leading glyph')
  assert.equal(out.plainRepoColor, 'rgb(97, 102, 107)', 'plain mode paints the repo neutral')
  assert.equal(out.plainGitColor, 'rgb(97, 102, 107)', 'plain mode paints the branch neutral too')
  assert.equal(out.colorCompact, true, 'narrow color mode keeps the glyph beside the status dot')
  assert.equal(out.plainCompact, true, 'narrow plain mode keeps the glyph alone')
  assert.equal(out.colorCompactBox[1], 28, `the collapsed color marker keeps the composer chips' height (got ${out.colorCompactBox[1]}px ${JSON.stringify(out.colorCompactCss)})`)
  assert.equal(out.plainCompactBox[1], 28, `the collapsed plain marker keeps the composer chips' height (got ${out.plainCompactBox[1]}px)`)
  assert.equal(out.colorCompactRadius, '8px', 'the collapsed color marker keeps the chip rounding')
  assert.equal(out.plainCompactRadius, '8px', 'the collapsed plain marker keeps the chip rounding')
  assert.equal(out.offHidden, true, 'off renders no marker')

  // The hover chip belongs to the interactive button only: the degraded failure
  // label borrows the text appearance but is a span, so it must not paint it.
  await page.hover('.gp-pill--color')
  const hoverState = await page.evaluate(() => {
    const el = document.querySelector('.gp-pill--color')
    return { hovered: el.matches(':hover'), background: getComputedStyle(el).backgroundColor }
  })
  assert.equal(hoverState.hovered, true, 'the text marker receives hover')
  assert.notEqual(hoverState.background, 'rgba(0, 0, 0, 0)', 'the text marker still paints its hover chip')

  console.log('marker-style: all assertions passed')
} finally {
  await browser.close()
}
