/** Interaction-contract fixture checks and real React StrictMode preview lifetime.
 * Published primitive compatibility is covered separately by alpha4-ui.mjs. */
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const DIR = dirname(fileURLToPath(import.meta.url))
// React matrix runners live in snapshots below the checkout, with their own
// lib and React lane. Locate only our public adapters, never installed DSH code.
let sourceRoot = resolve(DIR, '../..')
while (!existsSync(resolve(sourceRoot, 'src/client/platform-tip.tsx'))) {
  const parent = dirname(sourceRoot)
  if (parent === sourceRoot) throw new Error('tooltip adapter fixture needs the source checkout')
  sourceRoot = parent
}
const fixture = mkdtempSync(resolve(tmpdir(), 'gp-tooltip-'))
let browser
try {
  cpSync(resolve(DIR, 'harness.html'), resolve(fixture, 'harness.html'))
  await build({ stdin: { contents: [
    'import * as React from "react";',
    'import * as DOM from "react-dom";',
    'import * as Client from "react-dom/client";',
    'import * as JSX from "react/jsx-runtime";',
    'window.React = React; window.ReactDOMModule = DOM;',
    'window.ReactDOMClient = Client; window.ReactDOM = {...DOM, ...Client}; window.jsxRuntime = JSX;',
  ].join('\n'), resolveDir: DIR }, bundle: true, format: 'iife', platform: 'browser',
  define: { 'process.env.NODE_ENV': '"development"' }, outfile: resolve(fixture, 'react-runtime.js') })
  await build({ stdin: { contents: [
    `import { useCommitDetail } from ${JSON.stringify(resolve(DIR, '../../lib/hookkit.mjs'))};`,
    'window.useCommitDetail = useCommitDetail;',
  ].join('\n'), resolveDir: DIR }, bundle: true, format: 'iife', platform: 'browser',
  external: ['react', 'react-dom'], banner: { js: 'const require = (id) => MOD[id];' },
  outfile: resolve(fixture, 'hook-fixture.js') })
  await build({ stdin: { contents: [
    `import { PlatformTip, ShortTip } from ${JSON.stringify(resolve(sourceRoot, 'src/client/platform-tip.tsx'))};`,
    `import { InfoTip } from ${JSON.stringify(resolve(sourceRoot, 'src/client/info-tip.tsx'))};`,
    `import { CommitPreview, CommitPreviewGroup } from ${JSON.stringify(resolve(sourceRoot, 'src/client/commit-hover-card.tsx'))};`,
    `import { TipSuppressedContext } from ${JSON.stringify(resolve(sourceRoot, 'src/client/tip-context.ts'))};`,
    `import { CSS as infoCSS } from ${JSON.stringify(resolve(sourceRoot, 'src/client/css/info-tip.ts'))};`,
    `import { CSS as fallbackCSS } from ${JSON.stringify(resolve(sourceRoot, 'src/client/css/config.ts'))};`,
    'window.tipAdapters = {PlatformTip, ShortTip, InfoTip, CommitPreview, CommitPreviewGroup, TipSuppressedContext};',
    'window.tipAdapterCSS = infoCSS + fallbackCSS;',
  ].join('\n'), resolveDir: DIR }, bundle: true, format: 'iife', platform: 'browser',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
  banner: { js: '(function(){const require = (id) => MOD[id];' }, footer: { js: '})();' },
  outfile: resolve(fixture, 'adapter-fixture.js') })
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) errors.push(message.text()) })
  await page.goto(pathToFileURL(resolve(fixture, 'harness.html')).href)
  await page.addScriptTag({ path: resolve(fixture, 'hook-fixture.js') })
  await page.evaluate(() => {
    const R = window.React, P = MOD['@deepseek-ai/dsh-client-ui-primitives']
    let setDisabled
    window.fixtureCalls = { clicks: 0, mounts: 0 }
    window.currentLabel = 'resolved label'
    function Content({ name }) {
      R.useEffect(() => { window.fixtureCalls.mounts++; return () => { window.fixtureCalls.mounts-- } }, [])
      return R.createElement('div', { 'data-card-content': name }, name)
    }
    function App() {
      const [disabled, update] = R.useState(false); setDisabled = update
      return R.createElement('div', { style: { display: 'flex', gap: 30, padding: 20 } },
        R.createElement(P.Tooltip, { label: () => window.currentLabel, portal: true, disabled },
          R.createElement('button', { id: 'short', onClick: () => { window.fixtureCalls.clicks++ } }, 'short')),
        R.createElement(P.Tooltip, { label: 'disabled explanation', portal: true },
          R.createElement('span', { id: 'disabled-shell', tabIndex: 0 }, R.createElement('button', { disabled: true }, 'unavailable'))),
        R.createElement(P.HoverCardGroup, null,
          ...['first', 'second'].map((name) => R.createElement(P.HoverCard, { key: name, grouped: true, inline: true, disabled,
            openDelayMs: 25, anchor: R.createElement('button', { id: name }, name), content: R.createElement(Content, { name }) }))))
    }
    window.primitiveRoot = window.ReactDOM.createRoot(document.getElementById('panel'))
    window.primitiveRoot.render(R.createElement(App))
    window.disableFixture = (disabled) => setDisabled(disabled)
  })
  await page.locator('#short').waitFor()
  assert.equal(await page.evaluate(() => window.fixtureCalls.mounts), 0, 'closed cards never mount content')
  await page.locator('#short').hover()
  await page.getByRole('tooltip').waitFor()
  assert.equal(await page.getByRole('tooltip').textContent(), 'resolved label')
  assert.equal(await page.getByRole('tooltip').evaluate((node) => node.parentElement === document.body), true)
  assert.equal(await page.locator('#short').getAttribute('data-tip'), 'resolved label', 'existing label metadata stays readable')
  await page.locator('#short').click()
  await page.getByRole('tooltip').waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => window.fixtureCalls.clicks), 1, 'tip never intercepts click')
  await page.mouse.move(900, 650)
  await page.keyboard.press('Tab')
  await page.locator('#short').focus()
  await page.getByRole('tooltip').waitFor()
  assert.equal(await page.getByRole('tooltip').textContent(), 'resolved label', 'keyboard focus opens the same label')
  await page.locator('#disabled-shell').hover()
  await page.locator('#short').evaluate((node) => node.blur())
  await page.getByRole('tooltip').filter({ hasText: 'disabled explanation' }).waitFor()
  assert.equal(await page.locator('#disabled-shell button').isDisabled(), true, 'explanation does not enable the action')
  await page.locator('#first').hover()
  await page.locator('[data-card-content="first"]').waitFor()
  assert.equal(await page.locator('[data-fixture-tip-surface="info"]').evaluate((node) => node.parentElement === document.body), true)
  assert.equal(await page.evaluate(() => window.fixtureCalls.mounts), 1)
  const rect = await page.locator('[data-fixture-tip-surface="info"]').boundingBox()
  await page.mouse.move(rect.x + 10, rect.y + 10, { steps: 4 })
  assert.equal(await page.locator('[data-card-content="first"]').count(), 1, 'pointer grace allows entry into portalled card')
  await page.locator('#first').evaluate((node) => node.dispatchEvent(new PointerEvent('pointerout', {
    bubbles: true, pointerType: 'mouse', relatedTarget: window,
  })))
  await page.locator('[data-card-content="first"]').waitFor({ state: 'detached' })
  assert.deepEqual(errors, [], 'leaving toward Window is not a Node.contains argument')
  await page.locator('#first').hover()
  await page.locator('[data-card-content="first"]').waitFor()
  await page.locator('#second').hover()
  await page.locator('[data-card-content="second"]').waitFor()
  assert.equal(await page.locator('[data-card-content="first"]').count(), 0, 'group owns at most one mounted content')
  await page.evaluate(() => window.disableFixture(true))
  await page.locator('[data-card-content]').waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => window.fixtureCalls.mounts), 0, 'disabled cards release mounted content')
  await page.locator('#short').hover()
  assert.equal(await page.getByRole('tooltip').count(), 0, 'disabled tooltip is suppressed')
  await page.evaluate(() => window.primitiveRoot.unmount())

  // StrictMode preserves the hook instance but cleans up and replays effects.
  // Both generations read the same hash: the new one must not join the old show.
  await page.evaluate(() => {
    const R = window.React
    window.previewRequests = []; window.previewPublications = []
    const remote = { query: (request) => new Promise((resolve) => window.previewRequests.push({ ...request, resolve })) }
    function App() {
      const detail = window.useCommitDetail(remote, 'strict-session', 'unified')
      const read = detail.readPreview
      window.strictRead = read
      const [body, setBody] = R.useState('pending')
      R.useEffect(() => {
        let current = true
        void read('same').then((value) => { if (current) { setBody(value); window.previewPublications.push(value) } })
        return () => { current = false }
      }, [read])
      return R.createElement('div', { id: 'strict-body' }, body)
    }
    window.strictRoot = window.ReactDOM.createRoot(document.getElementById('panel'))
    window.strictRoot.render(R.createElement(R.StrictMode, null, R.createElement(App)))
    window.replyPreview = (index, body) => {
      const request = window.previewRequests[index]
      request.resolve({ ok: true, value: { kind: 'show', ref: request.query.ref,
        commit: { hash: request.query.ref }, body, stats: [], insertions: 0, deletions: 0 } })
    }
  })
  await page.waitForFunction(() => window.previewRequests.length === 2)
  assert.deepEqual(await page.evaluate(() => window.previewRequests.map((request) => request.query)),
    [{ kind: 'show', ref: 'same' }, { kind: 'show', ref: 'same' }], 'effect replay gets a fresh show generation')
  await page.evaluate(async () => { window.replyPreview(0, 'stale'); await new Promise((resolve) => requestAnimationFrame(resolve)) })
  assert.equal(await page.locator('#strict-body').textContent(), 'pending', 'cleaned-up effect cannot publish its old body')
  assert.deepEqual(await page.evaluate(() => window.previewPublications), [])
  await page.evaluate(() => { window.strictJoined = window.strictRead('same') })
  assert.equal(await page.evaluate(() => window.previewRequests.length), 2, 'late old completion cannot evict the current pending single-flight')
  await page.evaluate(() => window.replyPreview(1, 'fresh'))
  await page.waitForFunction(() => document.querySelector('#strict-body')?.textContent === 'fresh')
  assert.deepEqual(await page.evaluate(() => window.previewPublications), ['fresh'])
  assert.equal(await page.evaluate(() => window.strictJoined), 'fresh', 'old effect body was not inserted into the current cache')
  await page.evaluate(() => window.strictRoot.unmount())

  // A child's passive effect runs after the owner's layout lifetime has been
  // restored, including StrictMode replay. A same-component effect misses this.
  await page.evaluate(() => {
    const R = window.React
    window.childReads = []; window.childBodies = []
    const remote = { query: (request, signal) => new Promise((resolve) => window.childReads.push({ ...request, signal, resolve })) }
    function Child({ read }) {
      const [body, setBody] = R.useState('pending')
      R.useEffect(() => {
        const request = new AbortController()
        let current = true
        void read('child-same', request.signal).then((body) => {
          if (current) { window.childBodies.push(body); setBody(body ?? 'failed') }
        })
        return () => { current = false; request.abort() }
      }, [read])
      return R.createElement('div', { id: 'strict-child-body' }, body)
    }
    function Parent() {
      const detail = window.useCommitDetail(remote, 'strict-child', 'unified')
      window.retainedChildRead = detail.readPreview
      return R.createElement(Child, { read: detail.readPreview })
    }
    window.strictChildRoot = window.ReactDOM.createRoot(document.getElementById('panel'))
    window.strictChildRoot.render(R.createElement(R.StrictMode, null, R.createElement(Parent)))
    window.replyChild = (index, body) => window.childReads[index].resolve({ ok: true, value: {
      kind: 'show', ref: 'child-same', commit: { hash: 'child-same' }, body, stats: [], insertions: 0, deletions: 0,
    } })
  })
  await page.waitForFunction(() => window.childReads.length === 2)
  assert.equal(await page.evaluate(() => window.childReads[0].signal.aborted), true, 'StrictMode disposes the old owner read')
  await page.evaluate(() => window.replyChild(0, 'stale child'))
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)))
  assert.equal(await page.locator('#strict-child-body').textContent(), 'pending')
  assert.deepEqual(await page.evaluate(() => window.childBodies), [])
  await page.evaluate(() => window.replyChild(1, 'fresh child'))
  await page.waitForFunction(() => document.getElementById('strict-child-body')?.textContent === 'fresh child')
  assert.deepEqual(await page.evaluate(() => window.childBodies), ['fresh child'])
  await page.evaluate(() => window.strictChildRoot.unmount())
  assert.equal(await page.evaluate(() => window.retainedChildRead('after-unmount')), null)
  assert.equal(await page.evaluate(() => window.childReads.length), 2, 'retained child callbacks cannot restart an unmounted owner')
  assert.deepEqual(errors, [], 'no real React warnings or browser errors')
  await page.close()

  const touch = await browser.newPage({ hasTouch: true })
  await touch.goto(pathToFileURL(resolve(fixture, 'harness.html')).href)
  await touch.evaluate(() => {
    const R = window.React, P = MOD['@deepseek-ai/dsh-client-ui-primitives']
    window.touchRoot = window.ReactDOM.createRoot(document.getElementById('panel'))
    window.touchRoot.render(R.createElement('div', null,
      R.createElement(P.Tooltip, { label: 'touch tooltip', portal: true }, R.createElement('button', { id: 'touch-short' }, 'short')),
      R.createElement(P.HoverCard, { inline: true, anchor: R.createElement('button', { id: 'touch-card' }, 'card'),
        content: R.createElement('div', { id: 'touch-content' }, 'info') })))
  })
  await touch.locator('#touch-short').tap()
  await touch.locator('#touch-card').tap()
  await touch.evaluate(async () => {
    // Flush both tap-triggered focus and any wrongly scheduled zero-delay mount.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  assert.equal(await touch.locator('[data-fixture-tip-surface], #touch-content').count(), 0, 'touch never raises hover or focus tips')
  // This checks the stand-in's event path only. Real hover capability media
  // queries and published primitives are exercised in alpha4-ui.mjs.
  await touch.locator('#touch-short').hover()
  await touch.getByRole('tooltip').waitFor()
  assert.equal(await touch.getByRole('tooltip').textContent(), 'touch tooltip', 'fixture mouse events remain reachable after touch input')
  await touch.close()
  for (const mode of ['memo', 'no-hover', 'no-group', 'no-tooltip', 'legacy']) {
    const adapterPage = await browser.newPage({ hasTouch: mode === 'legacy', viewport: { width: 900, height: 700 } })
    const adapterErrors = []
    adapterPage.on('pageerror', (error) => adapterErrors.push(error.message))
    adapterPage.on('console', (message) => { if (['error', 'warning'].includes(message.type())) adapterErrors.push(message.text()) })
    await adapterPage.goto(pathToFileURL(resolve(fixture, 'harness.html')).href)
    // Change the public module map before loading the adapters' module graph.
    await adapterPage.evaluate((mode) => {
      const R = window.React, P = MOD['@deepseek-ai/dsh-client-ui-primitives']
      window.adapterMode = mode
      if (mode === 'memo') for (const name of ['Tooltip', 'HoverCard', 'HoverCardGroup']) P[name] = R.memo(P[name])
      if (mode === 'no-hover') { P.HoverCard = undefined; P.HoverCardGroup = undefined }
      if (mode === 'no-group') P.HoverCardGroup = undefined
      if (mode === 'no-tooltip') P.Tooltip = undefined
      if (mode === 'legacy') P.Tooltip = function LegacyTooltip(props) {
        const [open, setOpen] = R.useState(false)
        R.useEffect(() => { if (props.disabled) setOpen(false) }, [props.disabled])
        // Deliberately no pointer-kind/capability filter: the plugin adapter
        // must protect this older public component from synthesized touch focus.
        const child = R.cloneElement(props.children, {
          onMouseEnter: () => { if (!props.disabled) setOpen(true) }, onMouseLeave: () => setOpen(false),
          onFocus: () => { if (!props.disabled) setOpen(true) }, onBlur: () => setOpen(false),
        })
        return R.createElement(R.Fragment, null, child, open && !props.disabled
          ? window.ReactDOM.createPortal(R.createElement('div', { role: 'tooltip' }, typeof props.label === 'function' ? props.label() : props.label), document.body) : null)
      }
    }, mode)
    await adapterPage.addScriptTag({ path: resolve(fixture, 'adapter-fixture.js') })
    await adapterPage.addStyleTag({ content: await adapterPage.evaluate(() => window.tipAdapterCSS) })
    await adapterPage.evaluate(() => {
      const R = window.React, A = window.tipAdapters
      window.adapterReads = []; window.adapterClicks = 0
      function App() {
        const [suppressed, setSuppressed] = R.useState(false)
        const [disabled, setDisabled] = R.useState(window.adapterMode === 'legacy')
        const [view, setView] = R.useState(0)
        const [tipDisabled, setTipDisabled] = R.useState(false)
        const [infoDisabled, setInfoDisabled] = R.useState(false)
        window.adapterChangeView = setView
        window.adapterDisableTip = setTipDisabled
        window.adapterDisableInfo = setInfoDisabled
        window.adapterDisabled = setDisabled
        const widthAnchorRef = R.useRef(null)
        window.adapterSuppress = setSuppressed
        return R.createElement(A.TipSuppressedContext.Provider, { value: suppressed },
          R.createElement('div', { ref: widthAnchorRef, style: { display: 'flex', gap: 20, padding: 20 } },
            R.createElement(A.ShortTip, { label: () => view === 0 ? 'adapter short' : 'adapter changed view', resetKey: view, disabled: tipDisabled }, R.createElement('button', { id: 'adapter-short', disabled }, 'short')),
            R.createElement(A.ShortTip, { label: 'adapter next short' }, R.createElement('button', { id: 'adapter-next-short' }, 'next short')),
            R.createElement(A.InfoTip, { content: 'adapter information', disabled: infoDisabled }, R.createElement('button', { id: 'adapter-info' }, 'info')),
            R.createElement(A.CommitPreviewGroup, null, R.createElement(A.CommitPreview, {
              anchor: R.createElement('button', { id: 'adapter-preview', onClick: () => { window.adapterClicks++ } }, 'preview'),
              disabled: false, scope: 'fixture', widthAnchorRef,
              commit: { hash: 'a'.repeat(40), shortHash: 'aaaaaaa', subject: 'adapter subject', author: 'author', dateIso: '2026-01-01T00:00:00Z' },
              readPreview: async (hash) => { window.adapterReads.push(hash); return '' }, t: (key) => key,
            }))))
      }
      window.adapterRoot = window.ReactDOM.createRoot(document.getElementById('panel'))
      window.adapterRoot.render(R.createElement(App))
    })
    await adapterPage.locator('#adapter-short').waitFor()
    assert.deepEqual(await adapterPage.evaluate(() => window.adapterReads), [], `${mode}: closed preview does not read`)
    if (mode === 'legacy') {
      await adapterPage.evaluate(() => { window.originalAdapterButton = document.getElementById('adapter-short') })
      await adapterPage.locator('.gp-tip-wrap').filter({ has: adapterPage.locator('#adapter-short') }).tap()
      await adapterPage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.equal(await adapterPage.getByRole('tooltip').count(), 0, 'disabled action wrapper cannot retain a touch-synthesized legacy hover')
      assert.equal(await adapterPage.evaluate(() => document.getElementById('adapter-short') === window.originalAdapterButton), true, 'modality changes never remount the disabled action')
      await adapterPage.evaluate(() => window.adapterDisabled(false))
      await adapterPage.waitForFunction(() => !document.getElementById('adapter-short').disabled)
      await adapterPage.keyboard.press('Tab')
      assert.equal(await adapterPage.evaluate(() => document.activeElement?.id), 'adapter-next-short', 'native Tab advances from the tapped action and restores keyboard tips')
    } else await adapterPage.locator('#adapter-short').hover()
    if (mode === 'no-tooltip') {
      assert.equal(await adapterPage.locator('#adapter-short').evaluate((node) => node.closest('.gp-tip-wrap').getAttribute('title')), 'adapter short', 'missing Tooltip keeps a text-only native fallback')
    } else {
      await adapterPage.getByRole('tooltip').waitFor()
      assert.equal(await adapterPage.getByRole('tooltip').textContent(), mode === 'legacy' ? 'adapter next short' : 'adapter short', `${mode}: public Tooltip adapter remains reachable`)
      assert.equal(await adapterPage.locator('#adapter-short').evaluate((node) => node.closest('.gp-tip-wrap').getAttribute('title')), null)
    }
    // Reusing an action for another file/mode withdraws its hint, not its DOM
    // or focus. Exercise the memo export, legacy export and native fallback.
    await adapterPage.mouse.move(850, 650)
    await adapterPage.keyboard.press('Tab')
    await adapterPage.locator('#adapter-short').focus()
    if (mode !== 'no-tooltip') await adapterPage.getByRole('tooltip').waitFor()
    await adapterPage.evaluate(() => {
      window.resetActionNode = document.getElementById('adapter-short')
      window.adapterChangeView(1)
    })
    await adapterPage.waitForFunction(() => document.querySelector('[role="tooltip"]') === null)
    assert.equal(await adapterPage.evaluate(() => document.getElementById('adapter-short') === window.resetActionNode && document.activeElement === window.resetActionNode), true, `${mode}: reset preserves the focused action DOM`)
    await adapterPage.evaluate(() => document.activeElement.blur())
    await adapterPage.locator('#adapter-short').hover()
    if (mode === 'no-tooltip') {
      assert.equal(await adapterPage.locator('#adapter-short').evaluate((node) => node.closest('.gp-tip-wrap').getAttribute('title')), 'adapter changed view')
    } else {
      await adapterPage.getByRole('tooltip').waitFor()
      assert.equal(await adapterPage.getByRole('tooltip').textContent(), 'adapter changed view', `${mode}: the next gesture reads the new view`)
    }
    await adapterPage.evaluate(() => window.adapterDisableTip(true))
    await adapterPage.waitForFunction(() => document.querySelector('[role="tooltip"]') === null)
    assert.equal(await adapterPage.locator('#adapter-short').evaluate((node) => node.closest('.gp-tip-wrap').getAttribute('title')), null, `${mode}: local confirmation suppresses native fallback too`)
    await adapterPage.evaluate(() => window.adapterDisableTip(false))
    await adapterPage.mouse.move(850, 650)
    await adapterPage.keyboard.press('Tab')
    await adapterPage.locator('#adapter-info').focus()
    if (mode !== 'no-tooltip') await adapterPage.getByRole('tooltip').waitFor()
    await adapterPage.evaluate(() => {
      window.infoActionNode = document.getElementById('adapter-info')
      window.adapterDisableInfo(true)
    })
    await adapterPage.waitForFunction(() => document.querySelector('[role="tooltip"]') === null)
    assert.equal(await adapterPage.evaluate(() => document.getElementById('adapter-info') === window.infoActionNode && document.activeElement === window.infoActionNode), true, `${mode}: disabling information preserves its focused action`)
    await adapterPage.evaluate(() => window.adapterDisableInfo(false))
    assert.equal(await adapterPage.evaluate(() => document.getElementById('adapter-info') === window.infoActionNode && document.activeElement === window.infoActionNode), true, `${mode}: restoring information keeps the same action too`)
    await adapterPage.evaluate(() => document.activeElement.blur())
    await adapterPage.locator('#adapter-preview').hover()
    if (mode === 'no-hover') {
      await adapterPage.locator('#adapter-preview').click()
      assert.equal(await adapterPage.evaluate(() => window.adapterClicks), 1, 'missing HoverCard preserves preview anchor action')
      assert.deepEqual(await adapterPage.evaluate(() => window.adapterReads), [], 'missing HoverCard never starts invisible preview reads')
    } else {
      await adapterPage.locator('[data-gp-tip-kind="detail"]').waitFor()
      await adapterPage.waitForFunction(() => document.querySelector('.gp-hovercard__loading')?.textContent === 'overview.noMessage')
      assert.equal(await adapterPage.evaluate(() => window.adapterReads.length), 1, `${mode}: visible preview reads once, including without Group`)
    }
    await adapterPage.evaluate(() => window.adapterSuppress(true))
    await adapterPage.locator('[data-gp-tip-kind="detail"], [role="tooltip"]').waitFor({ state: 'detached' })
    assert.equal(await adapterPage.getByRole('tooltip').count(), 0, `${mode}: suppression closes public or fallback surfaces`)
    assert.deepEqual(adapterErrors, [], `${mode}: no adapter runtime warnings`)
    await adapterPage.close()
  }
  console.log('tooltip-primitives: PASS (fixture contracts + real StrictMode hook generations)')
} finally {
  await browser?.close()
  // mkdtemp minted this exact absolute path above; no caller-supplied directory.
  assert.equal(dirname(realpathSync.native(fixture)), realpathSync.native(tmpdir()))
  assert.ok(basename(fixture).startsWith('gp-tooltip-'))
  rmSync(fixture, { recursive: true, force: true })
}
