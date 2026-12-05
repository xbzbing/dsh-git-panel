/** Issue #175's file/review navigation, composed into the context-menu runner. */
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SIDEBAR = 'open-in-app.file/sidebar'
const SESSION = 'sess-changes'

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  throw new Error('scenario module: run node test/e2e/context-menu.mjs instead')
}

// Rename rows carry an old → new title; ordinary rows use just path.
const fileRow = (page, path) => page.locator('.gp-changes__vrow').filter({
  has: page.locator(`.gp-file-row .gp-tree-name[title=${JSON.stringify(path)}], .gp-file-row .gp-tree-name[title$=${JSON.stringify(' → ' + path)}]`),
}).first()

async function openMenu(page, path) {
  await page.evaluate(() => window.__menuStub.clear())
  await fileRow(page, path).click({ button: 'right' })
  await page.evaluate(() => window.__menuStub.resolvePending())
  return page.evaluate(() => ({
    target: window.__menuStub.state.last,
    actions: window.__menuStub.state.actions.map(({ id, label, disabled, icon, danger, separatorBefore }) => ({ id, label, disabled, icon, danger, separatorBefore })),
  }))
}

async function navigationState(page) {
  return page.evaluate(() => {
    const active = document.querySelector('.gp-changes__list .gp-file-row--active')
    const slider = document.querySelector('.gp-changes__list .gp-rowslider')
    const rect = slider?.getBoundingClientRect()
    return {
      checked: [...document.querySelectorAll('.gp-changes__list .gp-file-row input:checked')]
        .map((input) => input.closest('.gp-file-row').querySelector('.gp-tree-name').title).sort(),
      active: active?.querySelector('.gp-tree-name').title ?? null,
      slider: rect ? [rect.x, rect.y, rect.width, rect.height].map(Math.round) : null,
      tab: document.querySelector('.gp-tabbar [role="tab"][aria-selected="true"]')?.textContent,
      diffs: window.__changeFixture.diffQueries.length,
      runs: window.__runs.length,
    }
  })
}

async function feedSnapshot(page, patch) {
  await page.evaluate((patch) => {
    const fixture = window.__changeFixture
    fixture.readsBeforeFeed = fixture.snapshotReads
    fixture.snapshot = { ...fixture.snapshot, ...patch }
  }, patch)
  await page.locator('.gp-changes__refresh').click()
  await page.waitForFunction(() => window.__changeFixture.snapshotReads > window.__changeFixture.readsBeforeFeed
    && document.querySelector('.gp-changes__refresh')?.getAttribute('aria-busy') === 'false')
}

async function navigationCalls(page) {
  return page.evaluate(() => ({ files: window.__menuStub.state.selected.length, reviews: window.__changeFixture.reviews.length }))
}

async function saveOpenActions(page) {
  await page.evaluate(() => {
    window.__savedChangeTarget = window.__menuStub.state.last
    window.__savedChangeActions = window.__menuStub.state.actions.filter((a) => a.id === 'open-in-app.file/sidebar' || a.id === 'open-review')
    window.__menuStub.clear()
  })
}

