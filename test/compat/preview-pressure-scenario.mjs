/** Real row hover input against held published-plugin show RPCs. */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  throw new Error('preview-pressure-scenario is imported by dsh-release-ui.mjs; run that runner')
}

export async function verifyPublishedPreviewPressure(page) {
  await page.locator('#panel .gp-commit-row').first().waitFor()
  assert.equal(await page.locator('.gp-panel').count(), 1, 'published pressure uses one real panel')
  const commits = await page.evaluate(() => window.pressure.commits)
  assert.equal(new Set(commits.map((commit) => commit.hash)).size, 24, 'pressure history has 24 unique hashes')
  const hover = async (index, pending = true) => {
    const commit = commits[index]
    const row = page.locator('#panel .gp-commit-row').filter({ has: page.locator('.gp-commit-subject', { hasText: new RegExp(`^${commit.subject}$`) }) })
    // Scroll first, then step outside the history list and back in: a row that
    // scrolls under a resting pointer would otherwise get no fresh enter event.
    await row.scrollIntoViewIfNeeded()
    const box = await row.boundingBox()
    await page.mouse.move(1390, 995)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    // Each row owns its own 260ms dwell now; wait for the real card before
    // moving on, because input without a mounted card proves nothing.
    await page.waitForFunction((subject) => document.querySelector('[data-gp-tip-kind="detail"] .gp-hovercard__subject')?.textContent === subject, commit.subject)
    await page.evaluate((index) => {
      const card = document.querySelector('[data-gp-tip-kind="detail"]')
      const rect = card.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + Math.min(20, rect.height / 2))
      window.pressure.input.push({
        kind: 'hover', index, at: performance.now(),
        surfaces: document.querySelectorAll('[data-gp-tip-kind="detail"]').length,
        pointerEvents: getComputedStyle(card).pointerEvents,
        hitsCard: hit === card || card.contains(hit),
      })
    }, index)
    if (pending) assert.equal(await page.locator('[data-gp-tip-kind="detail"] .gp-hovercard__body').count(), 0, 'every hover stays pending while its read is held')
    return row
  }
  await hover(0)
  await page.waitForFunction(() => window.pressure.calls.length === 1)
  await hover(1)
  await page.waitForFunction(() => window.pressure.calls.length === 2)
  let latest
  for (let index = 2; index < commits.length; index++) latest = await hover(index)
  const beforeSelection = await page.evaluate(() => ({ calls: window.pressure.calls, active: window.pressure.active, peak: window.pressure.peak, input: window.pressure.input }))
  console.log('Published held preview input=' + JSON.stringify(beforeSelection))
  assert.equal(beforeSelection.input.length, 24, 'all 24 previews actually appeared after native hover input')
  assert.equal(beforeSelection.calls.length, 2, 'only two preview-origin show calls run while all reads remain held')
  assert.equal(beforeSelection.active, 2)
  assert.equal(beforeSelection.peak, 2)
  assert.ok(beforeSelection.input.every((event) => event.surfaces === 1), 'one row-anchored preview exists at a time')
  assert.ok(beforeSelection.input.every((event) => event.pointerEvents === 'none'), 'the preview never accepts the pointer')
  assert.ok(beforeSelection.input.every((event) => event.hitsCard === false), 'a point over the preview always resolves to the list underneath')
  const final = commits.at(-1)
  await latest.click()
  await page.waitForFunction((hash) => window.pressure.calls.includes(hash), final.hash)
  const selected = await page.evaluate(() => ({ calls: window.pressure.calls, active: window.pressure.active, peak: window.pressure.peak }))
  assert.deepEqual(selected.calls, [commits[0].hash, commits[1].hash, final.hash], 'latest queued preview is promoted into the third reserved selection slot')
  assert.equal(selected.active, 3)
  assert.equal(selected.peak, 3)
  const body = `Shared published body for ${final.hash}`
  await page.evaluate((hash) => window.pressure.pending.get(hash)(), final.hash)
  await page.waitForFunction((body) => document.querySelector('#panel .gp-detail__body')?.textContent === body, body)
  // Activating the row opened the detail and dropped the preview (the card is a
  // preview, not a second reading surface). Hovering it again serves the settled
  // read from the shared cache, so the two surfaces show the same body without a
  // fourth show.
  await page.waitForFunction(() => document.querySelector('[data-gp-tip-kind="detail"]') === null)
  const settledCalls = await page.evaluate(() => window.pressure.calls.length)
  await page.mouse.move(1390, 995)
  const lastRow = page.locator('#panel .gp-commit-row').filter({ has: page.locator('.gp-commit-subject', { hasText: new RegExp(`^${final.subject}$`) }) })
  await lastRow.scrollIntoViewIfNeeded()
  const lastBox = await lastRow.boundingBox()
  await page.mouse.move(lastBox.x + lastBox.width / 2, lastBox.y + lastBox.height / 2)
  await page.waitForFunction((body) => document.querySelector('[data-gp-tip-kind="detail"] .gp-hovercard__body')?.textContent === body, body)
  assert.equal(await page.evaluate(() => window.pressure.calls.length), settledCalls, 'the reopened card reuses the settled read')
  assert.equal(await page.locator('#panel .gp-detail__body').textContent(), await page.locator('[data-gp-tip-kind="detail"] .gp-hovercard__body').textContent(), 'selection and the real card share the same body')
  await page.mouse.move(1380, 980)
  await page.locator('[data-gp-tip-kind="detail"]').waitFor({ state: 'detached' })
  await page.evaluate(() => Promise.all([...window.pressure.pending.values()].map((release) => release())))
  // Cross the React publication boundary after the held replies settle. Closed
  // cards must not leave queued work that starts on slot release.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const finalState = await page.evaluate(() => ({ calls: window.pressure.calls, active: window.pressure.active, peak: window.pressure.peak, pending: window.pressure.pending.size, cards: document.querySelectorAll('[data-gp-tip-kind="detail"]').length, selected: document.querySelector('#panel .gp-detail__subject')?.textContent, body: document.querySelector('#panel .gp-detail__body')?.textContent, actions: window.fixture.actions }))
  assert.deepEqual(finalState.calls, selected.calls, 'retired cards cancel their queued reads; release starts no stale show')
  assert.equal(finalState.active, 0)
  assert.equal(finalState.pending, 0)
  assert.equal(finalState.cards, 0)
  assert.equal(finalState.body, body)
  assert.deepEqual(finalState.actions, [], 'hover/selection pressure performs no Git writes')
  console.log('Published preview pressure selection peak show=3 and final DOM=' + JSON.stringify(finalState) + ' PASS')
}
