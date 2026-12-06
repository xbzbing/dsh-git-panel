/** Three tooltip classes against actual alpha.4 bundles, never primitive stubs. */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export async function verifyPublishedTooltips(page) {
  assert.equal(await page.evaluate(() => matchMedia('(any-hover: hover)').matches), true, 'mouse fixture must expose a real hover-capable input')
  const tabs = page.locator('#panel .gp-tabbar [role="tab"]')
  const info = page.getByRole('tooltip')
  const detail = page.locator('[data-gp-tip-kind="detail"]')
  const clearHover = async () => {
    await page.mouse.move(1380, 990)
    await page.evaluate(() => { document.activeElement?.blur?.() })
    await page.waitForFunction(() => document.querySelector('[role="tooltip"], [data-gp-tip-kind="info"], [data-gp-tip-kind="detail"]') === null)
  }
  const capture = async (name) => {
    if (!process.env.ALPHA4_TIP_SCREENSHOT_DIR) return
    const dir = resolve(process.env.ALPHA4_TIP_SCREENSHOT_DIR)
    mkdirSync(dir, { recursive: true })
    const selector = name === 'detail' ? '[data-gp-tip-kind="detail"]' : '[role="tooltip"]'
    await page.evaluate(async (selector) => {
      const content = document.querySelector(selector)
      if (content === null) return
      const animations = document.getAnimations().filter((animation) => {
        const target = animation.effect?.target
        return target instanceof Element && target.contains(content) && animation.effect.getComputedTiming().iterations !== Infinity
      })
      await Promise.all(animations.map((animation) => animation.finished.catch(() => {})))
    }, selector)
    await page.screenshot({ path: resolve(dir, `${name}.png`), fullPage: true })
  }
  await tabs.filter({ hasText: 'Changes' }).click()
  const stash = page.locator('#panel .gp-changes__stash')
  const writes = await page.evaluate(() => window.fixture.actions.length)
  await stash.hover()
  await page.waitForSelector('[role="tooltip"]')
  assert.equal(await page.getByRole('tooltip').textContent(), await stash.getAttribute('aria-label'))
  assert.equal(await page.getByRole('tooltip').evaluate((node) => node.closest('.gp-panel') === null), true, 'short hint uses the real public portal')
  const shortStyle = await page.getByRole('tooltip').evaluate((node) => ({ color: getComputedStyle(node).color, background: getComputedStyle(node).backgroundColor, padding: getComputedStyle(node).padding }))
  assert.equal(shortStyle.padding, '3px 7px', 'actual Tooltip compact geometry, not the old gp-tip shell')
  assert.equal(shortStyle.background, 'rgb(37, 39, 44)')
  assert.equal(shortStyle.color, 'rgb(255, 255, 255)')
  await capture('short')
  await clearHover()
  const unavailable = page.locator('#panel .gp-tip-wrap').filter({ has: page.locator('.gp-changes__push') })
  assert.equal(await unavailable.locator('button').isDisabled(), true)
  await unavailable.hover()
  await page.waitForSelector('[role="tooltip"]')
  assert.ok((await page.getByRole('tooltip').textContent()).length > 0, 'disabled operation still explains itself')
  assert.equal(await page.evaluate(() => window.fixture.actions.length), writes)
  await clearHover()
  await page.keyboard.press('Tab')
  await stash.focus()
  await page.waitForSelector('[role="tooltip"]')
  assert.equal(await page.getByRole('tooltip').textContent(), await stash.getAttribute('aria-label'), 'keyboard uses the same short label')
  await clearHover()

  const change = page.locator('#panel .gp-file-row').filter({ hasText: 'a.txt' })
  const stage = change.locator('button[aria-label="Stage"]')
  const discard = change.locator('button[aria-label="Discard changes"]')
  for (const [button, label] of [
    [stage, 'Stage this file so the next commit includes its changes'],
    [discard, "Discard this file's working-tree changes (cannot be undone); click again to confirm"],
  ]) {
    await change.hover()
    await button.hover()
    await info.waitFor()
    assert.equal(await info.textContent(), label, 'change-row hints use the real public Tooltip')
    assert.equal(await button.getAttribute('title'), null)
    assert.equal(await page.locator('.gp-tip').count(), 0, 'ordinary row hover never mounts the custom confirmation bubble')
    assert.equal(await info.evaluate((node) => getComputedStyle(node).padding), '3px 7px')
    await clearHover()
  }
  const beforeArming = await page.evaluate(() => window.fixture.actions.length)
  await change.hover()
  await discard.click()
  await page.locator('.gp-tip').waitFor()
  assert.equal(await page.evaluate(() => window.fixture.actions.length), beforeArming, 'first discard press does not write')
  assert.match(await page.locator('.gp-tip').textContent(), /Click again to discard/)
  assert.equal(await info.count(), 0, 'press confirmation and ordinary hover never overlap')
  await stage.hover()
  assert.equal(await info.count(), 0, 'a pinned confirmation owns the region over other hovered actions')
  await page.keyboard.press('Escape')
  await page.locator('.gp-tip').waitFor({ state: 'detached' })
  await clearHover()

  const pill = page.locator('#pill .gp-pill')
  await pill.hover()
  await info.waitFor()
  const infoLines = (await info.textContent()).split('\n')
  assert.match(infoLines[0], /\/fixture-only/)
  assert.ok(infoLines.length >= 2, 'the status line stays a separate line')
  const infoStyle = await info.evaluate((node) => ({ pointer: getComputedStyle(node).pointerEvents, inPanel: node.closest('.gp-panel') !== null }))
  assert.equal(infoStyle.pointer, 'none', 'the information bubble never intercepts the control beneath it')
  assert.equal(infoStyle.inPanel, false)
  await capture('info')
  await page.mouse.move(1390, 990)
  await page.evaluate(() => document.activeElement?.blur?.())
  await info.waitFor({ state: 'detached' })
  // Keyboard focus raises the same text bubble; leaving focus takes it away.
  await page.keyboard.press('Tab')
  await pill.focus()
  await info.waitFor()
  await page.evaluate(() => document.activeElement?.blur?.())
  await info.waitFor({ state: 'detached' })
  await clearHover()

  await tabs.filter({ hasText: 'Overview' }).click()
  const head = page.locator('#panel .gp-repolist__head').filter({ visible: true })
  if (await head.getAttribute('aria-expanded') !== 'true') await head.click()
  const disabledRow = page.locator('#panel .gp-repolist__row').filter({ has: page.locator('button[disabled]'), visible: true })
  await disabledRow.hover()
  await info.waitFor()
  const longRoot = await page.evaluate(() => window.longTipRoot)
  assert.ok((await info.textContent()).includes(longRoot), 'information bubble retains the complete unbroken path')
  assert.equal(await disabledRow.locator('button').getAttribute('tabindex'), null, 'disabled repository is not made focusable')
  const longBounds = await info.evaluate((node) => {
    const rect = node.getBoundingClientRect()
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    let current
    let spills = 0
    while ((current = walker.nextNode()) !== null) {
      const range = document.createRange()
      range.selectNodeContents(current)
      for (const box of range.getClientRects()) if (box.left < rect.left - 1 || box.right > rect.right + 1) spills++
    }
    return { width: rect.width, right: rect.right, viewport: innerWidth, spills }
  })
  assert.ok(longBounds.width <= 720)
  assert.ok(longBounds.right <= longBounds.viewport)
  assert.equal(longBounds.spills, 0, 'every long-path text fragment stays inside the real information card')
  await clearHover()

  const rows = page.locator('#panel .gp-commit-row')
  await rows.first().waitFor()
  assert.equal(await page.evaluate(() => window.previewShowCalls.length), 0, 'unopened previews perform no show query')
  await page.evaluate(() => { window.holdPreviewShow = true })
  const rowHeight = (await rows.first().boundingBox()).height
  await rows.first().hover()
  await page.waitForFunction(() => window.previewShowCalls.length === 1)
  await page.waitForSelector('[data-gp-tip-kind="detail"]')
  await rows.first().press('Enter')
  assert.equal(await page.evaluate(() => window.previewShowCalls.length), 1, 'preview and selection share one in-flight show')
  await page.evaluate(() => window.releasePreviewShow())
  await page.waitForFunction(() => document.querySelector('[data-gp-tip-kind="detail"] .gp-hovercard__body')?.textContent.startsWith('Published tooltip preview'))
  assert.match(await page.locator('#panel .gp-detail__body').textContent(), /^Published tooltip preview/)
  assert.equal((await rows.first().boundingBox()).height, rowHeight, 'public wrapper does not change virtual row height')
  const previewBounds = await detail.evaluate((node) => {
    const r = node.getBoundingClientRect()
    node.scrollTop = node.scrollHeight
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, viewportW: innerWidth, viewportH: innerHeight, scrollable: node.scrollHeight > node.clientHeight, scrollTop: node.scrollTop }
  })
  assert.ok(previewBounds.left >= 0 && previewBounds.right <= previewBounds.viewportW)
  assert.ok(previewBounds.top >= 0 && previewBounds.bottom <= previewBounds.viewportH)
  assert.equal(previewBounds.scrollable, true)
  assert.ok(previewBounds.scrollTop > 0, 'long message is genuinely scrollable, not clipped')
  const selected = await page.locator('#panel .gp-commit-row--active').getAttribute('aria-label')
  await detail.click()
  assert.equal(await page.locator('#panel .gp-commit-row--active').getAttribute('aria-label'), selected, 'reading card text never selects another row')
  await detail.evaluate((node) => { node.scrollTop = 0 })
  await capture('detail')
  await rows.last().hover()
  await page.waitForFunction(() => document.querySelector('[data-gp-tip-kind="detail"] .gp-hovercard__subject')?.textContent === 'init: first commit')
  assert.equal(await detail.count(), 1, 'real HoverCardGroup displays only one preview')
  await rows.last().click({ button: 'right' })
  await page.waitForFunction(() => window.__contextMenusStub.active.getSnapshot() !== null)
  await page.waitForFunction(() => document.querySelector('[data-gp-tip-kind="detail"]') === null)
  const underMenu = await page.evaluate(() => window.previewShowCalls.length)
  await rows.first().hover()
  assert.equal(await detail.count(), 0, 'owner menu gate suppresses public preview content')
  assert.equal(await page.evaluate(() => window.previewShowCalls.length), underMenu)
  await page.evaluate(() => window.__contextMenusStub.close())
  await clearHover()
  await page.keyboard.press('Tab')
  await rows.first().focus()
  await page.waitForSelector('[data-gp-tip-kind="detail"]')
  await clearHover()

  await tabs.filter({ hasText: 'Changes' }).click()
  await page.evaluate(() => {
    window.tipInputTrace = []
    window.tipRefreshAnchor = document.querySelector('#panel .gp-changes__refresh')
    window.traceTipInput = (event) => {
      const target = event.target instanceof Element ? event.target.closest('button, .gp-tip-wrap')?.className : null
      const related = event.relatedTarget instanceof Element ? event.relatedTarget.tagName : event.relatedTarget === window ? 'Window' : null
      window.tipInputTrace.push({ type: event.type, pointer: event.pointerType, target, related, hover: matchMedia('(any-hover: hover)').matches, layout: document.querySelector('#panel .gp-panel')?.dataset.layout })
      if (window.tipInputTrace.length > 32) window.tipInputTrace.shift()
    }
    for (const type of ['pointerover', 'pointerout', 'pointerdown', 'pointermove', 'resize']) window.addEventListener(type, window.traceTipInput, true)
  })
  // Switch the isolated browser's real input capability for native touch events;
  // a touch-only context intentionally has no mouse hover capability.
  const input = await page.context().newCDPSession(page)
  await input.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  const tap = async (box) => {
    await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 }] })
    await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  const refreshBox = await page.locator('#panel .gp-changes__refresh').boundingBox()
  await tap(refreshBox)
  assert.equal(await page.getByRole('tooltip').count(), 0, 'touch performs the action without a short hover bubble')
  const pillBox = await pill.boundingBox()
  await tap(pillBox)
  assert.equal(await info.count(), 0, 'touch navigation never opens an information hover card')
  await input.send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await input.detach()
  await page.mouse.click(1380, 990)
  await clearHover()

  await page.setViewportSize({ width: 360, height: 800 })
  await page.evaluate(() => { document.getElementById('panel').style.width = '320px'; document.getElementById('second').style.display = 'none' })
  await page.waitForFunction(() => document.querySelector('#panel .gp-panel')?.dataset.layout !== 'wide')
  try {
    await page.locator('#panel .gp-changes__refresh').hover()
    await page.waitForSelector('[role="tooltip"]')
  } catch (error) {
    try {
      console.error('Narrow published tooltip diagnostics:', JSON.stringify(await page.evaluate(() => {
        const button = document.querySelector('#panel .gp-changes__refresh')
        const rect = button?.getBoundingClientRect()
        const gates = []
        let fiber = button?.[Object.keys(button).find((key) => key.startsWith('__reactFiber$'))]
        while (fiber !== undefined && fiber !== null) {
          const props = fiber.memoizedProps
          const disabled = typeof props?.disabled === 'boolean' ? props.disabled : undefined
          const value = typeof props?.value === 'boolean' ? props.value : undefined
          if (disabled !== undefined || value !== undefined) gates.push({ component: typeof fiber.type === 'string' ? fiber.type : fiber.type?.name ?? 'context', disabled, value })
          fiber = fiber.return
        }
        return {
          hover: matchMedia('(any-hover: hover)').matches, coarse: matchMedia('(pointer: coarse)').matches,
          layout: document.querySelector('#panel .gp-panel')?.dataset.layout,
          sameAnchor: button === window.tipRefreshAnchor, anchor: button?.outerHTML, gates,
          hit: rect === undefined ? null : document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.outerHTML,
          tips: [...document.querySelectorAll('[role="tooltip"]')].map((node) => ({ html: node.outerHTML, visibility: getComputedStyle(node).visibility, display: getComputedStyle(node).display })),
          events: window.tipInputTrace,
        }
      })))
    } catch (diagnosticError) {
      console.error('Narrow tooltip diagnostics unavailable:', diagnosticError.message)
    }
    throw error
  } finally {
    try {
      await page.evaluate(() => {
        for (const type of ['pointerover', 'pointerout', 'pointerdown', 'pointermove', 'resize']) window.removeEventListener(type, window.traceTipInput, true)
        delete window.traceTipInput
      })
    } catch (diagnosticError) {
      console.error('Narrow tooltip diagnostic cleanup unavailable:', diagnosticError.message)
    }
  }
  const narrow = await page.getByRole('tooltip').boundingBox()
  assert.ok(narrow.x >= 12 && narrow.x + narrow.width <= 348, 'public short tooltip keeps viewport margins on a narrow panel')
  await page.mouse.move(350, 780)
  await page.evaluate(() => { document.activeElement?.blur?.() })
  await page.waitForFunction(() => document.querySelector('[role="tooltip"]') === null)
  await tabs.filter({ hasText: 'Overview' }).click()
  assert.equal(await page.locator('#panel .gp-commit-preview').count(), 0, 'narrow stacked/compact history does not mount hover previews')
  await page.setViewportSize({ width: 1400, height: 1000 })
  await page.evaluate(() => { document.getElementById('panel').style.width = '1000px'; document.getElementById('second').style.display = '' })
  await page.waitForFunction(() => document.querySelector('#panel .gp-panel')?.dataset.layout === 'wide')
  await clearHover()
  console.log('Published Tooltip/HoverCard/Group: three classes, keyboard/touch/disabled, long path and message, portal reading, one-flight and menu/compact gates PASS')
}

