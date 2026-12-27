/**
 * Pin the conversation layout contract against each host's real CSS.
 *
 * The old hosts let a view opt into `data-conversation-composer-overlay` and
 * constrained its box from the host side. 0.4.0-alpha.2 removed that marker;
 * the view must instead own its full-bleed box under the sticky composer.
 * A fake shell cannot catch the host-side removal, so this gate compiles the
 * pinned `ConversationRoot.module.css` and renders that contract around the
 * real plugin bundle.
 */
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { dshWebLanes } from './dsh-lanes.mjs'
import { setup as setupE2e } from '../e2e/setup.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const temporary = mkdtempSync(join(tmpdir(), 'git-panel-conversation-layout-'))
let temporaryRemoved = false
const removeTemporary = () => {
  if (temporaryRemoved) return
  temporaryRemoved = true
  assert.ok(basename(temporary).startsWith('git-panel-conversation-layout-'))
  rmSync(temporary, { recursive: true, force: true })
}
// setupE2e and browser launch run before the main try/finally; remove the
// fixture directory even when either of them fails.
process.once('exit', removeTemporary)
const e2eFixture = join(temporary, 'e2e')
mkdirSync(e2eFixture)
await setupE2e({ dir: e2eFixture, minimal: true })
for (const file of ['harness.html', 'mock-rpc.mjs']) {
  copyFileSync(resolve(ROOT, 'test/e2e', file), join(e2eFixture, file))
}

async function compileHostStyles(lane) {
  const require = createRequire(resolve(ROOT, 'test/compat', `dsh-${lane.name}`, 'package.json'))
  const packageDir = dirname(require.resolve('@deepseek-ai/dsh-client-ui-conversation/package.json'))
  const packageJson = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
  assert.equal(packageJson.version, lane.version, 'the style package must belong to the pinned lane')
  const stylesheet = join(packageDir, 'src/client/skeleton/ConversationRoot.module.css')
  const entry = join(temporary, `host-${lane.name}.mjs`)
  const outdir = join(temporary, `host-${lane.name}`)
  writeFileSync(entry, `import css from ${JSON.stringify(stylesheet)}; export default css\n`)
  await build({
    entryPoints: [entry],
    outdir,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    logLevel: 'silent',
    loader: { '.css': 'local-css' },
  })
  writeFileSync(join(outdir, 'package.json'), '{"type":"module"}')
  const map = (await import(pathToFileURL(join(outdir, `host-${lane.name}.js`)).href)).default
  const css = readFileSync(join(outdir, `host-${lane.name}.css`), 'utf8')
  return { css, map }
}

