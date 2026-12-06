/** Surviving-row scroll and pill failure-feedback regressions, shared by isolated runners. */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.error('tooltip-interactions-scenario is imported by changes-toolbar.mjs and pill-overflow.mjs; run those runners')
  process.exit(1)
}

const STAGE_TIP = '暂存此文件，下一次提交会包含它的改动'

/**
 * The owner provides an 80-row, fixed-height Changes page with a long positive
 * poll interval. `dragColumn` is for the published-Tooltip lane only: the
 * fixture stand-in closes on any pointerdown, so a drag there cannot observe
 * the stale-bubble bug this assertion exists for.
 */
export async function survivingRowScroll(page, { stageTip = STAGE_TIP, dragColumn = false } = {}) {
  const list = page.locator('.gp-changes__list')
  const row = page.locator('.gp-file-row', { hasText: 'file005.txt' })
  const pick = row.locator('input.gp-check')
  const stage = row.locator('.gp-file-row__actions button').first()
  const windowTops = () => page.locator('.gp-changes__vrow').evaluateAll((rows) => rows.map((node) => node.style.top))
  assert.equal(await list.evaluate((node) => node.scrollTop), 0, 'scroll regression starts at the list origin')
  for (let step = 0; step < 80 && !await pick.evaluate((button) => document.activeElement === button); step++) {
    await page.keyboard.press('Tab')
  }
  assert.equal(await pick.evaluate((button) => document.activeElement === button), true, 'the surviving row is reached with real keyboard Tab')
  const focusState = () => stage.evaluate((button) => ({
    focused: document.activeElement?.outerHTML,
    focusedRow: document.activeElement?.closest('.gp-file-row')?.querySelector('.gp-tree-name')?.textContent,
    target: button.outerHTML,
    disabled: button.disabled,
    tabIndex: button.tabIndex,
    visibility: getComputedStyle(button).visibility,
    display: getComputedStyle(button).display,
    focusWithin: button.closest('.gp-file-row').matches(':focus-within'),
  }))
  // The native tab-order search must see the action lane exposed by the
  // checkbox's :focus-within, just as the existing row keyboard regression does.
  assert.equal(await stage.isVisible(), true, 'checkbox focus exposes its stage action: ' + JSON.stringify(await focusState()))
  assert.equal(await stage.isEnabled(), true, 'the scroll fixture has no write in flight: ' + JSON.stringify(await focusState()))
  await page.keyboard.press('Tab')
  assert.equal(await stage.evaluate((button) => document.activeElement === button), true, 'Tab reaches its native stage button: ' + JSON.stringify(await focusState()))
  const button = await stage.elementHandle()
  const writes = await page.evaluate(() => window.__gpFixture.actions.length)
  try {
    for (const [scrollTop, changesWindow] of [[1, false], [64, true]]) {
      await page.waitForFunction((label) => document.querySelector('[role="tooltip"]')?.textContent === label, stageTip)
      const oldTip = await page.getByRole('tooltip').elementHandle()
      const beforeTop = await stage.evaluate((node) => node.getBoundingClientRect().top)
      const beforeScroll = await list.evaluate((node) => node.scrollTop)
      const beforeWindow = await windowTops()
      try {
        await list.evaluate((node, top) => { node.scrollTop = top }, scrollTop)
        await page.waitForFunction((top) => document.querySelector('.gp-changes__list')?.scrollTop === top, scrollTop)
        // Waiting for this exact DOM node to detach cannot be satisfied by a
        // repositioned or replacement bubble while the old surface lingers.
        await page.waitForFunction((tip) => !tip.isConnected, oldTip, { timeout: 3000 })
        assert.equal(await stage.evaluate((node, previous) => node === previous, button), true, 'scroll preserves the same native button DOM')
        assert.equal(await button.evaluate((node) => node.isConnected && document.activeElement === node), true, 'scroll preserves keyboard focus on the surviving button')
        assert.equal(await page.getByRole('tooltip').count(), 0, 'scroll withdraws ordinary feedback without reopening from retained focus')
        const afterTop = await stage.evaluate((node) => node.getBoundingClientRect().top)
        assert.ok(Math.abs(beforeTop - afterTop - (scrollTop - beforeScroll)) <= 1, 'the focused anchor really moves with the scroll')
        if (changesWindow) assert.notDeepEqual(await windowTops(), beforeWindow, 'the 64px scroll changes the virtual window while the row survives')
        else assert.deepEqual(await windowTops(), beforeWindow, 'a 1px scroll must also withdraw feedback without changing the virtual window')
      } finally { await oldTip.dispose() }
      if (!changesWindow) {
        await page.keyboard.press('Shift+Tab')
        await page.keyboard.press('Tab')
      }
    }
    if (dragColumn) {
      // Native pointerdown on the divider, from a keyboard-focused action the
      // pointer never entered: only the owner's layout reset can withdraw it.
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await page.waitForFunction((label) => document.querySelector('[role="tooltip"]')?.textContent === label, stageTip)
      const stale = await page.getByRole('tooltip').elementHandle()
      try {
        const grip = await page.locator('.gp-changes > [role="separator"][aria-orientation="vertical"]').boundingBox()
        assert.ok(grip !== null, 'the wide fixture exposes its native column divider')
        const before = await stage.boundingBox()
        const box = await list.evaluate((node) => ({ top: node.scrollTop, height: node.clientHeight }))
        const x = grip.x + grip.width / 2, y = grip.y + Math.min(20, grip.height / 2)
        await page.mouse.move(x, y)
        await page.mouse.down()
        try { await page.mouse.move(x + 80, y, { steps: 4 }) } finally { await page.mouse.up() }
        await page.waitForFunction((tip) => !tip.isConnected, stale, { timeout: 3000 })
        assert.equal(await stage.evaluate((node, previous) => node === previous, button), true, 'column resizing preserves the same native action DOM')
        assert.equal(await button.evaluate((node) => document.activeElement === node), true, 'native divider dragging preserves the keyboard focus it never took')
        const after = await stage.boundingBox()
        assert.ok(after.x - before.x >= 40, 'the focused action really moves horizontally')
        assert.ok(Math.abs(after.y - before.y) <= 1, 'the column drag itself does not move the row vertically')
        assert.deepEqual(await list.evaluate((node) => ({ top: node.scrollTop, height: node.clientHeight })), box, 'a width-only drag does not borrow the scroll or height reset')
        assert.equal(await page.getByRole('tooltip').count(), 0, 'retained keyboard focus cannot reopen the stale column hint')
      } finally { await stale.dispose() }
    }
    assert.equal(await page.evaluate(() => window.__gpFixture.actions.length), writes, 'focus and scroll send no write')
  } finally { await button.dispose() }
}