export async function changeOpenScenario(page, root) {
  // Keep the entire small matrix on screen so physical right-clicks do not
  // auto-scroll the list and confound the unchanged-slider assertion.
  await page.setViewportSize({ width: 1100, height: 1100 })
  await page.locator('#panel').evaluate((node) => { node.style.height = '950px' })
  // Only this scenario decorates the platform face. The normal file-browser
  // fixture and every other runner retain their existing views and timing.
  await page.evaluate(() => {
    const menus = window.__contextMenusStub
    const originalResolve = menus.resolve.bind(menus)
    window.__changePlatform = { asks: [], missing: false, disabledPaths: ['missing.txt'], holdNext: false }
    menus.resolve = (target) => {
      const control = window.__changePlatform
      control.asks.push(target)
      const occurrence = originalResolve(target)
      let settled = !control.holdNext
      let gate = Promise.resolve()
      if (control.holdNext) {
        control.holdNext = false
        gate = new Promise((release) => { control.release = () => { settled = true; release() } })
      }
      return {
        ...occurrence,
        ready: Promise.all([occurrence.ready, gate]),
        source: { getSnapshot: () => settled ? occurrence.source.getSnapshot()
          .filter((view) => !(control.missing && view.id === 'open-in-app.file/sidebar'))
          .map((view) => view.id !== 'open-in-app.file/sidebar' ? view : {
            ...view, icon: { key: 'official-file-sidebar' },
            disabled: control.disabledPaths.some((path) => target.value.path.endsWith('/' + path)),
          }) : [] },
      }
    }
  })

  const borrowed = await page.evaluate(() => window.__menuStub.contributions
    .filter((c) => c.target === 'gitPanel.change' && c.id.includes('borrow')).map((c) => c.id))
  assert.deepEqual(borrowed, ['git-panel.borrow.change'], 'changes get exactly one dedicated borrowed contribution')

  if (await page.locator('.gp-changes__viewbtn').getAttribute('data-view') !== 'flat') {
    await page.locator('.gp-changes__viewbtn').click()
  }
  // Establish a genuine left-click diff and a two-file pick. New actions must
  // neither expand this pick nor replace the active row/slider with their row.
  await fileRow(page, 'a.txt').locator('.gp-file-row').click()
  await page.waitForFunction(() => window.__changeFixture.diffQueries.some((q) => q.path === 'a.txt' && q.base === 'worktree'))
  await fileRow(page, 'a.txt').locator('input.gp-check').check()
  await fileRow(page, 'src/b.txt').locator('input.gp-check').check()
  await page.waitForTimeout(220)
  const before = await navigationState(page)
  assert.deepEqual(before.checked, ['a.txt', 'src/b.txt'], 'the fixture starts with two picked working-tree rows')
  assert.equal(before.active, 'a.txt', 'the left-click opened a.txt in the plugin diff')
  assert.ok(before.slider && before.slider[3] > 0, 'the active row has a measurable slider')

  const reviewMenu = await openMenu(page, 'a.txt')
  const glyph = await page.evaluate((key) => {
    const Icon = window.__changeMenuIcons.get(key)
    if (typeof Icon !== 'function') return null
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = window.ReactDOM.createRoot(host)
    try {
      window.ReactDOM.flushSync(() => root.render(window.React.createElement(Icon, { size: 14 })))
      const svg = host.querySelector('svg')
      const toolbar = document.querySelector('.gp-diff__review-btn svg')
      return {
        platformComponent: Icon === window.MOD['@deepseek-ai/dsh-client-ui-primitives'].IconFilesDiffOutlineRegular,
        menuMark: svg?.hasAttribute('data-files-diff'),
        toolbarMark: toolbar?.hasAttribute('data-files-diff'),
        sameMarkup: svg?.outerHTML === toolbar?.outerHTML,
      }
    } finally { root.unmount(); host.remove() }
  }, reviewMenu.actions.find((action) => action.id === 'open-review').icon.key)
  assert.deepEqual(glyph, { platformComponent: true, menuMark: true, toolbarMark: true, sameMarkup: true },
    'the real apply/mount registers the same platform glyph rendered by the review toolbar')

  // The change target needs its own keyboard regression: the file browser's
  // Shift+F10 binding does not prove checkoutRoot is captured for this family.
  await page.evaluate(() => window.__menuStub.clear())
  await fileRow(page, 'src/b.txt').focus()
  await page.keyboard.press('Shift+F10')
  await page.evaluate(() => window.__menuStub.resolvePending())
  const keyboardTarget = await page.evaluate(() => window.__menuStub.state.last)
  assert.ok(keyboardTarget, 'Shift+F10 opens the change-row menu')
  assert.equal(keyboardTarget.kind, 'gitPanel.change', 'the keyboard gesture uses the change target family')
  assert.equal(keyboardTarget.value.path, 'src/b.txt', 'the keyboard gesture captures the focused file')
  assert.equal(keyboardTarget.value.staged, false, 'the keyboard gesture captures the working-tree side')
  assert.equal(keyboardTarget.value.checkoutRoot, root, 'the keyboard gesture captures the Git snapshot root')
  assert.deepEqual(await page.evaluate(() => window.__menuStub.state.offered.map((a) => a.id)),
    [SIDEBAR, 'open-diff', 'open-review', 'stage', 'discard'], 'keyboard opening preserves the complete change menu order')
  assert.deepEqual(await navigationState(page), before, 'keyboard opening leaves selection, slider and left-click diff unchanged')

  const cases = [
    ['src/staged.txt', true], ['src/b.txt', false], ['new file.txt', false], ['src/新 name.txt', true], ['missing.txt', false],
  ]
  for (const [path, staged] of cases) {
    const menu = await openMenu(page, path)
    assert.equal(menu.target.kind, 'gitPanel.change', path + ': file-row target family')
    assert.equal(menu.target.value.path, path, path + ': capture uses the current/new path')
    assert.equal(menu.target.value.staged, staged, path + ': capture retains its side')
    assert.equal(menu.target.value.checkoutRoot, root, path + ': capture uses the Git root')
    assert.deepEqual(menu.actions.map((a) => a.id), [SIDEBAR, 'open-diff', 'open-review', 'stage', ...(staged ? [] : ['discard'])], path + ': full menu order')
    assert.equal(menu.actions[0].label, '查看文件', path + ': only the borrowed sidebar label is mapped')
    assert.equal(menu.actions.find((action) => action.id === 'open-review').label, '侧边栏审查', path + ': review names its destination')
    assert.deepEqual(menu.actions.find((action) => action.id === 'open-review').icon, { key: 'git-panel.review' }, path + ': review wears its own glyph')
    assert.deepEqual(menu.actions.find((action) => action.id === 'open-diff').icon, { key: 'git-panel.changes' }, path + ': the diff entry keeps its glyph')
    assert.deepEqual(menu.actions[0].icon, { key: 'official-file-sidebar' }, path + ': the official icon survives')
    assert.equal(menu.actions[0].disabled, path === 'missing.txt', path + ': official disabled state survives')
    if (!staged) {
      assert.equal(menu.actions.at(-1).danger, true, path + ': discard stays destructive')
      assert.equal(menu.actions.at(-1).separatorBefore, true, path + ': discard retains its separator')
    }
    assert.deepEqual(await navigationState(page), before, path + ': right-click leaves selection, slider and diff untouched')
    const ask = await page.evaluate(() => window.__changePlatform.asks.at(-1))
    assert.deepEqual(ask, { kind: 'file', value: { sessionId: SESSION, path: root + '/' + path } }, path + ': absolute file target contains only the official fields')

    const selectedBefore = await page.evaluate(() => window.__menuStub.state.selected.length)
    const asksBefore = await page.evaluate(() => window.__changePlatform.asks.length)
    await page.evaluate((id) => window.__menuStub.invoke(id), SIDEBAR)
    const selected = await page.evaluate((offset) => window.__menuStub.state.selected.slice(offset), selectedBefore)
    assert.equal(await page.evaluate(() => window.__changePlatform.asks.length), asksBefore + 1, path + ': click re-resolves the official action')
    assert.deepEqual(selected, path === 'missing.txt' ? [] : [{ id: SIDEBAR, target: ask }], path + ': only this file opens, never the picked collection or old rename path')
    assert.deepEqual(await navigationState(page), before, path + ': file navigation does not mutate the Git panel')

    await openMenu(page, path)
    const reviewsBefore = await page.evaluate(() => window.__changeFixture.reviews.length)
    await page.evaluate(() => window.__menuStub.invoke('open-review'))
    assert.deepEqual(await page.evaluate((offset) => window.__changeFixture.reviews.slice(offset), reviewsBefore), [{
      target: { sessionId: SESSION, source: { kind: 'local' } }, params: { path },
    }], path + ': review passes only path, never staged/scope/head')
    assert.deepEqual(await navigationState(page), before, path + ': review navigation does not mutate the Git panel')
  }

  // A folded untracked directory may use the file-row renderer; it is not a
  // regular file. Tree grouping directories are a separate target family.
  const directory = await openMenu(page, 'generated/')
  assert.ok(!directory.actions.some((a) => a.id === SIDEBAR || a.id === 'open-review'), 'isDirectory status never gets either file navigation action')
  // This fixture has no writable settings face; feed the host's applied view
  // instead of testing the config toggle already covered by changes-tree.mjs.
  await page.evaluate(() => window.__menuStub.clear())
  await feedSnapshot(page, { changesView: 'tree' })
  await page.waitForFunction(() => document.querySelector('.gp-changes__viewbtn')?.getAttribute('data-view') === 'tree')
  assert.equal(await page.locator('.gp-changes__viewbtn').getAttribute('data-view'), 'tree', 'switch to the tree projection')
  await page.waitForTimeout(220)
  const treeBefore = await navigationState(page)
  const treeMenu = await openMenu(page, 'src/b.txt')
  assert.deepEqual(treeMenu.actions.map((a) => a.id), [SIDEBAR, 'open-diff', 'open-review', 'stage', 'discard'], 'tree files use the same complete menu')
  assert.deepEqual(await navigationState(page), treeBefore, 'tree right-click preserves selection and slider')
  await page.evaluate(() => window.__menuStub.invoke('open-review'))
  assert.deepEqual(await navigationState(page), treeBefore, 'tree review preserves selection and slider')
  await openMenu(page, 'src/b.txt')
  await page.evaluate((id) => window.__menuStub.invoke(id), SIDEBAR)
  assert.deepEqual(await navigationState(page), treeBefore, 'tree file navigation preserves selection and slider')
  await page.evaluate(() => window.__menuStub.clear())
  await page.locator('.gp-changes__vrow', { has: page.locator('.gp-dir-row') }).first().click({ button: 'right' })
  await page.evaluate(() => window.__menuStub.resolvePending())
  assert.equal(await page.evaluate(() => window.__menuStub.state.last.kind), 'gitPanel.changeDir', 'grouping directory retains its own family')
  assert.deepEqual(await page.evaluate(() => window.__menuStub.state.offered.map((a) => a.id)), ['stage-dir'], 'staged grouping directory retains only its existing subtree action')

  // An open menu observes the retained session's directory, even without a Git
  // refresh. Missing or merely nested directory evidence cannot enable review.
  await openMenu(page, 'src/b.txt')
  await page.evaluate((root) => window.__setSessionWorkingDirectory('sess-changes', root + '/other'), root)
  await page.waitForFunction(() => !window.__menuStub.state.actions.some((a) => a.id === 'open-review' && !a.disabled))
  assert.ok(await page.evaluate((id) => window.__menuStub.state.actions.some((a) => a.id === id), SIDEBAR), 'another session directory does not remove independent file navigation')
  for (const directory of [undefined, root + '/src']) {
    await page.evaluate((value) => window.__setSessionWorkingDirectory('sess-changes', value), directory)
    const menu = await openMenu(page, 'src/b.txt')
    assert.ok(!menu.actions.some((a) => a.id === 'open-review' && !a.disabled), 'missing or subdirectory-only projection is not proof of the Git root')
  }
  await page.evaluate((root) => window.__setSessionWorkingDirectory('sess-changes', root), root)

  await page.evaluate(() => { window.__savedForgeChanges = window.__forgeChanges; window.__forgeChanges = undefined })
  const withoutForge = await openMenu(page, 'src/b.txt')
  assert.deepEqual(withoutForge.actions.map((a) => a.id), [SIDEBAR, 'open-diff', 'stage', 'discard'], 'forge absence leaves file navigation and old Git actions intact')
  await page.evaluate(() => { window.__forgeChanges = window.__savedForgeChanges; window.__changePlatform.missing = true })
  const withoutFile = await openMenu(page, 'src/b.txt')
  assert.deepEqual(withoutFile.actions.map((a) => a.id), ['open-diff', 'open-review', 'stage', 'discard'], 'sidebar-action absence does not remove review or the old Git actions')
  await page.evaluate(() => { window.__forgeChanges = undefined })
  const withoutEither = await openMenu(page, 'src/b.txt')
  assert.deepEqual(withoutEither.actions.map((a) => a.id), ['open-diff', 'stage', 'discard'], 'both optional capabilities absent restore the complete original menu')
  await page.evaluate(() => { window.__forgeChanges = window.__savedForgeChanges; window.__changePlatform.missing = false })

  // Capture root A, then refresh to root B with the same relative file name.
  // A retained click must not reinterpret that name in B (or the browse root).
  await openMenu(page, 'src/b.txt')
  await saveOpenActions(page)
  const beforeSwitch = await navigationCalls(page)
  const newRoot = root + '/linked checkout'
  await feedSnapshot(page, { root: newRoot })
  await page.evaluate(async () => { for (const action of window.__savedChangeActions) await action.run() })
  assert.deepEqual(await navigationCalls(page), beforeSwitch, 'root switch invalidates both already-offered actions before click')
  const invalidated = await page.evaluate(async () => {
    const target = window.__savedChangeTarget
    const lists = await Promise.all(window.__menuStub.contributions.filter((c) => c.target === target.kind)
      .map((c) => c.resolve(target.value, new AbortController().signal)))
    return lists.flat().map((a) => a.id)
  })
  assert.deepEqual(invalidated, [], 'captured root A cannot resolve against the live root B')
  const switchedMenu = await openMenu(page, 'src/b.txt')
  assert.equal(switchedMenu.target.value.checkoutRoot, newRoot, 'a new gesture captures B, not the old checkout')
  assert.ok(!switchedMenu.actions.some((a) => a.id === 'open-review'), 'session still at A cannot review B')
  assert.equal(await page.evaluate(() => window.__changePlatform.asks.at(-1).value.path), newRoot + '/src/b.txt', 'file navigation uses snapshot root B, not the session directory still at A')

  // The async borrowed contribution must revalidate after ready settles. Own
  // Git actions remain available independently while the official face waits.
  await page.evaluate(() => window.__menuStub.clear())
  await feedSnapshot(page, { root })
  await page.evaluate(() => { window.__changePlatform.release = undefined; window.__changePlatform.holdNext = true })
  await fileRow(page, 'src/b.txt').click({ button: 'right' })
  await page.waitForFunction(() => typeof window.__changePlatform.release === 'function')
  const earlyOwn = await page.evaluate(async () => {
    const own = window.__menuStub.contributions.find((c) => c.id === 'git-panel.change')
    return (await own.resolve(window.__menuStub.state.last.value, new AbortController().signal)).map((a) => a.id)
  })
  assert.deepEqual(earlyOwn, ['open-diff', 'open-review', 'stage', 'discard'], 'own actions resolve without waiting on the official file face')
  await feedSnapshot(page, { root: newRoot })
  await page.evaluate(() => window.__changePlatform.release())
  const lateMenu = await page.evaluate(async () => (await window.__menuStub.resolvePending()).map((a) => a.id))
  assert.deepEqual(lateMenu, [], 'async file resolution from A contributes nothing after root B arrives')
  assert.deepEqual(await navigationCalls(page), beforeSwitch, 'async menu resolution itself never opens a file or review')

  // Click starts its own official resolve. Switching during that wait must
  // cancel selection even though the official view id still exists afterwards.
  await page.evaluate(() => window.__menuStub.clear())
  await feedSnapshot(page, { root })
  await openMenu(page, 'src/b.txt')
  await saveOpenActions(page)
  await page.evaluate(() => {
    window.__changePlatform.release = undefined
    window.__changePlatform.holdNext = true
    window.__pendingChangeClick = window.__savedChangeActions.find((a) => a.id === 'open-in-app.file/sidebar').run()
  })
  await page.waitForFunction(() => typeof window.__changePlatform.release === 'function')
  await feedSnapshot(page, { root: newRoot })
  await page.evaluate(async () => { window.__changePlatform.release(); await window.__pendingChangeClick })
  assert.deepEqual(await navigationCalls(page), beforeSwitch, 'root switch during click resolve prevents official select')

  // Row existence and owner lifetime are independent from root equality.
  await feedSnapshot(page, { root })
  await openMenu(page, 'src/b.txt')
  await saveOpenActions(page)
  await feedSnapshot(page, { changes: await page.evaluate(() => window.__changeFixture.snapshot.changes.filter((c) => c.path !== 'src/b.txt')) })
  await page.evaluate(async () => { for (const action of window.__savedChangeActions) await action.run() })
  assert.deepEqual(await navigationCalls(page), beforeSwitch, 'a vanished status row invalidates retained file and review clicks')

  // Transport loss keeps the last good sample (controller.ts publishes it
  // flagged): the rows on screen keep the entries that never needed freshness,
  // while the review entry — which opens a file of a list the platform reads
  // itself — waits for a new sample.
  await page.evaluate(() => { window.__changeFixture.failSnapshot = 'transport' })
  const readsBeforeStale = await page.evaluate(() => window.__changeFixture.snapshotReads)
  await page.locator('.gp-changes__refresh').click()
  await page.waitForFunction((before) => window.__changeFixture.snapshotReads > before
    && [...document.querySelectorAll('.gp-notice__text')].some((node) => (node.textContent ?? '').includes('数据未刷新')), readsBeforeStale)
  const staleMenu = await openMenu(page, 'a.txt')
  assert.deepEqual(staleMenu.actions.map((a) => a.id), [SIDEBAR, 'open-diff', 'stage', 'discard'], 'a stale sample keeps the entries that never depended on freshness')
  assert.ok(!staleMenu.actions.some((a) => a.id === 'open-review'), 'the review entry waits for a fresh sample')
  assert.equal(staleMenu.target.value.checkoutRoot, root, 'the stale sample still names the same checkout')
  // A row the left-click did not open already, so the diff query is new proof.
  await openMenu(page, 'src/staged.txt')
  await page.evaluate(() => window.__menuStub.invoke('open-diff'))
  await page.waitForFunction(() => (document.querySelector('.gp-diff')?.textContent ?? '').includes('src/staged.txt'))
  const runsBeforeStale = await page.evaluate(() => window.__runs.length)
  await openMenu(page, 'a.txt')
  await page.evaluate(() => window.__menuStub.invoke('stage'))
  await page.waitForFunction((before) => window.__runs.length > before, runsBeforeStale)
  await page.evaluate(() => { window.__changeFixture.failSnapshot = undefined })

  await openMenu(page, 'a.txt')
  await saveOpenActions(page)
  await page.evaluate(() => window.__changesReactRoot.unmount())
  await page.evaluate(async () => { for (const action of window.__savedChangeActions) await action.run() })
  assert.deepEqual(await navigationCalls(page), beforeSwitch, 'unmounting the originating owner cancels both retained navigation actions')
  const afterUnmount = await page.evaluate(async () => {
    const target = window.__savedChangeTarget
    return (await Promise.all(window.__menuStub.contributions.filter((c) => c.target === target.kind)
      .map((c) => c.resolve(target.value, new AbortController().signal)))).flat().map((a) => a.id)
  })
  assert.deepEqual(afterUnmount, [], 'unmounted owner contributes no stale menu actions')
}
