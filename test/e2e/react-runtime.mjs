/** Prove the selected renderer, hooks and real JSX runtime share one React. */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { watchPageErrors } from './page-errors.mjs'

const browser = await chromium.launch()
try {
  // Exercise the same guard used by all development-mode runners on real events.
  const probe = await browser.newPage()
  const observed = []
  watchPageErrors(probe, observed)
  await probe.evaluate(() => {
    console.warn('console guard warning')
    console.error('console guard error')
  })
  const exception = probe.waitForEvent('pageerror')
  await probe.evaluate(() => { setTimeout(() => { throw new Error('console guard exception') }, 0) })
  await exception
  await probe.close()
  assert.deepEqual(observed, ['warning: console guard warning', 'error: console guard error', 'pageerror: console guard exception'])
  assert.throws(() => assert.deepEqual(observed, []), { code: 'ERR_ASSERTION' }, 'the shared clean-console gate must reject actual warnings/errors')
  const page = await browser.newPage()
  const errors = []
  watchPageErrors(page, errors)
  await page.goto(new URL('./harness.html', import.meta.url).href)
  await page.addScriptTag({ url: new URL('./inert-fixture.js', import.meta.url).href })
  const result = await page.evaluate(async () => {
    let effects = 0
    function Probe() {
      const [text] = React.useState('renderer-ok')
      React.useEffect(() => { effects++ }, [])
      return jsxRuntime.jsx('span', { children: text })
    }
    const root = ReactDOMClient.createRoot(document.getElementById('panel'))
    root.render(jsxRuntime.jsx(Probe, {}))
    for (let i = 0; i < 100 && !effects; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    const out = { version: React.version, dom: ReactDOMModule.version, text: document.getElementById('panel').textContent, effects }
    root.unmount()
    return out
  })
  assert.equal(result.version, process.env.E2E_REACT_VERSION ?? result.version)
  // ReactDOM 18.3.1 production exports a suffix absent from its development build.
  assert.ok(result.dom === result.version || result.dom.startsWith(result.version + '-'))
  assert.equal(result.text, 'renderer-ok')
  assert.equal(result.effects, 1)
  assert.deepEqual(errors, [])
  console.log(`React ${result.version}: renderer/hooks/JSX PASS`)
  const inert = await page.evaluate(() => {
    const host = document.getElementById('panel')
    const root = ReactDOMClient.createRoot(host)
    const render = (left, right) => ReactDOMModule.flushSync(() => root.render(
      jsxRuntime.jsxs(React.Fragment, { children: [left, right].map((on, index) =>
        jsxRuntime.jsx('div', { ...inertFixture.inertAttr(on), children: jsxRuntime.jsx('button', { children: String(index) }) }, index)) })))
    const state = () => [...host.children].map((element) => ({ inert: element.inert, attr: element.hasAttribute('inert') }))
    render(true, false)
    const initial = state()
    host.children[1].firstChild.focus()
    host.children[0].firstChild.focus()
    const blocked = document.activeElement === host.children[1].firstChild
    render(false, true)
    const flipped = state()
    render(false, false)
    const cleared = state()
    host.children[0].firstChild.focus()
    const restored = document.activeElement === host.children[0].firstChild
    root.unmount()
    return { initial, flipped, cleared, blocked, restored, unmounted: host.children.length === 0 }
  })
  assert.deepEqual(inert.initial, [{ inert: true, attr: true }, { inert: false, attr: false }])
  assert.deepEqual(inert.flipped, [{ inert: false, attr: false }, { inert: true, attr: true }])
  assert.deepEqual(inert.cleared, [{ inert: false, attr: false }, { inert: false, attr: false }])
  assert.equal(inert.blocked, true)
  assert.equal(inert.restored, true)
  assert.equal(inert.unmounted, true)
  assert.deepEqual(errors, [])
  console.log(`React ${result.version}: inert DOM/focus/two mounts/toggle/unmount PASS`)
} finally {
  await browser.close()
}
