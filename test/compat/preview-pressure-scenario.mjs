/** Actual warm HoverCardGroup input against held published-plugin show RPCs. */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  throw new Error('preview-pressure-scenario is imported by alpha4-ui.mjs; run that runner')
}

export async function verifyPublishedPreviewPressure(page) {
  await page.locator('#panel .gp-commit-row').first().waitFor()
  assert.equal(await page.locator('.gp-panel').count(), 1, 'published pressure uses one real panel')
  const commits = await page.evaluate(() => window.pressure.commits)
  assert.equal(new Set(commits.map((commit) => commit.hash)).size, 24, 'pressure history has 24 unique hashes')
  const hover = async (index, pending = true) => {
    const commit = commits[index]
    const row = page.locator('#panel .gp-commit-row').filter({ has: page.locator('.gp-commit-subject', { hasText: new RegExp(`^${commit.subject}$`) }) })
    await row.hover()
    // Wait for the actual latest content before moving on; a loop of hooks or
    // input events without mounted cards cannot prove the warm-group backlog.
    await page.waitForFunction((subject) => document.querySelector('[data-gp-tip-kind="detail"] .gp-hovercard__subject')?.textContent === subject, commit.subject)
    await page.evaluate((index) => window.pressure.input.push({ kind: 'hover', index, at: performance.now(), surfaces: document.querySelectorAll('[data-gp-tip-kind="detail"]').length }), index)
    if (pending) assert.equal(await page.locator('[data-gp-tip-kind="detail"] .gp-hovercard__body').count(), 0, 'every hover stays pending during warm-group input')
    return row
  }
  await hover(0)
  await page.waitForFunction(() => window.pressure.calls.length === 1)
  await hover(1)
  await page.waitForFunction(() => window.pressure.calls.length === 2)
  let latest
  for (let index = 2; index < commits.length; index++) latest = await hover(index)
  const beforeSelection = await page.evaluate(() => ({ calls: window.pressure.calls, active: window.pressure.active, peak: window.pressure.peak, input: window.pressure.input }))
  console.log('Published warm-group held preview input=' + JSON.stringify(beforeSelection))
  assert.equal(beforeSelection.input.length, 24, 'all 24 latest cards actually appeared after native hover input')
  assert.equal(beforeSelection.calls.length, 2, 'only two preview-origin show calls run while all reads remain held')
  assert.equal(beforeSelection.active, 2)
  assert.equal(beforeSelection.peak, 2)
  assert.ok(beforeSelection.input.every((event) => event.surfaces === 1), 'warm group exposes only the latest card')
  const final = commits.at(-1)
  await latest.click()
  await page.waitForFunction((hash) => window.pressure.calls.includes(hash), final.hash)
  const selected = await page.evaluate(() => ({ calls: window.pressure.calls, active: window.pressure.active, peak: window.pressure.peak }))
  assert.deepEqual(selected.calls, [commits[0].hash, commits[1].hash, final.hash], 'latest queued preview is promoted into the third reserved selection slot')
  assert.equal(selected.active, 3)
  assert.equal(selected.peak, 3)
  await page.evaluate((hash) => window.pressure.pending.get(hash)(), final.hash)
  const body = `Shared published body for ${final.hash}`
  await page.waitForFunction((body) => document.querySelector('#panel .gp-detail__body')?.textContent === body, body)
  // A click may close the platform card. Re-enter the same native row to verify
  // the card uses the detail's immutable body without a fourth show call.
  await page.mouse.move(1380, 980)
  await hover(commits.length - 1, false)
  await page.waitForFunction((body) => document.querySelector('[data-gp-tip-kind="detail"] .gp-hovercard__body')?.textContent === body, body)
  assert.equal(await page.locator('#panel .gp-detail__body').textContent(), await page.locator('[data-gp-tip-kind="detail"] .gp-hovercard__body').textContent(), 'selection and real card share the same body')
  await page.mouse.move(1380, 980)
  await page.locator('[data-gp-tip-kind="detail"]').waitFor({ state: 'detached' })
  await page.evaluate(async () => { await Promise.all([...window.pressure.pending.values()].map((release) => release())) })
  // Cross the React publication boundary after the held replies settle. Old
  // unmounted cards must not leave queued work that starts on slot release.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const finalState = await page.evaluate(() => ({ calls: window.pressure.calls, active: window.pressure.active, peak: window.pressure.peak, pending: window.pressure.pending.size, cards: document.querySelectorAll('[data-gp-tip-kind="detail"]').length, selected: document.querySelector('#panel .gp-detail__subject')?.textContent, body: document.querySelector('#panel .gp-detail__body')?.textContent, actions: window.fixture.actions }))
  assert.deepEqual(finalState.calls, selected.calls, 'retired cards cancel their queued reads; release starts no stale show')
  assert.equal(finalState.active, 0)
  assert.equal(finalState.pending, 0)
  assert.equal(finalState.cards, 0)
  assert.equal(finalState.body, body)
  assert.deepEqual(finalState.actions, [], 'hover/selection pressure performs no Git writes')
  console.log('Published warm-group selection peak show=3 and final DOM=' + JSON.stringify(finalState) + ' PASS')
}
