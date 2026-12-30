/** Real DSH release bundles and module loader; isolated services/RPC, not a live profile acceptance test. */
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { verifyPublishedFileTooltips, verifyPublishedTooltips, verifyPublishedTouchTooltips } from './tooltip-scenario.mjs'
import { installPublishedProofObservers, PROOF_POLL_MS } from './tooltip-proof-helper.mjs'
import { verifyTooltipProofSelfTests } from './tooltip-proof-selftest-helper.mjs'
import { pillNoticePriority, survivingRowScroll } from '../e2e/tooltip-interactions-scenario.mjs'
import { verifyPublishedPreviewPressure } from './preview-pressure-scenario.mjs'
import { dshWebLanes } from './dsh-lanes.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const packages = ['dsh-client-ui-react', 'dsh-client-ui-slots', 'dsh-client-ui-dockkit', 'dsh-client-ui-primitives']
const bootstrapId = '@deepseek-ai/dsh-client-modules'
const pluginId = '@xbzbing/dsh-git-panel'
// Narrow subprocess mode belongs only to the causal fault self-tests. The
// default invocation still executes every existing release UI assertion.
const proofOnly = process.argv.includes('--tooltip-proof-only')
const proofFault = process.argv.find((argument) => argument.startsWith('--tooltip-proof-fault='))?.slice('--tooltip-proof-fault='.length)
assert.ok(proofFault === undefined || (proofOnly && ['block-refresh', 'omit-public-gate'].includes(proofFault)), 'unknown tooltip proof fault')
const temporaryPrefix = 'git-panel-dsh-release-ui-'
// Fault-injection probes need one real lane; the normal run covers every pinned lane.
const lanes = proofOnly ? dshWebLanes.slice(0, 1) : dshWebLanes