/** A failed pill click has priority over rehover for its whole notice lifetime. */
export async function pillNoticePriority(page, selector, { failureLabel = 'pill.blankUnavailable' } = {}) {
  const pill = page.locator(selector)
  const notice = page.locator('.gp-tip[role="status"]')
  const button = await pill.elementHandle()
  try {
    await pill.hover()
    await page.getByRole('tooltip').waitFor()
    const ordinary = await page.getByRole('tooltip').textContent()
    await page.mouse.move(880, 350)
    await page.getByRole('tooltip').waitFor({ state: 'detached' })
    // Advance actual timer deadlines, not wall-clock sleeps. Install after the
    // runner's mount has settled and before any notice timer is scheduled.
    await page.clock.install()
    await page.evaluate(() => {
      const probe = window.__noticeProbe = { maxSurfaces: 0 }
      const measure = () => {
        if (document.querySelector('.gp-tip[role="status"]')) {
          probe.maxSurfaces = Math.max(probe.maxSurfaces, document.querySelectorAll('.gp-tip[role="status"], [role="tooltip"]').length)
        }
      }
      probe.observer = new MutationObserver(measure)
      probe.observer.observe(document.body, { childList: true, subtree: true })
    })
    await pill.click()
    await notice.waitFor()
    const failure = await notice.textContent()
    assert.equal(failure, failureLabel, 'a blank session without sidebar reports the failed navigation')
    await page.mouse.move(880, 350)
    await pill.hover()
    await page.clock.runFor(500)
    assert.equal(await notice.textContent(), failure, 'rehover leaves the still-live failure feedback intact')
    assert.equal(await page.getByRole('tooltip').count(), 0, 'ordinary repository information cannot cover the failure notice')
    assert.equal(await page.evaluate(() => window.__noticeProbe.maxSurfaces), 1, 'no transient second surface appears while the failure notice is active')
    assert.equal(await pill.evaluate((node, previous) => node === previous, button), true, 'failure and rehover preserve the native pill DOM')
    await page.clock.runFor(3000)
    assert.equal(await notice.count(), 0, 'the notice expires automatically')
    await page.mouse.move(880, 350)
    await pill.hover()
    await page.clock.runFor(500)
    assert.equal(await page.getByRole('tooltip').textContent(), ordinary, 'ordinary hover is available again after notice expiry')

    await pill.click()
    await notice.waitFor()
    await page.mouse.click(880, 350)
    await notice.waitFor({ state: 'detached' })
    assert.equal(await page.getByRole('tooltip').count(), 0, 'an external press clears feedback without opening ordinary hover')
    await pill.click()
    await notice.waitFor()
    const hidden = await page.evaluate(() => {
      const descriptor = Object.getOwnPropertyDescriptor(document, 'hidden')
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      document.dispatchEvent(new Event('visibilitychange'))
      return descriptor === undefined
    })
    await notice.waitFor({ state: 'detached' })
    assert.equal(await page.getByRole('tooltip').count(), 0, 'hiding the page clears both feedback modes')
    assert.equal(hidden, true, 'the isolated page had no pre-existing visibility override')
    await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')) })
    assert.equal(await pill.evaluate((node, previous) => node === previous, button), true, 'expiry, outside press and page visibility never remount the pill')
  } finally {
    await page.evaluate(() => { window.__noticeProbe?.observer.disconnect() })
    await button.dispose()
  }
}
