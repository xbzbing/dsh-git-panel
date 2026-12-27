/**
 * The Git tab's composer switch (issue #171).
 *
 * The platform composer cannot be unmounted by a view, so the plugin hides the
 * scrollport's `[data-composer-seat]` through a stylesheet when the preference
 * is on. This runner pins the whole seam in a browser:
 *
 * - the preference arrives from the settings mirror (not a session snapshot)
 *   and marks <html> before the panel mounts;
 * - a conversation-mounted panel hides the seat, and the freed space reaches
 *   the panel body through the platform's own measurement — see below;
 * - a blocking composer (approval / question / plan review) keeps the seat
 *   visible — those are the only way to answer a waiting agent;
 * - writing the preference from the config form toggles it live in both
 *   directions, and unmounting the panel (leaving the tab) restores the seat;
 * - a host that predates the field renders no switch;
 * - teardown clears the marker.
 *
 * The harness has no conversation shell, so the fixture reproduces only the
 * facts the rule and the space depend on (dsh 0.2.3-alpha.3):
 * - ConversationContent.tsx renders the seat as a direct child of the
 *   [data-conversation-scroll] body, and its ResizeObserver publishes the
 *   seat's offsetHeight as --dsh-composer-height (0 once display:none);
 * - ConversationRoot.module.css absolutely positions an overlay view's seat,
 *   so the panel is full height in both states;
 * - the space the switch frees is .gp-body's bottom reserve in base.ts
 *   (calc(--dsh-composer-height + 12px)), not the panel's own height.
 *
 * Isolated file:// harness, no dsh server. Requires test/e2e/setup.mjs first.
 */
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const E2E = dirname(fileURLToPath(import.meta.url))
const harness = 'file://' + resolve(E2E, 'harness.html')
const THEME = `body{margin:0;font:13px system-ui,sans-serif;
  --dsw-alias-bg-base:#fff;--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#f7f8fa;
  --dsw-alias-bg-layer-3:#fff;--dsw-alias-bg-module-platform:#e9eaec;
  --dsw-alias-border-l1:#0000000a;--dsw-alias-border-l2:#0000001a;--dsw-alias-border-l3:#00000026;
  --dsw-alias-interactive-bg-hover:#2631480f;--dsw-alias-label-primary:#0f1115;
  --dsw-alias-label-secondary:#61666b;--dsw-alias-label-tertiary:#81858c;
  --dsw-alias-state-business-primary:#4176e6;--dsw-alias-state-error-primary:#ec1313;
  --dsw-alias-state-success-primary:#22c55e;--dsw-alias-state-warn-primary:#f59e0b;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
  /* The conventions the composer-overlay contract fixes (see the header). */
  [data-conversation-scroll]:has([data-conversation-composer-overlay]) > [data-composer-seat]{position:absolute;right:0;bottom:0;left:0}`

const SNAP = {
  root: 'fixture-repo', branch: 'main', head: '44638f7', unborn: false, dirty: false,
  staged: 0, modified: 0, untracked: 0, ahead: 0, behind: 0, hasUpstream: true,
  remote: { name: 'origin', webUrl: 'https://github.com/example/repo', hostKind: 'github' },
  lastCommit: null, changes: [],
  stats: { fileCount: 0, staged: 0, modified: 0, untracked: 0, insertions: 0, deletions: 0, lastChangeAt: null, headCommittedAt: null },
  truncated: false, refreshIntervalMs: 0, showInputPill: true, markerStyle: 'pill', flowEnabled: true,
  suggestEnabled: true, defaultDiffView: 'unified', changesView: 'flat', graphStyle: 'parallel',
  fontDelta: 0, detectCheckouts: true, followSessionCheckout: true, repoLimit: 50,
  filesFollowRepo: false, collapseReposOnPick: false, allowFileEdit: true, compactPackages: true,
  capabilities: { flow: true, flowWorktree: true },
  checkedAt: Date.now(),
}

