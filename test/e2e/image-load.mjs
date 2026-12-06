/** Cached load-before-passive-effect must retain each image's zoom controls. */
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { STYLESHEET, ZOOM_STEP } from '../../lib/testkit.mjs'
import { watchPageErrors } from './page-errors.mjs'

const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  const errors = []
  watchPageErrors(page, errors)
  await page.goto(new URL('./harness.html', import.meta.url).href)
  await page.addStyleTag({ content: STYLESHEET })
  await page.addScriptTag({ url: new URL('./image-fixture.js', import.meta.url).href })
  const svg = (w, h) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="red"/></svg>`
  const urls = [
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAT0lEQVR42u3PQQkAAAgEsItjJtMZ1Qi+hcEKLNXzWgQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQELgtQSiEPtYVDTgAAAABJRU5ErkJggg==',
    'data:image/svg+xml,' + encodeURIComponent(svg(320, 160)),
  ]
  await page.evaluate(async (images) => {
    await Promise.all(images.map((src) => new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = resolve; img.onerror = reject; img.src = src
    })))
    const host = document.getElementById('panel')
    // No laid-out width yet: fit measurement must not force an early passive flush.
    host.style.cssText = 'width:32px;height:32px;display:none'
    const root = ReactDOMClient.createRoot(host)
    window.imageOrder = []
    host.addEventListener('load', (event) => {
      if (event.target instanceof HTMLImageElement) window.imageOrder.push('load:' + event.target.src)
    }, true)
    function Probe({ src }) {
      React.useEffect(() => { window.imageOrder.push('passive:' + src) }, [src])
      return React.createElement(imageFixture.ZoomableImage, {
        src, alt: 'image load fixture', viewportClass: 'image-fixture-viewport', fullscreen: false, t: (key) => key,
      })
    }
    window.renderImage = (src) => ReactDOMModule.flushSync(() => root.render(React.createElement(Probe, { src })))
    window.unmountImage = () => root.unmount()
    root.render(React.createElement(Probe, { src: images[0] }))
  }, urls)
  await page.waitForFunction(() => window.imageOrder.some((entry) => entry.startsWith('passive:')) && window.imageOrder.some((entry) => entry.startsWith('load:')))
  const order = await page.evaluate(() => window.imageOrder.slice(0, 2).map((entry) => entry.split(':')[0]))
  console.log('native cached image ordering:', order.join(' -> '))
  await page.evaluate(() => { document.getElementById('panel').style.cssText = 'width:320px;height:160px;display:flex' })
  assert.equal(await page.locator('.gp-zoom__bar').count(), 1, 'a cached load before passive effects must keep its toolbar')
  await page.waitForFunction(() => document.querySelector('.gp-zoom__pct').textContent === '100%')
  await page.locator('[aria-label="files.zoomIn"]').click()
  await page.waitForFunction((width) => document.querySelector('img').style.width === `${width}px`, 64 * ZOOM_STEP)
  await page.evaluate(() => {
    window.originalImage = document.querySelector('img')
    document.getElementById('panel').style.cssText = 'width:320px;height:160px;display:flex'
  })
  await page.evaluate((src) => window.renderImage(src), urls[1])
  await page.waitForFunction(() => document.querySelector('.gp-zoom__btn--text')?.getAttribute('aria-pressed') === 'true')
  assert.equal(await page.evaluate(() => window.originalImage === document.querySelector('img')), true, 'source swap must reuse the image instance')
  assert.equal(await page.locator('.gp-zoom__bar').count(), 1)
  assert.equal(await page.locator('.gp-zoom__pct').textContent(), '100%')
  assert.equal(await page.evaluate(() => document.querySelector('img').style.width), '', 'source swap resets numeric sizing')

  let release
  let requested
  const gate = new Promise((resolve) => { release = resolve })
  const started = new Promise((resolve) => { requested = resolve })
  const delayed = 'https://image-load.invalid/delayed.svg'
  await page.route(delayed, async (route) => {
    requested()
    await gate
    await route.fulfill({ contentType: 'image/svg+xml', body: svg(800, 400) })
  })
  await page.locator('[aria-label="files.zoomIn"]').click()
  await page.waitForFunction((width) => document.querySelector('img').style.width === `${width}px`, 320 * ZOOM_STEP)
  await page.evaluate((src) => window.renderImage(src), delayed)
  await started
  await page.waitForFunction(() => document.querySelector('.gp-zoom__bar') === null)
  assert.equal(await page.locator('.gp-zoom__bar').count(), 0, 'a delayed new source must not keep stale dimensions or controls')
  assert.equal(await page.evaluate(() => document.querySelector('img').style.width), '')
  // A queued load from the replaced source cannot publish zero dimensions.
  await page.evaluate(() => document.querySelector('img').dispatchEvent(new Event('load')))
  assert.equal(await page.locator('.gp-zoom__bar').count(), 0)
  release()
  await page.waitForFunction(() => document.querySelector('.gp-zoom__bar') !== null && document.querySelector('img').naturalWidth === 800)
  assert.equal(await page.locator('.gp-zoom__pct').textContent(), '40%')
  await page.evaluate(() => { document.getElementById('panel').style.width = '200px' })
  await page.waitForFunction(() => document.querySelector('.gp-zoom__pct').textContent === '25%')
  await page.locator('.gp-zoom__pct').click()
  await page.waitForFunction(() => document.querySelector('img').style.width === '800px')
  await page.locator('[aria-label="files.zoomIn"]').click()
  await page.waitForFunction((width) => document.querySelector('img').style.width === `${width}px`, 800 * ZOOM_STEP)
  const gesture = await page.evaluate(() => {
    const root = document.querySelector('.gp-zoom')
    const box = root.getBoundingClientRect()
    function event(type, scale) {
      const ev = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperties(ev, { scale: { value: scale }, clientX: { value: box.x + 100 }, clientY: { value: box.y + 60 } })
      return ev
    }
    const start = event('gesturestart', 1)
    const change = event('gesturechange', 1.5)
    root.dispatchEvent(start); root.dispatchEvent(change); root.dispatchEvent(event('gestureend', 1.5))
    return { start: start.defaultPrevented, change: change.defaultPrevented }
  })
  assert.deepEqual(gesture, { start: true, change: true })
  await page.waitForFunction((width) => document.querySelector('img').style.width === `${width}px`, 800 * ZOOM_STEP * 1.5)
  await page.locator('.gp-zoom__btn--text').click()
  await page.waitForFunction(() => document.querySelector('.gp-zoom__pct').textContent === '25%')
  assert.equal(await page.evaluate(() => document.querySelector('img').style.width), '')
  await page.evaluate(() => window.unmountImage())
  assert.equal(await page.locator('.gp-zoom').count(), 0)
  assert.deepEqual(errors, [])
  console.log('image-load: cached ordering, reused source, delayed load, toolbar, resize, gesture and unmount PASS')
} finally {
  await browser.close()
}