const browser = await chromium.launch({ headless: true })
try {
  for (const lane of dshWebLanes) {
    const { css: hostCss, map } = await compileHostStyles(lane)
    const page = await browser.newPage({ viewport: { width: 1800, height: 820 } })
    const errors = []
    const external = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
    await page.route(/^https?:/, (route) => { external.push(route.request().url()); return route.abort() })
    try {
      await page.goto(pathToFileURL(join(e2eFixture, 'harness.html')).href)
      await page.addStyleTag({ content: hostCss })
      await page.addStyleTag({ content: 'body{margin:0;font:13px system-ui;--dsh-scrollbar-width:5px;--dsw-alias-label-primary:#111;--dsw-alias-bg-base:#fff;--dsw-alias-bg-layer-3:#fff;--dsw-alias-state-business-primary:#4176e6}' })
      await page.addScriptTag({ path: join(e2eFixture, 'mock-rpc.mjs') })
      await page.addScriptTag({ path: join(e2eFixture, 'client.js') })
      const result = await page.evaluate(async ({ map, version }) => {
        const hash = (n) => n.toString(16).padStart(8, '0').repeat(5)
        const commits = Array.from({ length: 100 }, (_, index) => ({
          hash: hash(index + 1),
          shortHash: hash(index + 1).slice(0, 7),
          subject: `Layout commit ${index + 1}`,
          parents: [],
          author: 'Tester',
          dateIso: '2026-01-01T00:00:00.000Z',
          refs: index === 0 ? [{ kind: 'branch', name: 'main', head: true }] : [],
        }))
        window.__DSH_BOOT__ = { rev: 'fixture', release: { version }, entries: [], batches: [] }
        const host = document.getElementById('panel')
        host.style.cssText = 'width:1200px;height:700px'
        document.body.replaceChildren(host)

        const root = document.createElement('div')
        root.className = map.root
        root.dataset.phase = 'active'
        root.style.height = '700px'
        const body = document.createElement('div')
        body.className = map.body
        body.setAttribute('data-conversation-content', '')
        const scroll = document.createElement('div')
        scroll.className = map.scrollBody
        scroll.setAttribute('data-conversation-scroll', '')
        const area = document.createElement('div')
        area.className = map.viewArea
        const sessionLayer = document.createElement('div')
        sessionLayer.setAttribute('data-slot', 'conversation.session')
        sessionLayer.style.display = 'contents'
        const mount = document.createElement('div')
        mount.id = 'gp-mount'
        mount.style.display = 'contents'
        area.append(mount)
        sessionLayer.append(area)
        const viewsLayer = document.createElement('div')
        viewsLayer.setAttribute('data-slot-factory-children', 'conversation.content:views')
        viewsLayer.style.display = 'contents'
        viewsLayer.append(sessionLayer)
        const seat = document.createElement('div')
        seat.className = map.composerSeat
        seat.setAttribute('data-composer-seat', '')
        seat.setAttribute('data-conversation-region', 'composer')
        seat.innerHTML = '<div style="height:140px">Composer</div>'
        const handle = document.createElement('div')
        handle.className = map.widthHandle
        handle.setAttribute('data-side', 'left')
        handle.setAttribute('data-width-handle', 'left')
        handle.style.cssText = 'left:20px;width:10px'
        const heroFrame = document.createElement('div')
        heroFrame.setAttribute('data-slot', 'conversation.hero.frame')
        heroFrame.style.display = 'contents'
        heroFrame.append(scroll)
        scroll.append(viewsLayer, seat)
        body.append(heroFrame, handle)
        root.append(body)
        host.append(root)

        const observer = new ResizeObserver(() => {
          scroll.style.setProperty('--dsh-composer-height', `${seat.offsetHeight}px`)
          scroll.style.setProperty('--dsh-conversation-viewport-height', `${scroll.clientHeight}px`)
        })
        observer.observe(seat)
        observer.observe(scroll)

        const { connection, fixture } = window.createGitPanelMock({
          root: '/mock/layout', branch: 'main', head: commits[0].shortHash, remote: null,
          dirty: false, unborn: false, changes: [], ahead: 0, behind: 0, hasUpstream: false,
          refreshIntervalMs: 60000, checkedAt: Date.now(),
          stats: { fileCount: 0, staged: 0, modified: 0, untracked: 0, insertions: 0, deletions: 0, lastChangeAt: null, headCommittedAt: null },
        })
        fixture.history = { ok: true, value: { ok: true, value: { kind: 'history', total: commits.length, commits } } }
        const slots = window.createGitPanelSlotsMock()
        const cleanups = []
        const services = {
          connection,
          sidebarRightTabs: { register: () => () => {} },
        }
        const ctx = {
          get: (key) => services[key],
          effect: (callback) => {
            const off = callback()
            if (typeof off === 'function') cleanups.push(off)
            return off
          },
          on: () => () => {},
          inject: (deps, callback) => deps.every((key) => services[key] !== undefined) ? callback(ctx) : () => {},
          slots: slots.slots,
          locale: { register: () => () => {}, bind: () => (key) => key },
        }
        window.__getLoaded().apply(ctx)
        const conversation = window.ReactDOM.createRoot(mount)
        conversation.render(slots.entries['conversation.view'].component({ sessionId: 'layout' }))

        const sideHost = document.createElement('div')
        sideHost.id = 'side-host'
        sideHost.style.cssText = 'position:absolute;left:1220px;top:0;width:520px;height:600px'
        document.body.append(sideHost)
        const side = window.ReactDOM.createRoot(sideHost)
        side.render(slots.entries['sidebar.right.pane.tab'].component({
          sessionId: 'layout-sidebar',
          useTabInfo: () => ({ tab: { visible: true } }),
        }))
        await new Promise((resolve) => setTimeout(resolve, 0))
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        window.__layoutFixture = { mount, sideHost, scroll, seat, handle, cleanups, conversation, side, observer, area, sessionLayer }
        return { applied: true }
      }, { map, version: lane.version })
      assert.equal(result.applied, true)
      await page.waitForSelector('#gp-mount .gp-history__list .gp-commit-row')
      await page.waitForSelector('#side-host .gp-panel[data-gp-host="sidebar"] .gp-history__list .gp-commit-row')

      const measure = () => page.evaluate(() => {
        const { mount, scroll, seat, handle } = window.__layoutFixture
        const panel = mount.querySelector('.gp-panel')
        const list = mount.querySelector('.gp-history__list')
        const sidePanel = document.querySelector('#side-host .gp-panel')
        const sideList = sidePanel.querySelector('.gp-history__list')
        const rect = (el) => {
          const r = el.getBoundingClientRect()
          return { top: r.top, bottom: r.bottom, height: r.height, left: r.left, right: r.right }
        }
        const hit = document.elementFromPoint(25, 250)
        return {
          panel: rect(panel),
          host: rect(mount.closest('[data-conversation-content]').parentElement),
          list: { clientHeight: list.clientHeight, scrollHeight: list.scrollHeight, scrollTop: list.scrollTop },
          scroll: { clientHeight: scroll.clientHeight, scrollHeight: scroll.scrollHeight, scrollTop: scroll.scrollTop },
          seat: { display: getComputedStyle(seat).display, height: seat.offsetHeight, rect: rect(seat) },
          handle: { display: getComputedStyle(handle).display, rect: rect(handle) },
          panelHit: hit !== null && hit.closest('#gp-mount') !== null && hit !== handle,
          panelAttrs: {
            conversationLayout: panel.getAttribute('data-gp-conversation-layout'),
            legacyOverlay: panel.hasAttribute('data-conversation-composer-overlay'),
            host: panel.getAttribute('data-gp-host'),
          },
          side: {
            panel: rect(sidePanel),
            host: rect(document.getElementById('side-host')),
            list: { clientHeight: sideList.clientHeight, scrollHeight: sideList.scrollHeight, scrollTop: sideList.scrollTop },
            attrs: {
              conversationLayout: sidePanel.getAttribute('data-gp-conversation-layout'),
              legacyOverlay: sidePanel.hasAttribute('data-conversation-composer-overlay'),
              host: sidePanel.getAttribute('data-gp-host'),
            },
          },
        }
      })
      const frame = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const waitForComposer = async (height) => {
        await page.waitForFunction((height) => {
          const scroll = window.__layoutFixture.scroll
          return getComputedStyle(scroll).getPropertyValue('--dsh-composer-height').trim() === height
        }, `${height}px`)
        await frame()
      }
      const wheel = async (selector, deltaY) => {
        const box = await page.locator(selector).boundingBox()
        assert.ok(box !== null && box.height > 0, `${selector} has a measurable box`)
        const x = box.x + box.width / 2
        const y = box.y + Math.min(box.height / 2, 70)
        await page.mouse.move(x, y)
        await page.mouse.wheel(0, deltaY)
        await frame()
        return page.evaluate(() => {
          const { mount } = window.__layoutFixture
          const list = mount.querySelector('.gp-history__list')
          const sideList = document.querySelector('#side-host .gp-history__list')
          return { list: list.scrollTop, side: sideList.scrollTop }
        })
      }

      await waitForComposer(140)
      let state = await measure()
      const modern = lane.version !== '0.3.0-rc.1' && lane.version !== '0.4.0-alpha.1'
      if (modern) {
        assert.equal(state.panelAttrs.legacyOverlay, false, 'the new host does not use the removed overlay marker')
        assert.equal(state.panelAttrs.conversationLayout, 'sticky-composer')
      } else {
        assert.equal(state.panelAttrs.legacyOverlay, true, 'the old host keeps its overlay marker')
        assert.equal(state.panelAttrs.conversationLayout, 'legacy-overlay')
      }
      assert.equal(state.panelAttrs.host, 'conversation')
      assert.ok(state.panel.bottom >= state.host.bottom - 2, 'the conversation panel reaches the host footer')
      assert.ok(state.list.clientHeight < state.host.height, 'the commit list is bounded by the panel, not grown to content')
      assert.ok(state.list.scrollHeight > state.list.clientHeight, 'the commit list has internal scroll range')
      assert.equal(state.scroll.scrollTop, 0, 'the outer conversation is not scrolled at rest')
      assert.ok(state.scroll.scrollHeight <= state.scroll.clientHeight + 1, 'the outer conversation has no scroll range')
      assert.equal(state.handle.display, 'none', 'the width handles are hidden while the panel owns the layout')
      assert.equal(state.panelHit, true, 'the full-bleed panel receives hits where the width handle sits')

      const scrolled = await wheel('#gp-mount .gp-history__list', 400)
      assert.ok(scrolled.list > 0, 'wheel scrolls the conversation commit list')
      const afterScroll = await measure()
      assert.equal(afterScroll.scroll.scrollTop, 0, 'the wheel gesture stays inside the panel')
      await page.locator('#gp-mount .gp-history__list').evaluate((el) => { el.scrollTop = el.scrollHeight })
      await frame()
      const bottom = await measure()
      assert.ok(bottom.list.clientHeight < state.host.height, 'scrolling to the end does not grow the list')
      assert.ok(bottom.scroll.scrollHeight <= bottom.scroll.clientHeight + 1, 'scrolling to the end does not grow the outer conversation')

      // Sidebar mount remains outside the conversation contract and keeps its own scrollport.
      assert.equal(state.side.attrs.host, 'sidebar')
      assert.equal(state.side.attrs.legacyOverlay, false)
      assert.equal(state.side.attrs.conversationLayout, null)
      assert.ok(state.side.list.scrollHeight > state.side.list.clientHeight, 'the sidebar commit list is scrollable')
      assert.ok(state.side.panel.bottom <= state.side.host.bottom + 1, 'the sidebar panel stays inside its own surface')
      const sideWheel = await wheel('#side-host .gp-history__list', 400)
      assert.ok(sideWheel.side > 0, 'wheel scrolls the sidebar commit list')

      // The composer-hide marker still collapses the reserve on the new contract.
      await page.evaluate(() => { document.documentElement.setAttribute('data-gp-hide-composer', '') })
      await waitForComposer(0)
      const hidden = await measure()
      assert.equal(hidden.seat.display, 'none', 'hideComposer removes the seat in the real host layout')
      assert.equal(hidden.seat.height, 0)
      assert.equal(hidden.list.clientHeight >= state.list.clientHeight, true)
      assert.ok(hidden.panel.bottom <= hidden.host.bottom + 1, 'the hidden-composer panel still fits the host')
      const hiddenWheel = await wheel('#gp-mount .gp-history__list', 400)
      assert.ok(hiddenWheel.list > 0, 'the commit list still scrolls with the composer hidden')
      for (const key of ['data-approval-key', 'data-plan-review-key', 'data-question-key']) {
        await page.evaluate((key) => {
          window.__layoutFixture.seat.innerHTML = `<div ${key}="blocking" style="height:120px">Blocking</div>`
        }, key)
        await waitForComposer(120)
        const blocked = await measure()
        assert.notEqual(blocked.seat.display, 'none', `${key} keeps the blocking composer visible`)
        assert.ok(blocked.list.clientHeight < blocked.host.height, `${key} keeps the list bounded`)
        assert.ok(blocked.panel.bottom <= blocked.host.bottom + 1, `${key} keeps the panel within the host`)
      }
      await page.evaluate(() => {
        window.__layoutFixture.seat.innerHTML = '<div style="height:140px">Composer</div>'
        document.documentElement.removeAttribute('data-gp-hide-composer')
      })
      await waitForComposer(140)
      const restored = await measure()
      assert.notEqual(restored.seat.display, 'none', 'the composer returns when the preference is cleared')
      assert.ok(restored.seat.height > 0)
      assert.ok(restored.list.scrollHeight > restored.list.clientHeight)
      for (const delta of ['1', '-1']) {
        await page.evaluate((delta) => {
          window.__layoutFixture.mount.querySelector('.gp-panel').setAttribute('data-font-delta', delta)
        }, delta)
        await frame()
        const zoomed = await measure()
        assert.ok(zoomed.list.clientHeight < zoomed.host.height, `font delta ${delta} keeps the list bounded`)
        assert.ok(zoomed.list.scrollHeight > zoomed.list.clientHeight, `font delta ${delta} keeps the list scrollable`)
        assert.ok(zoomed.scroll.scrollHeight <= zoomed.scroll.clientHeight + 1, `font delta ${delta} keeps the outer conversation from scrolling`)
        assert.ok(Math.abs(zoomed.panel.bottom - zoomed.host.bottom) <= 1, `font delta ${delta} keeps the panel within the host`)
      }
      await page.evaluate(() => {
        window.__layoutFixture.mount.querySelector('.gp-panel').removeAttribute('data-font-delta')
      })
      await frame()

      // In-place fixed overlays (fullscreen reader, diff card) must sit above
      // the host composer; a z-index on the panel root would trap them.
      const overlays = await page.evaluate(() => {
        const panel = window.__layoutFixture.mount.querySelector('.gp-panel')
        const seat = window.__layoutFixture.seat
        const results = []
        for (const [kind, className] of [
          ['reader', 'gp-files__preview--full'],
          ['diff', 'gp-diff--card'],
        ]) {
          const wrap = document.createElement('div')
          wrap.className = 'gp-files'
          wrap.style.display = 'contents'
          const overlay = document.createElement('div')
          overlay.className = className
          wrap.append(overlay)
          panel.append(wrap)
          const r = overlay.getBoundingClientRect()
          const s = seat.getBoundingClientRect()
          const left = Math.max(r.left, s.left)
          const right = Math.min(r.right, s.right)
          const top = Math.max(r.top, s.top)
          const bottom = Math.min(r.bottom, s.bottom)
          const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
          results.push({
            kind,
            overlap: right > left && bottom > top,
            hitInsideOverlay: hit !== null && overlay.contains(hit),
          })
          wrap.remove()
        }
        return results
      })
      for (const overlay of overlays) {
        assert.ok(overlay.overlap, `${overlay.kind} overlay overlaps the composer seat`)
        assert.equal(overlay.hitInsideOverlay, true, `${overlay.kind} overlay sits above the composer`)
      }

      // The handle-hiding rule is scoped to the conversation that owns the
      // panel; removing both layout markers restores the host handles.
      await page.evaluate(() => {
        const panel = window.__layoutFixture.mount.querySelector('.gp-panel')
        panel.removeAttribute('data-gp-conversation-layout')
        panel.removeAttribute('data-conversation-composer-overlay')
      })
      await frame()
      const restoredHandle = await page.evaluate(() => getComputedStyle(window.__layoutFixture.handle).display)
      assert.notEqual(restoredHandle, 'none', 'width handles return when the panel no longer owns the layout')

      assert.deepEqual(external, [], `no external requests on ${lane.version}`)
      assert.deepEqual(errors, [], `no browser errors on ${lane.version}`)
      console.log(`DSH ${lane.version} real conversation CSS: bounded commit scroll + wheel + hidden handles + overlay stacking + sidebar + composer hide/blocker PASS`)
    } finally {
      await page.evaluate(() => {
        const f = window.__layoutFixture
        if (!f) return
        f.conversation?.unmount()
        f.side?.unmount()
        f.observer?.disconnect()
        for (const off of f.cleanups ?? []) { try { off() } catch { /* ignore */ } }
      }).catch(() => {})
      await page.close()
    }
  }
} finally {
  try { await browser.close() } finally { removeTemporary() }
}