/**
 * Mount the plugin and drive one conversation tab.
 *
 * @param page - the harness page.
 * @param initial - the mirror's initial `hideComposer` value.
 * @param options.declares - false models a host that predates issue #171.
 * @returns the driver's result, plus browser errors.
 */
async function run(page, initial, { declares = true } = {}) {
  const errors = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message))
  await page.goto(harness)
  await page.addStyleTag({ content: THEME })
  await page.addScriptTag({ path: resolve(E2E, 'mock-rpc.mjs') })
  await page.addScriptTag({ path: resolve(E2E, 'client.js') })
  const out = await page.evaluate(async ({ snap, initial, declares }) => {
    const result = {}
    const { connection } = window.createGitPanelMock(snap)

    // The settings mirror and the write path the plugin detail page uses.
    // A real host folds a write back into the mirror and notifies subscribers;
    // both halves are modelled here so the live toggle is the production path.
    const settings = declares ? { hideComposer: initial, placement: 'all' } : { placement: 'all' }
    const writes = []
    const listeners = new Set()
    const mirror = {
      getSnapshot: () => ({
        status: 'ready',
        view: {
          namespaces: [{
            ns: 'dbGitPanel',
            schema: { dict: declares ? { markerStyle: {}, placement: {}, hideComposer: {} } : { markerStyle: {}, placement: {} } },
            value: { ...settings },
          }],
        },
      }),
      subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      ensure: async () => {},
    }
    const form = {
      getSnapshot: () => ({ status: 'ready', writable: true, revision: 1, value: { ...settings } }),
      subscribe: () => () => {},
      set: async (field, value) => {
        writes.push([field, value])
        settings[field] = value
        for (const listener of listeners) listener()
        return true
      },
    }
    const configForms = { describe: () => mirror, get: () => form }

    const registered = {}
    const cleanups = []
    const ctx = {
      get: (key) => key === 'connection' ? connection : key === 'configForms' ? configForms : undefined,
      effect: (callback) => {
        try {
          const off = callback()
          if (typeof off === 'function') cleanups.push(off)
        } catch { /* ignore */ }
      },
      on: () => () => {},
      inject: (_deps, callback) => callback(ctx),
      slots: {
        inject: (_name, provider) => provider(),
        register: (reg, component) => { registered[reg.name] = { reg, component }; return () => {} },
      },
      locale: { register: () => () => {}, bind: () => (key) => key },
    }

    const raf = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const wait = async () => { await raf(); await raf() }
    // This fixture models the legacy host styles; make the boot release match it.
    window.__DSH_BOOT__ = { rev: 'fixture', release: { version: '0.4.0-alpha.1' }, entries: [], batches: [] }
    const composerVar = (scroll) => getComputedStyle(scroll).getPropertyValue('--dsh-composer-height').trim()
    /** The reserve the switch is supposed to collapse. */
    const bodyPadding = (panel) => panel === null ? null : getComputedStyle(panel.querySelector('.gp-body')).paddingBottom
    const rowOf = (rootEl) => [...rootEl.querySelectorAll('.gp-cfg__row')]
      .find((candidate) => candidate.querySelector('.gp-cfg__text')?.textContent?.trim() === 'cfg.composerToggle')

    /**
     * Build the platform relationship the rule reads and the measurement it
     * depends on: a scrollport whose direct child is a 140px seat, observed the
     * way ConversationContent observes it.
     */
    const makeScroll = (height) => {
      const scroll = document.createElement('div')
      scroll.setAttribute('data-conversation-scroll', '')
      scroll.style.cssText = `position:relative;display:flex;flex-direction:column;height:${height}px;overflow:auto;border:1px solid #999;margin:8px`
      const host = document.createElement('div')
      host.style.cssText = 'flex:1;min-height:0'
      const seat = document.createElement('div')
      seat.setAttribute('data-composer-seat', '')
      seat.style.flex = 'none'
      const setSeat = (content, seatHeight) => {
        seat.style.height = seatHeight + 'px'
        seat.innerHTML = `<span style="display:block;height:100%">${content}</span>`
      }
      setSeat('composer', 140)
      scroll.append(host, seat)
      const observer = new ResizeObserver(() => {
        scroll.style.setProperty('--dsh-composer-height', `${seat.offsetHeight}px`)
      })
      observer.observe(seat)
      document.body.append(scroll)
      return { scroll, host, seat, setSeat, stop: () => observer.disconnect() }
    }

    window.__getLoaded().apply(ctx)
    await wait()
    result.markerAfterApply = document.documentElement.hasAttribute('data-gp-hide-composer')

    // ── a host that predates the field: no switch, no marker ────────────────
    if (!declares) {
      const cfgHost = document.createElement('div')
      document.body.append(cfgHost)
      const cfgRoot = window.ReactDOM.createRoot(cfgHost)
      cfgRoot.render(registered['plugins.bundle.config'].component({ view: 'settings' }))
      await wait()
      result.formRow = rowOf(cfgHost) !== undefined
      result.formWrites = writes.filter(([field]) => field === 'hideComposer').length
      cfgRoot.unmount()
      for (const offFn of cleanups.splice(0)) { try { offFn() } catch { /* ignore */ } }
      return result
    }

    if (initial === false) {
      const off = makeScroll(420)
      const root = window.ReactDOM.createRoot(off.host)
      root.render(registered['conversation.view'].component({ sessionId: 'sess-off' }))
      await wait()
      const panel = off.host.querySelector('.gp-panel')
      result.panelMounted = panel !== null
      result.offSeat = getComputedStyle(off.seat).display
      result.offVar = composerVar(off.scroll)
      result.offPadding = bodyPadding(panel)
      root.unmount()
      off.stop()
      await wait()
      for (const offFn of cleanups.splice(0)) { try { offFn() } catch { /* ignore */ } }
      result.markerAfterTeardown = document.documentElement.hasAttribute('data-gp-hide-composer')
      return result
    }

    const { scroll, host, seat, setSeat, stop } = makeScroll(420)
    const root = window.ReactDOM.createRoot(host)
    const view = registered['conversation.view']
    root.render(view.component({ sessionId: 'sess-hide' }))
    await wait()
    const panel = host.querySelector('.gp-panel')
    result.panelMounted = panel !== null
    result.panelHost = panel === null ? null : panel.getAttribute('data-gp-host')
    result.seatWhenOn = getComputedStyle(seat).display
    result.seatHeightWhenOn = Math.round(seat.getBoundingClientRect().height)
    result.varWhenOn = composerVar(scroll)
    result.paddingWhenOn = bodyPadding(panel)

    // A blocking composer is the only way to answer a waiting agent.
    const blocking = async (html, seatHeight) => {
      setSeat(html, seatHeight)
      await wait()
      return {
        display: getComputedStyle(seat).display,
        var: composerVar(scroll),
        padding: bodyPadding(panel),
      }
    }
    result.approval = await blocking('<div data-approval-key="a1">approval</div>', 120)
    result.question = await blocking('<div data-question-key="q1">question</div>', 100)
    result.planReview = await blocking('<div data-plan-review-key="p1">plan review</div>', 80)
    setSeat('composer', 140)
    await wait()
    result.afterBlockers = {
      display: getComputedStyle(seat).display,
      var: composerVar(scroll),
      padding: bodyPadding(panel),
    }

    // Only the scrollport's direct seat counts: a composer nested in a card
    // must survive (the `>` in the rule).
    const card = document.createElement('div')
    card.className = 'card'
    const nestedSeat = document.createElement('div')
    nestedSeat.setAttribute('data-composer-seat', '')
    card.append(nestedSeat)
    scroll.append(card)
    await wait()
    result.nestedSeat = getComputedStyle(nestedSeat).display

    // The detail page's write path: the mirror folds it back and the watcher
    // applies it without remounting anything.
    await form.set('hideComposer', false)
    await wait()
    result.markerOff = document.documentElement.hasAttribute('data-gp-hide-composer')
    result.seatWhenOff = getComputedStyle(seat).display
    result.paddingWhenOff = bodyPadding(panel)
    await form.set('hideComposer', true)
    await wait()
    result.markerBack = document.documentElement.hasAttribute('data-gp-hide-composer')
    result.seatWhenBack = getComputedStyle(seat).display
    result.paddingWhenBack = bodyPadding(panel)

    // The detail-page row appears only where the host declares the field, and
    // its switch writes the same field the watcher follows.
    const cfgHost = document.createElement('div')
    document.body.append(cfgHost)
    const cfgRoot = window.ReactDOM.createRoot(cfgHost)
    cfgRoot.render(registered['plugins.bundle.config'].component({ view: 'settings' }))
    await wait()
    const row = rowOf(cfgHost)
    const box = row?.querySelector('input[role="switch"]')
    result.formRow = row !== undefined
    result.formChecked = box?.checked
    result.formTitle = row?.closest('.gp-cfg__field')?.querySelector('.gp-cfg__title')?.textContent
    box?.click()
    await wait()
    result.formCheckedAfter = box?.checked
    result.formWrite = writes.filter(([field]) => field === 'hideComposer').at(-1)?.[1]
    result.markerAfterFormWrite = document.documentElement.hasAttribute('data-gp-hide-composer')
    result.seatAfterFormWrite = getComputedStyle(seat).display
    result.paddingAfterFormWrite = bodyPadding(panel)
    cfgRoot.unmount()
    // Put the preference back on so teardown has something to clear.
    await form.set('hideComposer', true)
    await wait()
    result.markerBeforeTeardown = document.documentElement.hasAttribute('data-gp-hide-composer')

    // Leaving the tab unmounts the panel; the seat must come back even though
    // the document marker stays on (the CSS reads both conditions).
    root.unmount()
    await wait()
    result.seatAfterUnmount = getComputedStyle(seat).display
    result.varAfterUnmount = composerVar(scroll)

    // The right sidebar mounts the same panel with data-gp-host="sidebar" and
    // sits outside the conversation scrollport in production; even inside one,
    // it must not hide the seat.
    const side = makeScroll(200)
    const sidePanel = document.createElement('div')
    sidePanel.className = 'gp-panel'
    sidePanel.setAttribute('data-gp-host', 'sidebar')
    sidePanel.style.height = '100%'
    side.host.append(sidePanel)
    await wait()
    result.sidebarSeat = getComputedStyle(side.seat).display
    side.stop()

    for (const offFn of cleanups.splice(0)) { try { offFn() } catch { /* ignore */ } }
    result.markerAfterTeardown = document.documentElement.hasAttribute('data-gp-hide-composer')
    stop()
    return result
  }, { snap: SNAP, initial, declares })
  return { ...out, errors }
}