async function runLane({ name, version }) {
  const target = resolve(ROOT, 'test/compat', `dsh-${name}`)
  const require = createRequire(join(target, 'package.json'))
  console.log(`DSH ${version} release-module compatibility lane`)
  const temporary = realpathSync.native(mkdtempSync(join(tmpdir(), temporaryPrefix)))
  let browser
  try {
    const entries = []
    for (const id of [bootstrapId, ...packages.map((name) => `@deepseek-ai/${name}`), pluginId]) {
      const packageDir = id === pluginId ? ROOT : dirname(require.resolve(`${id}/package.json`))
      const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
      if (id !== pluginId) assert.equal(pkg.version, version)
      const directory = join(temporary, 'plugins', id)
      mkdirSync(directory, { recursive: true })
      cpSync(join(packageDir, 'lib'), directory, { recursive: true })
      if (proofFault === 'omit-public-gate' && id === '@deepseek-ai/dsh-client-ui-primitives') {
        const file = join(directory, 'client.js')
        const original = readFileSync(file, 'utf8')
        const gate = /window\.matchMedia\((["'`])\(any-hover: hover\)\1\)\.matches/g
        const matches = [...original.matchAll(gate)]
        assert.equal(matches.length, 3, 'fault must remove all three published capability gates')
        writeFileSync(file, original.replace(gate, 'true'))
        console.log('PUBLIC_GATE_MUTATION_COUNT=' + matches.length)
      }
      const url = `${pathToFileURL(join(temporary, 'plugins')).href}/??${id}/client.js&rev=fixture`
      // Application-service edges are omitted in this fixture; it does not certify the full profile graph.
      entries.push({ id, url, rev: 'fixture', external: pkg.dsh?.client?.external ?? [], inject: [], immediately: pkg.dsh?.client?.immediately === true })
    }
    await build({
      stdin: { contents: [
        'import * as Cordis from "@deepseek-ai/cordis";',
        'import * as Zod from "zod";',
        'import * as Store from "@deepseek-ai/dsh-client-store";',
        'window.releaseSeed = {Cordis, Zod, Store};',
      ].join('\n'), resolveDir: target },
      bundle: true, platform: 'browser', format: 'iife', target: 'es2022', outfile: join(temporary, 'seed.js'),
    })
    // Reuse only the existing service substitutes, never its module table or primitive components.
    const harness = readFileSync(join(ROOT, 'test/e2e/harness.html'), 'utf8')
    const services = harness.slice(harness.indexOf('  window.createGitPanelSlotsMock'), harness.indexOf('  var LOADED = null;'))
    assert.ok(services.includes('window.__sessionsStub') && !services.includes('var MOD'))
    writeFileSync(join(temporary, 'services.js'), services)
    writeFileSync(join(temporary, 'index.html'), '<!doctype html><meta charset="utf-8"><title>DSH release fixture</title><div id="panel"></div><div id="second"></div><div id="pill" style="position:fixed;bottom:12px;left:12px"></div><div id="dock" style="width:600px"></div>')
    browser = await chromium.launch({ headless: true })
    const errors = []
    const external = []
    // Every regression gets its own release module system and service state.
    // In particular, a Playwright clock must never replace the native proof's
    // timer observer. Keep the exact platform bootstrap shared, not copied.
    async function preparePage() {
      const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } })
      page.setDefaultTimeout(10000)
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) errors.push(message.text()) })
      await page.route(/^https?:/, (route) => { external.push(route.request().url()); return route.abort() })
      await page.goto(pathToFileURL(join(temporary, 'index.html')).href)
      await page.addStyleTag({ content: 'body{margin:0;font:13px system-ui;--dsw-alias-label-primary:#111;--dsw-alias-bg-base:#fff;--dsw-alias-bg-layer-3:#fff;--dsw-alias-bg-module-platform:#eee;--dsw-alias-label-secondary:#666;--dsw-alias-state-business-primary:#4176e6}#panel,#second{display:flex;flex-direction:column;width:1000px;height:620px;--dsh-composer-height:0px}#second{height:280px}' })
      await page.addStyleTag({ content: 'body{--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#fafafa;--dsw-alias-tooltip-bg:#25272c;--dsw-alias-tooltip-label:#fff;--dsw-specific-menu:#fff;--dsw-alias-hovercard-bg:#fff;--dsw-radius-lg:12px;--dsw-radius-sm:6px;--dsw-elevation-panel:0 8px 24px #0002;--dsw-shadow-lv3:0 8px 24px #0002}' })
      await page.addScriptTag({ path: join(temporary, 'seed.js') })
      await page.evaluate(() => {
        window.__ModuleLoader__ = { mode: 'queue', pendingQueue: [], load(entry) { this.pendingQueue.push(entry) } }
      })
      await page.addScriptTag({ path: join(temporary, 'plugins', bootstrapId, 'client.js') })
      await page.evaluate(async ({ entries, bootstrapId, pluginId, version }) => {
        const target = window.__ModuleLoader__
        const index = target.pendingQueue.findIndex((item) => item.id === bootstrapId)
        const [registration] = target.pendingQueue.splice(index, 1)
        const bootstrap = registration.factory(() => { throw new Error('unexpected bootstrap dependency') })
        window.arrivals = []
        const loadBundle = (url) => new Promise((resolve, reject) => {
          window.arrivals.push(url)
          const script = document.createElement('script')
          script.src = url.includes('/??') ? url.replace('/??', '/').replace('&rev=', '?rev=') : url
          script.onload = () => { script.remove(); resolve() }
          script.onerror = () => { script.remove(); reject(new Error('fixture transport failed: ' + url)) }
          document.head.append(script)
        })
        const storeManifest = window.releaseSeed.Store.__$dsh_client_module_manifest
        if (storeManifest?.id !== '@deepseek-ai/dsh-client-store') throw new Error('missing real staticLinked store manifest')
        const staticModules = [...Object.entries({ '@deepseek-ai/cordis': window.releaseSeed.Cordis, zod: window.releaseSeed.Zod }).map(([id, exports]) => ({ id, factory: () => exports })), storeManifest]
        window.modules = bootstrap.createClientModuleSystem(target, { id: bootstrapId, exports: bootstrap }, {
          boot: { rev: 'fixture', release: { version }, entries, batches: entries.map((entry) => ({ phase: 'application', url: entry.url, rev: entry.rev, entries: [entry.id] })) },
          staticModules, loadBundle,
        })
        await Promise.all(entries.filter((entry) => entry.immediately && entry.id !== bootstrapId).map((entry) => window.modules.prefetch(entry.id)))
        await window.modules.import('@deepseek-ai/dsh-client-ui-react/client')
        window.React = await window.modules.import('react')
        window.ReactDOM = await window.modules.import('react-dom/client')
        for (const id of entries.map((entry) => entry.id).filter((id) => id !== pluginId)) await window.modules.import(`${id}/client`)
        window.primitives = await window.modules.import('@deepseek-ai/dsh-client-ui-primitives')
        window.plugin = await window.modules.import(`${pluginId}/client`)
        window.releaseStyles = 0
        for (const record of window.modules.activeRecords()) {
          for (const descriptor of Object.values(record.meta?.().stylesheets ?? {})) {
            const style = document.createElement('style')
            style.textContent = descriptor.text({ asset: (reference) => reference })
            document.head.append(style)
            window.releaseStyles++
          }
        }
      }, { entries, bootstrapId, pluginId, version })
      return page
    }
    const page = await preparePage()
    const cold = await page.evaluate(async ({ pluginId }) => {
      let missing = ''
      try { await window.modules.import('fixture-missing-dependency') } catch (error) { missing = error.message }
      return { version: window.React.version, same: window.plugin === await window.modules.import(pluginId), styles: window.releaseStyles, exports: ['SegmentedTabs', 'MarkdownText', 'Menu', 'useCodeHighlighter', 'StateDot', 'Tooltip', 'HoverCard', 'HoverCardGroup'].filter((key) => key in window.primitives), missing, lazy: window.arrivals.filter((url) => /client\.(editor|mermaid)\.js/.test(url)), owners: [...window.modules.activeRecords()].filter((record) => record.id === 'react' || record.id === 'react-dom/client').map((record) => record.ownerId) }
    }, { pluginId })
    assert.equal(cold.version, '19.3.1')
    assert.equal(cold.same, true, 'root/client names share the actual loader record')
    assert.equal(cold.exports.length, 8)
    assert.ok(cold.styles > 0, 'actual deferred release stylesheet metadata is injected')
    assert.deepEqual(cold.lazy, [], 'plugin cold load does not download editor/mermaid')
    assert.equal(cold.owners.length, 2)
    assert.ok(cold.owners.every((id) => id === '@deepseek-ai/dsh-client-ui-react'))
    assert.match(cold.missing, /not a row in the boot graph/)
    async function mountFixture(page, mode = 'main') {
      await page.addScriptTag({ path: join(temporary, 'services.js') })
      await page.addScriptTag({ path: join(ROOT, 'test/e2e/mock-rpc.mjs') })
      if (mode === 'main') await installPublishedProofObservers(page)
      await page.evaluate(({ pollMs, mode, version }) => {
        window.__DSH_BOOT__ = { rev: 'fixture', release: { version }, entries: [], batches: [] }
        const snap = { root: '/fixture-only', branch: 'main', head: 'abc1234', unborn: false, dirty: true, staged: 0, modified: 1, untracked: 0, ahead: 0, behind: 0, hasUpstream: true, remote: null, changes: [{ path: 'a.txt', status: 'modified', staged: false, isDirectory: false }], stats: { fileCount: 1, staged: 0, modified: 1, untracked: 0, insertions: 1, deletions: 0, lastChangeAt: null, headCommittedAt: null }, truncated: false, refreshIntervalMs: pollMs, showInputPill: true, checkedAt: 1 }
        const mock = window.createGitPanelMock(snap)
        mock.fixture.snapshot.allowFileEdit = true
        window.fixture = mock.fixture
        window.__gpFixture = mock.fixture
        if (mode === 'scroll') {
          const changes = Array.from({ length: 80 }, (_, index) => ({ path: `file${String(index).padStart(3, '0')}.txt`, status: 'modified', staged: false, isDirectory: false }))
          mock.fixture.snapshot = { ...snap, modified: changes.length, changes, stats: { ...snap.stats, fileCount: changes.length, modified: changes.length, insertions: changes.length } }
        }
        if (mode === 'pressure') {
          const commits = Array.from({ length: 24 }, (_, index) => ({ hash: (index + 1).toString(16).padStart(40, '0'), shortHash: (index + 1).toString(16).padStart(7, '0'), subject: `Published pressure row ${index}`, author: 'Tester', dateIso: '2026-01-01T00:00:00.000Z', parents: [], refs: [] }))
          mock.fixture.history = { ok: true, value: { ok: true, value: { kind: 'history', total: commits.length, commits } } }
          window.pressure = { commits, calls: [], pending: new Map(), active: 0, peak: 0, input: [] }
        }
        mock.fixture.repos = [{ path: '', root: snap.root, name: 'fixture-only', kind: 'workspace' }, { path: 'site', root: `${snap.root}/site`, name: 'site', kind: 'nested' }]
        window.longTipRoot = `${snap.root}/${'long-path-segment-'.repeat(30)}/unreachable`
        mock.fixture.repos.push({ path: 'unreachable', root: window.longTipRoot, name: 'unreachable', kind: 'worktree', role: 'linked', disabled: 'uncertified' })
        window.previewShowCalls = []
        window.holdPreviewShow = false
        const markdown = '# Release heading\n\n## Second heading\n\n```typescript\nconst count = 1\n```\n'
        const call = mock.connection.rpc.call
        mock.connection.rpc.call = (channel, endpoint, payload) => {
          if (endpoint === 'dbGitPanel/snapshot' && mode === 'main') window.observeRefreshRequest(payload?.args?.request)
          const query = payload?.args?.request?.query
          if (query?.kind === 'show') {
            window.previewShowCalls.push(query.ref)
            const result = Promise.resolve(call(channel, endpoint, payload)).then((response) => {
              response.value.value.body = mode === 'pressure' ? `Shared published body for ${query.ref}` : `Published tooltip preview\n${'Long readable preview content.\n'.repeat(70)}`
              return response
            })
            if (mode === 'pressure') {
              const pressure = window.pressure
              pressure.calls.push(query.ref)
              pressure.active++
              pressure.peak = Math.max(pressure.peak, pressure.active)
              return new Promise((resolve) => {
                if (pressure.pending.has(query.ref)) throw new Error('duplicate pending published show: ' + query.ref)
                pressure.pending.set(query.ref, () => {
                  pressure.pending.delete(query.ref)
                  pressure.active--
                  return result.then(resolve)
                })
              })
            }
            if (window.holdPreviewShow) {
              window.holdPreviewShow = false
              return new Promise((resolve) => { window.releasePreviewShow = () => result.then(resolve) })
            }
            return result
          }
          if (query?.kind !== 'file-content' || !['README.md', 'a.txt'].includes(query.path)) return call(channel, endpoint, payload)
          const content = query.path === 'README.md' ? markdown : 'line1\nline2\n'
          return Promise.resolve({ ok: true, value: { ok: true, value: { kind: 'file-content', path: query.path, variant: 'text', content, lines: content.split('\n').length - 1, size: content.length, sha256: 'a'.repeat(64), edit: { ok: true, eol: 'lf', bom: false } } } })
        }
        const slots = window.createGitPanelSlotsMock()
        const dictionaries = {}
        const disposers = []
        // The marker's layout preferences ride the settings mirror. Only the
        // main fixture seeds them, so the dock-slot check below can flip the
        // position like the detail-page form does; the other modes keep the
        // no-mirror default (inline).
        const markerSettings = { markerStyle: 'pill', markerPosition: 'inline', markerContent: 'full', placement: 'all' }
        const markerListeners = new Set()
        const markerMirror = {
          getSnapshot: () => ({ status: 'ready', view: { namespaces: [{ ns: 'dbGitPanel', schema: { dict: { markerStyle: {}, markerPosition: {}, markerContent: {}, placement: {} } }, value: markerSettings }] } }),
          subscribe: (listener) => { markerListeners.add(listener); return () => { markerListeners.delete(listener) } },
          ensure: async () => {},
        }
        const markerForms = {
          describe: () => markerMirror,
          get: () => ({
            getSnapshot: () => ({ status: 'ready', value: markerSettings, revision: 0, writable: true }),
            subscribe: () => () => {},
            set: async (field, next) => {
              markerSettings[field] = next
              for (const listener of [...markerListeners]) listener()
              return true
            },
          }),
        }
        window.__markerDisplay = {
          setPosition: (position) => {
            markerSettings.markerPosition = position
            for (const listener of [...markerListeners]) listener()
          },
          settings: markerSettings,
        }
        const ctx = {
          get: (key) => ({ connection: mock.connection, ...(mode === 'main' ? { configForms: markerForms } : {}), ...(mode === 'notice' ? {} : { sessions: window.__sessionsStub, contextMenus: window.__contextMenusStub }) })[key],
          effect: (callback) => { const release = callback(); if (typeof release === 'function') disposers.push(release); return release },
          on: () => () => {}, inject: (deps, callback) => deps.every((key) => ctx.get(key) !== undefined) ? callback(ctx) : () => {}, slots: slots.slots,
          locale: { register: (ns, dict) => { dictionaries[ns] = dict }, bind: (ns) => (key, params) => (dictionaries[ns]?.en?.[key] ?? key).replace(/\{(\w+)\}/g, (match, key) => params?.[key] ?? match) },
        }
        window.plugin.apply(ctx)
        window.roots = (mode === 'main' ? ['panel', 'second'] : mode === 'notice' ? [] : ['panel']).map((id) => window.ReactDOM.createRoot(document.getElementById(id)))
        const component = slots.entries['conversation.view'].component
        window.roots.forEach((root) => root.render(window.React.createElement(component, { sessionId: 'release-fixture', useContextMenu: window.__useContextMenuStub })))
        window.pillRoot = window.ReactDOM.createRoot(document.getElementById('pill'))
        window.pillRoot.render(window.React.createElement(slots.entries['conversation.input.left'].component, { sessionId: 'release-fixture', useContextMenu: window.__useContextMenuStub }))
        if (mode === 'main') {
          window.dockRoot = window.ReactDOM.createRoot(document.getElementById('dock'))
          window.dockRoot.render(window.React.createElement(slots.entries['conversation.input.dock'].component, { sessionId: 'release-fixture', useContextMenu: window.__useContextMenuStub }))
        }
        window.disposeFixture = () => { window.dockRoot?.unmount(); window.pillRoot.unmount(); window.roots.forEach((root) => root.unmount()); disposers.reverse().forEach((dispose) => dispose()) }
      }, { pollMs: mode === 'main' ? PROOF_POLL_MS : 600000, mode, version })
    }
    await mountFixture(page)
    await page.waitForSelector('#panel .gp-tabbar [role="tab"]')
    assert.equal(await page.locator('.gp-panel').count(), 2)
    const tabs = page.locator('#panel .gp-tabbar [role="tab"]')
    assert.ok(await tabs.count() >= 3)
    assert.equal(await tabs.first().evaluate((tab) => getComputedStyle(tab.parentElement).position), 'relative', 'real SegmentedTabs CSS positions the indicator')
    if (!proofOnly) {
    await verifyPublishedTooltips(page)
    await tabs.filter({ hasText: 'Files' }).click()
    await page.locator('#panel .gp-files__entry').filter({ hasText: 'README.md' }).dblclick()
    await page.waitForSelector('#panel h1')
    assert.equal(await page.locator('#panel h1').textContent(), 'Release heading')
    await verifyPublishedFileTooltips(page)
    await page.locator('#panel .gp-files__toc-open').click()
    assert.ok(await page.locator('#panel .gp-files__toc').count() === 1, 'TOC reads real release headings')
    await page.waitForFunction(() => document.querySelector('#panel pre code span[style]') !== null)
    await tabs.filter({ hasText: 'Overview' }).click()
    assert.equal(await tabs.filter({ hasText: 'Overview' }).getAttribute('aria-selected'), 'true')
    await tabs.filter({ hasText: 'Changes' }).click()
    await page.locator('#panel .gp-commit-split__caret').click()
    await page.waitForSelector('[role="menu"]')
    assert.ok(await page.getByRole('menuitem').count() >= 2, 'real release Menu renders plugin choices')
    await page.getByRole('menuitem').filter({ hasText: 'Commit and push' }).click()
    assert.equal(await page.locator('#panel .gp-commit-split__main').textContent(), 'Commit and Push')
    await page.locator('#panel .gp-changes .gp-file-row').filter({ hasText: 'a.txt' }).click()
    await page.locator('#panel .gp-diff-no--pick[data-side="R"][data-line="2"]').click()
    await page.locator('#panel .gp-review__input').fill('Release quote smoke')
    await page.locator('#panel .gp-review__actions .gp-btn--primary').click()
    const quote = await page.evaluate(() => window.__quotes[0])
    assert.match(quote, /^## User Comment 1\nRepository: \/fixture-only\nFile: a.txt\n/)
    assert.match(quote, /Comment:\nRelease quote smoke$/)
    await tabs.filter({ hasText: 'Overview' }).click()
    const repoHead = page.locator('#panel .gp-repolist__head').filter({ visible: true })
    if (await repoHead.getAttribute('aria-expanded') !== 'true') await repoHead.click()
    await page.locator('#panel .gp-commit-row').first().hover()
    await page.waitForSelector('[data-gp-tip-kind="detail"]')
    const beforeUncachedSwitch = await page.evaluate(() => window.previewShowCalls.length)
    await page.evaluate(() => { window.fixture.holdSnapshot = true })
    // Keep the pointer on the open preview while selecting an uncached checkout:
    // pointer leave must not hide a missing owner-level switching gate.
    await page.locator('#panel .gp-repolist__item').filter({ hasText: 'site', visible: true }).evaluate((button) => button.click())
    await page.waitForSelector('#panel .gp-body[inert]')
    await page.waitForFunction(() => document.querySelector('[data-gp-tip-kind="detail"]') === null)
    assert.equal(await page.evaluate(() => window.previewShowCalls.length), beforeUncachedSwitch, 'uncached repository switch never sends the old row hash through the new remote')
    assert.equal(await page.locator('#panel .gp-body').getAttribute('aria-busy'), 'true')
    assert.equal(await page.locator('#panel .gp-body').evaluate((body) => { const button = body.querySelector('button'); button?.focus(); return button !== null && body.inert && document.activeElement !== button }), true, 'React 19 inert prevents body keyboard focus while switching')
    await page.evaluate(() => { window.fixture.holdSnapshot = false; window.fixture.snapshot = { ...window.fixture.snapshot, root: '/fixture-only/site' }; window.fixture.releaseSnapshot() })
    await page.waitForFunction(() => !document.querySelector('#panel .gp-body')?.inert)
    await tabs.filter({ hasText: 'Files' }).click()
    await page.locator('#panel .gp-files__entry').filter({ hasText: 'a.txt' }).dblclick()
    await page.locator('#panel .gp-files__edit').click()
    await page.waitForSelector('#panel .cm-editor')
    assert.ok(await page.evaluate(() => window.arrivals.some((url) => url.includes('client.editor.js'))), 'editor uses actual loader lazy transport')
    await page.locator('#panel .gp-files__edit-cancel').click()
    await page.locator('#panel .gp-files__entry').filter({ hasText: 'diagram.md' }).click()
    await page.waitForSelector('#panel .gp-mermaid svg')
    assert.ok(await page.evaluate(() => window.arrivals.some((url) => url.includes('client.mermaid.js'))), 'Mermaid uses the real package-local chunk, not a stub')
    assert.deepEqual(errors, [], 'browser console and page errors')
    assert.deepEqual(external, [], 'no external network requests')
    if (process.env.DSH_RELEASE_UI_SCREENSHOT) await page.screenshot({ path: resolve(process.env.DSH_RELEASE_UI_SCREENSHOT), fullPage: true })
    }
    // The above-composer marker lives in the platform's conversation.input.dock
    // slot: moving the preference there mounts the single grey-strip marker, and
    // moving it back restores the toolbar pill without a duplicate.
    await page.evaluate(() => window.__markerDisplay.setPosition('above'))
    await page.waitForFunction(() => document.querySelector('#dock .gp-marker') !== null)
    const dockOut = await page.evaluate(() => {
      const marker = document.querySelector('#dock .gp-marker')
      return {
        markers: document.querySelectorAll('.gp-marker').length,
        pills: document.querySelectorAll('#pill .gp-pill').length,
        tag: marker?.tagName ?? null,
        aria: marker?.getAttribute('aria-label') ?? null,
        isPillClass: marker?.classList.contains('gp-pill') ?? false,
        innerWidth: Math.round(document.querySelector('#dock .gp-marker-line__inner')?.getBoundingClientRect().width ?? 0),
      }
    })
    assert.deepEqual({
      markers: dockOut.markers, pills: dockOut.pills, tag: dockOut.tag,
      isPillClass: dockOut.isPillClass, innerWidth: dockOut.innerWidth,
    }, {
      markers: 1, pills: 0, tag: 'BUTTON', isPillClass: false, innerWidth: 568,
    }, 'published dock slot renders the single grey-strip marker when position is above')
    assert.match(dockOut.aria ?? '', /^(site|fixture-only) \(main\)$/, 'the above marker keeps the full accessible name')
    await page.evaluate(() => window.__markerDisplay.setPosition('inline'))
    await page.waitForFunction(() => document.querySelector('#pill .gp-pill') !== null)
    await page.waitForFunction(() => document.querySelector('#dock .gp-marker') === null)
    assert.equal(await page.evaluate(() => document.querySelectorAll('#dock .gp-marker').length), 0, 'switching back to inline removes the dock marker')
    if (proofFault === 'block-refresh') await page.evaluate(() => {
      document.addEventListener('click', (event) => {
        if (event.target instanceof Element && event.target.closest('#panel .gp-changes__refresh')) event.stopImmediatePropagation()
      }, true)
    })
    await verifyPublishedTouchTooltips(page)
    if (!proofOnly) {
      const scrollPage = await preparePage()
      try {
        await scrollPage.addStyleTag({ content: '#panel{height:764px}body{--dsh-composer-height:0px}' })
        // A wider list column keeps the drag a pure horizontal reflow: the row
        // heights and the list box stay put, so only the width reset can explain
        // the withdrawn bubble.
        await scrollPage.evaluate(() => localStorage.setItem('gp.changes.left', '550'))
        await mountFixture(scrollPage, 'scroll')
        await scrollPage.locator('#panel .gp-tabbar [role="tab"]').filter({ hasText: 'Changes' }).click()
        await scrollPage.locator('.gp-file-row', { hasText: 'file005.txt' }).waitFor()
        await scrollPage.waitForFunction(() => window.fixture.queries.includes('stash-list'))
        await scrollPage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        assert.equal(await scrollPage.locator('.gp-panel').count(), 1, 'published scroll uses one 80-file panel')
        await survivingRowScroll(scrollPage, { stageTip: 'Stage this file so the next commit includes its changes', dragColumn: true })
        console.log('Published surviving-row keyboard scroll 0->1/64 and width-only divider drag: same button/focus, old bubble withdrawn, no writes PASS')
      } finally {
        try { await scrollPage.evaluate(async () => { window.disposeFixture?.(); await window.modules?.dispose() }) } finally { await scrollPage.close() }
      }
      const noticePage = await preparePage()
      try {
        await mountFixture(noticePage, 'notice')
        assert.equal(await noticePage.locator('.gp-panel').count(), 0, 'published failure notice has no successful panel navigation target')
        await pillNoticePriority(noticePage, '#pill button.gp-pill', { failureLabel: 'The Git panel is available after the first message' })
        console.log('Published GitPill failure priority: max 1 surface, expiry/outside/hidden, same button PASS')
      } finally {
        try { await noticePage.evaluate(async () => { window.disposeFixture?.(); await window.modules?.dispose() }) } finally { await noticePage.close() }
      }
      const pressurePage = await preparePage()
      try {
        await mountFixture(pressurePage, 'pressure')
        await pressurePage.locator('#panel .gp-tabbar [role="tab"]').filter({ hasText: 'Overview' }).click()
        await verifyPublishedPreviewPressure(pressurePage)
      } finally {
        try { await pressurePage.evaluate(async () => { window.disposeFixture?.(); await window.modules?.dispose(); if (window.pressure) await Promise.all([...window.pressure.pending.values()].map((release) => release())) }) } finally { await pressurePage.close() }
      }
    }
    assert.deepEqual(errors, [], 'native touch remains error/warning-free')
    assert.deepEqual(external, [], 'native touch makes no external network requests')
    await page.evaluate(async () => { window.disposeFixture(); await window.modules.dispose() })
    await page.evaluate(() => window.refreshProof.dispose())
    assert.equal(await page.locator('.gp-panel').count(), 0, 'both roots unmount cleanly')
    assert.deepEqual(errors, [], 'teardown remains error/warning-free')
    console.log(`DSH ${version} ` + (proofOnly ? 'isolated tooltip causal proof PASS' : 'published loader/React 19.3.1/primitives/plugin cold-load, two mounts, three tooltip classes, tabs, Markdown headings+TOC+highlight, Menu, quote, inert and real lazy editor/Mermaid PASS (fixture services/RPC; no live profile)'))
  } finally {
    try { await browser?.close() } finally {
      assert.ok(dirname(temporary) === realpathSync.native(tmpdir()) && basename(temporary).startsWith(temporaryPrefix))
      rmSync(temporary, { recursive: true, force: true })
    }
  }
}

for (const lane of lanes) await runLane(lane)
if (!proofOnly) await verifyTooltipProofSelfTests(fileURLToPath(import.meta.url))