/** The screenshot's browsing and editing toolbars against actual release UI. */
export async function verifyPublishedFileTooltips(page) {
  const root = '#panel .gp-files__bar'
  const tooltip = page.getByRole('tooltip')
  const clear = async () => {
    await page.mouse.move(1380, 990)
    await page.evaluate(() => document.activeElement?.blur?.())
    await tooltip.waitFor({ state: 'detached' })
  }
  const check = async (button, label) => {
    await button.hover()
    await tooltip.waitFor()
    assert.equal(await tooltip.textContent(), label)
    assert.equal(await button.getAttribute('title'), null, 'no duplicate native hint')
    assert.equal(await tooltip.evaluate((node) => getComputedStyle(node).padding), '3px 7px', 'file toolbar uses real platform geometry')
    await clear()
  }
  for (const label of ['Edit file', 'Copy file content', 'View file full screen', 'File properties']) {
    await check(page.locator(root).getByRole('button', { name: label, exact: true }), label)
  }
  const copy = page.locator(root + ' .gp-files__copy-icon')
  await page.keyboard.press('Tab')
  await copy.focus()
  await tooltip.waitFor()
  await page.evaluate(() => { window.fileHintAction = document.querySelector('#panel .gp-files__copy-icon') })
  // The source/render switch changes the context while the same button remains
  // focused. Invoking the switch without moving focus isolates the reset guard.
  await page.locator(root).getByRole('tab', { name: 'Source', exact: true }).evaluate((button) => button.click())
  await tooltip.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => document.querySelector('#panel .gp-files__copy-icon') === window.fileHintAction && document.activeElement === window.fileHintAction), true, 'mode reset withdraws the tooltip without replacing the focused action')
  await clear()
  await check(page.locator(root).getByRole('button', { name: 'Word wrap', exact: true }), 'Word wrap')
  await page.locator(root + ' .gp-files__edit').click()
  await page.waitForSelector('#panel .cm-editor')
  for (const label of ['Word wrap', 'View file full screen', 'Cancel', 'Save']) {
    const button = page.locator(root).getByRole('button', { name: label, exact: true })
    if (await button.isDisabled()) await check(button.locator('..'), label)
    else await check(button, label)
  }
  const wrap = page.locator(root).getByRole('button', { name: 'Word wrap', exact: true })
  const full = page.locator(root).getByRole('button', { name: 'View file full screen', exact: true })
  await full.click()
  await page.waitForSelector('#panel .gp-files__preview--full')
  const screen = page.locator('#panel .gp-files__fsbar .gp-files__fs-screen')
  await check(screen, 'Enter full screen')
  assert.equal(await page.evaluate(() => document.fullscreenEnabled), true, 'isolated Chromium must support the native Fullscreen API')
  await page.evaluate(() => { window.nativeScreenAction = document.querySelector('#panel .gp-files__fs-screen') })
  await screen.click()
  await page.waitForFunction(() => document.fullscreenElement === document.querySelector('#panel .gp-files__preview--full'))
  await screen.hover()
  await tooltip.waitFor()
  assert.equal(await tooltip.textContent(), 'Exit full screen')
  assert.equal(await tooltip.evaluate((node) => document.fullscreenElement.contains(node)), true, 'native fullscreen hints stay inside the browser top layer')
  await tooltip.waitFor({ state: 'visible' })
  const nativeBounds = await tooltip.boundingBox()
  const nativeViewport = page.viewportSize()
  assert.ok(nativeBounds.x >= 0 && nativeBounds.y >= 0 && nativeBounds.x + nativeBounds.width <= nativeViewport.width && nativeBounds.y + nativeBounds.height <= nativeViewport.height, 'native fullscreen tooltip fits the visible viewport')
  if (process.env.ALPHA4_TIP_SCREENSHOT_DIR) {
    const dir = resolve(process.env.ALPHA4_TIP_SCREENSHOT_DIR)
    mkdirSync(dir, { recursive: true })
    await page.screenshot({ path: resolve(dir, 'native-fullscreen-tooltip.png') })
  }
  await page.keyboard.press('Tab')
  await screen.focus()
  await tooltip.waitFor()
  assert.equal(await tooltip.evaluate((node) => document.fullscreenElement.contains(node)), true, 'keyboard hints also remain in native fullscreen')
  await screen.click()
  await page.waitForFunction(() => document.fullscreenElement === null)
  assert.equal(await page.evaluate(() => document.querySelector('#panel .gp-files__fs-screen') === window.nativeScreenAction && document.activeElement === window.nativeScreenAction), true, 'native fullscreen exit preserves the focused action DOM')
  await page.locator('#panel .gp-files__fsbar').getByRole('button', { name: 'Close', exact: true }).click()
  await page.waitForSelector('#panel .gp-files__preview--full', { state: 'detached' })
  await wrap.hover()
  await tooltip.waitFor()
  if (process.env.ALPHA4_TIP_SCREENSHOT_DIR) {
    const dir = resolve(process.env.ALPHA4_TIP_SCREENSHOT_DIR)
    mkdirSync(dir, { recursive: true })
    await page.screenshot({ path: resolve(dir, 'file-edit-toolbar.png'), fullPage: true })
  }
  await clear()
  await page.locator(root + ' .gp-files__edit-cancel').click()
  await page.locator(root).getByRole('tab', { name: 'Rendered', exact: true }).click()
  await page.waitForSelector('#panel h1')
  await clear()
  console.log('Published file browsing/editing/fullscreen tooltips, keyboard and stable action reset PASS')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) throw new Error('tooltip-scenario is imported by alpha4-ui.mjs, not a standalone runner')