const browser = await chromium.launch()
try {
  // ── on: the panel hides the seat and the body reserve collapses ───────────
  const on = await run(await browser.newPage({ viewport: { width: 1100, height: 900 } }), true)
  assert.deepEqual(on.errors, [], 'no browser runtime errors while the preference is on')
  assert.equal(on.markerAfterApply, true, 'the mirror value marks <html> before any panel exists')
  assert.equal(on.panelMounted, true, 'the conversation view rendered')
  assert.equal(on.panelHost, 'conversation', 'the panel reports its mount surface')
  assert.equal(on.seatWhenOn, 'none', 'the composer seat is hidden on the Git tab')
  assert.equal(on.seatHeightWhenOn, 0, 'a hidden seat occupies no height')
  assert.equal(on.varWhenOn, '0px', 'the platform measures the hidden seat as zero')
  assert.equal(on.paddingWhenOn, '12px', 'the panel body drops its composer reserve')
  for (const [name, state] of [['approval', on.approval], ['question', on.question], ['plan review', on.planReview]]) {
    assert.notEqual(state.display, 'none', `${name} keeps the composer seat visible`)
    assert.notEqual(state.padding, '12px', `${name} restores the composer reserve`)
  }
  assert.equal(on.approval.var, '120px', 'the reserve follows the approval card height')
  assert.equal(on.question.padding, '112px', 'the reserve follows the question card height')
  assert.equal(on.planReview.padding, '92px', 'the reserve follows the plan review height')
  assert.equal(on.afterBlockers.display, 'none', 'the seat hides again once the blocker is gone')
  assert.equal(on.afterBlockers.var, '0px', 'the measurement returns to zero after the blocker')
  assert.equal(on.afterBlockers.padding, '12px', 'the reserve collapses again after the blocker')
  assert.notEqual(on.nestedSeat, 'none', 'a composer nested in a card is not the scrollport seat')
  assert.equal(on.markerOff, false, 'writing false removes the document marker')
  assert.notEqual(on.seatWhenOff, 'none', 'the seat returns with the preference off')
  assert.equal(on.paddingWhenOff, '152px', 'the body reserve returns with the preference off')
  assert.equal(on.markerBack, true, 'writing true puts the marker back')
  assert.equal(on.seatWhenBack, 'none', 'the seat hides again with the preference on')
  assert.equal(on.paddingWhenBack, '12px', 'the body reserve collapses again with the preference on')
  assert.equal(on.formRow, true, 'the detail page offers the row when the host declares the field')
  assert.equal(on.formTitle, 'cfg.composerTitle', 'the row sits under its own field title')
  assert.equal(on.formChecked, true, 'the switch reflects the mirrored value')
  assert.equal(on.formWrite, false, 'clicking the switch writes hideComposer: false')
  assert.equal(on.formCheckedAfter, false, 'the switch follows the write back through the form')
  assert.equal(on.markerAfterFormWrite, false, 'the form write reaches the document marker live')
  assert.notEqual(on.seatAfterFormWrite, 'none', 'the seat returns as soon as the form write lands')
  assert.equal(on.paddingAfterFormWrite, '152px', 'the reserve returns as soon as the form write lands')
  assert.equal(on.markerBeforeTeardown, true, 'the marker is on again before teardown')
  assert.notEqual(on.seatAfterUnmount, 'none', 'leaving the Git tab restores the composer')
  assert.equal(on.varAfterUnmount, '140px', 'the platform measures the restored seat again')
  assert.notEqual(on.sidebarSeat, 'none', 'the sidebar mount never hides the conversation composer')
  assert.equal(on.markerAfterTeardown, false, 'teardown clears the document marker')

  // ── off: nothing changes for profiles that never opted in ─────────────────
  const off = await run(await browser.newPage({ viewport: { width: 1100, height: 900 } }), false)
  assert.deepEqual(off.errors, [], 'no browser runtime errors with the default off')
  assert.equal(off.markerAfterApply, false, 'the default writes no marker')
  assert.equal(off.panelMounted, true, 'the conversation view still renders')
  assert.notEqual(off.offSeat, 'none', 'the composer stays visible by default')
  assert.equal(off.offVar, '140px', 'the platform still measures the visible seat')
  assert.equal(off.offPadding, '152px', 'the panel keeps its composer reserve by default')
  assert.equal(off.markerAfterTeardown, false, 'a profile that never opted in has nothing to clear')

  // ── old host: the field is absent, so the row is absent ───────────────────
  const old = await run(await browser.newPage({ viewport: { width: 1100, height: 900 } }), true, { declares: false })
  assert.deepEqual(old.errors, [], 'no browser runtime errors on a host without the field')
  assert.equal(old.markerAfterApply, false, 'an absent field leaves the composer alone')
  assert.equal(old.formRow, false, 'a host that predates #171 renders no switch')
  assert.equal(old.formWrites, 0, 'and nothing tries to write the field')

  console.log('composer hide: PASS', JSON.stringify({
    on: { ...on, errors: undefined },
    off: { ...off, errors: undefined },
    old: { ...old, errors: undefined },
  }))
} finally {
  await browser.close()
}
