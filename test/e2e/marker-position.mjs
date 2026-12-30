/**
 * The composer marker's position and content preferences (issue #222).
 *
 * The marker's two homes are independent platform slots: the composer toolbar
 * (`conversation.input.left`) and the row above the input card
 * (`conversation.input.dock`). The client gate subscribes to one shared
 * preference store, so only the active surface mounts a marker. This runner
 * pins:
 *
 * - `markerPosition: 'above'` moves the single marker out of the toolbar row
 *   into the dock, and changing the preference live moves it back without
 *   leaving a second marker behind;
 * - the above-row is a quiet secondary line (transparent trigger, no border,
 *   radius-sm, 12px proportional text, soft hover), not a capsule, and shows
 *   the status as a small dot;
 * - `markerContent: 'branch'` removes the repository name and the parentheses
 *   from a primary checkout while keeping the branch's status colour and the
 *   full accessible name; linked worktrees keep their `(worktree)` suffix and
 *   branch-only stays the same as full for them;
 * - the settings form exposes both rows on a host that declares them, writes
 *   the chosen values, and the live marker follows those writes.
 */
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const E2E = dirname(fileURLToPath(import.meta.url))
const harness = 'file://' + resolve(E2E, 'harness.html')

const THEME = `:root{--dsh-composer-side-clearance:16px;--dsh-composer-card-max-width:700px;--dsw-radius-sm:8px;
  --dsw-alias-bg-base:#fff;--dsw-alias-bg-layer-1:#fff;--dsw-alias-border-l2:#0000001a;
  --dsw-alias-interactive-bg-hover:#2631480f;--dsw-alias-label-primary:#0f1115;
  --dsw-alias-label-secondary:#61666b;--dsw-alias-label-tertiary:#81858c;
  --dsw-alias-state-business-primary:#4176e6;--dsw-alias-state-success-primary:#22c55e;
  --dsw-alias-state-warn-primary:#f59e0b;background:#fff;color:var(--dsw-alias-label-primary)}
  body{margin:0;font-family:"Fixture Sans",sans-serif}
  #composer-stack{display:flex;flex-direction:column;gap:6px;width:700px;margin:16px}
  #dock,#left{min-width:0}
  #input-root{box-sizing:border-box;width:100%;padding:0 var(--dsh-composer-side-clearance)}
  #toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;max-width:var(--dsh-composer-card-max-width);margin:0 auto;height:44px;box-sizing:border-box;padding:0 8px;border:1px solid #0000001a;border-radius:16px}
  #model{flex:none;color:var(--dsw-alias-label-secondary);font-size:13px}`

const BASE = {
  root: '/mock/fixture-repo', branch: 'main', checkoutRole: 'main', head: 'de54fc0', unborn: false, dirty: false,
  staged: 0, modified: 0, untracked: 0, ahead: 0, behind: 0, hasUpstream: true,
  remote: null, lastCommit: null, changes: [],
  stats: { fileCount: 0, staged: 0, modified: 0, untracked: 0, insertions: 0, deletions: 0, lastChangeAt: null, headCommittedAt: null },
  truncated: false, refreshIntervalMs: 0, showInputPill: true, markerStyle: 'pill',
  defaultDiffView: 'unified', checkedAt: Date.now(),
}

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  const errors = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message))
  await page.goto(harness)
  await page.addStyleTag({ content: THEME })
  await page.addScriptTag({ path: resolve(E2E, 'client.js') })

  const out = await page.evaluate(async (base) => {
    const result = {}
    const entry = window.__getLoaded()
    const ReactDOM = window.ReactDOM
    const registered = {}
    const cleanups = []
    const writes = []
    const settings = { markerStyle: 'pill', markerPosition: 'inline', markerContent: 'full', placement: 'all' }
    const mirrorListeners = new Set()
    const mirror = {
      getSnapshot: () => ({
        status: 'ready',
        view: {
          namespaces: [{
            ns: 'dbGitPanel',
            schema: { dict: { markerStyle: {}, markerPosition: {}, markerContent: {}, placement: {} } },
            value: settings,
          }],
        },
      }),
      subscribe: (listener) => { mirrorListeners.add(listener); return () => { mirrorListeners.delete(listener) } },
      ensure: async () => {},
    }
    const form = {
      getSnapshot: () => ({ status: 'ready', writable: true, revision: 1, value: { ...settings } }),
      subscribe: () => () => {},
      set: async (field, value) => {
        writes.push([field, value])
        settings[field] = value
        for (const listener of [...mirrorListeners]) listener()
        return true
      },
    }
    const configForms = { describe: () => mirror, get: () => form }
    let currentSnap = base
    let snapshotError = null
    const snap = () => ({ ...currentSnap, checkedAt: Date.now() })
    const connection = {
      rpc: {
        call: async (_channel, endpoint) => endpoint === 'dbGitPanel/snapshot'
          ? snapshotError !== null
            ? { ok: true, value: { ok: false, error: snapshotError } }
            : { ok: true, value: { ok: true, value: snap() } }
          : { ok: true, value: { ok: true, value: { kind: 'branches', current: 'main', defaultBranch: null, local: [], remote: [] } } },
      },
    }
    const ctx = {
      get: (k) => (k === 'connection' ? connection : k === 'configForms' ? configForms
        : k === 'sidebarRightTabs' ? { register: () => () => {} }
          : k === 'sidebarRight' ? { openTab: () => {} } : undefined),
      effect: (cb) => { try { const off = cb(); if (typeof off === 'function') cleanups.push(off) } catch { /* ignore */ } },
      on: () => () => {},
      inject: (_d, cb) => cb(ctx),
      slots: {
        inject: (_name, provider) => provider(),
        register: (reg, component) => {
          const key = reg.key === undefined ? reg.name : `${reg.name}::${reg.key}`
          registered[key] = component
          return () => { delete registered[key] }
        },
      },
      locale: { register: () => () => {}, bind: () => (key) => key },
    }

    const stack = document.createElement('div')
    stack.id = 'composer-stack'
    stack.innerHTML = '<div id="dock"></div><div id="input-root"><div id="toolbar"><div id="left"></div><div id="model">FixtureModel</div></div></div>'
    document.body.append(stack)
    const left = document.getElementById('left')
    const dock = document.getElementById('dock')
    const settle = async (ms = 220) => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      await new Promise((r) => setTimeout(r, ms))
    }

    entry.apply(ctx)
    const props = { sessionId: 's1' }
    ReactDOM.createRoot(left).render(registered['conversation.input.left'](props))
    ReactDOM.createRoot(dock).render(registered['conversation.input.dock'](props))
    await settle(300)

    const change = async (field, value) => { await form.set(field, value); await settle() }
    const q = (selector) => document.querySelector(selector)

    result.initial = {
      leftPill: q('#left .gp-pill') !== null,
      dockEmpty: dock.children.length === 0,
    }

    await change('markerPosition', 'above')
    const above = q('#dock .gp-marker')
    const aboveLine = q('#dock .gp-marker-line__inner')
    const aboveStyle = getComputedStyle(above)
    result.above = {
      leftButtons: left.querySelectorAll('button').length,
      leftPill: q('#left .gp-pill') !== null,
      dockPills: dock.querySelectorAll('.gp-pill').length,
      markers: document.querySelectorAll('.gp-marker').length,
      buttonTag: above.tagName,
      buttonType: above.type,
      isCapsuleClass: above.classList.contains('gp-pill'),
      hasLine: aboveLine !== null,
      wrapperWidth: Math.round(aboveLine.getBoundingClientRect().width),
      outerWidth: Math.round(q('#dock .gp-marker-line').getBoundingClientRect().width),
      cardWidth: Math.round(q('#toolbar').getBoundingClientRect().width),
      stackWidth: Math.round(stack.getBoundingClientRect().width),
      aria: above.getAttribute('aria-label'),
      head: q('#dock .gp-marker__head')?.textContent ?? null,
      suffix: q('#dock .gp-marker__suffix')?.textContent ?? null,
      glyph: q('#dock .gp-marker__ic')?.getAttribute('data-glyph') ?? null,
      dotColor: getComputedStyle(q('#dock .gp-marker__dot')).backgroundColor,
      style: {
        borderTopWidth: aboveStyle.borderTopWidth,
        backgroundColor: aboveStyle.backgroundColor,
        borderRadius: aboveStyle.borderTopLeftRadius,
        padding: aboveStyle.padding,
        fontSize: aboveStyle.fontSize,
        lineHeight: aboveStyle.lineHeight,
        fontWeight: aboveStyle.fontWeight,
        color: aboveStyle.color,
        fontFamily: aboveStyle.fontFamily,
      },
      boxHeight: Math.round(above.getBoundingClientRect().height),
    }
    // The same composer stack under the normal and embedded variable sets:
    // the marker row must equal the input card width in both (the embedded
    // card max-width percentage resolves against InputBar's content box).
    const measure = () => ({
      card: Math.round(q('#toolbar').getBoundingClientRect().width),
      marker: Math.round(q('#dock .gp-marker-line__inner').getBoundingClientRect().width),
      outer: Math.round(q('#dock .gp-marker-line').getBoundingClientRect().width),
    })
    result.widths = {}
    for (const [label, clearance, cardMax, widths] of [
      ['normal', '16px', '700px', [700, 500, 900]],
      ['embedded', '8px', 'min(calc(100% - 16px), 912px)', [700, 500, 900]],
    ]) {
      stack.style.setProperty('--dsh-composer-side-clearance', clearance)
      stack.style.setProperty('--dsh-composer-card-max-width', cardMax)
      result.widths[label] = widths.map((width) => {
        stack.style.width = `${width}px`
        return { width, ...measure() }
      })
    }
    stack.style.width = ''
    stack.style.removeProperty('--dsh-composer-side-clearance')
    stack.style.removeProperty('--dsh-composer-card-max-width')

    await change('markerContent', 'branch')
    result.aboveBranch = {
      head: q('#dock .gp-marker__head')?.textContent ?? null,
      suffix: q('#dock .gp-marker__suffix')?.textContent ?? null,
      aria: q('#dock .gp-marker')?.getAttribute('aria-label') ?? null,
    }

    await change('markerPosition', 'inline')
    const inlineBranch = q('#left .gp-pill')
    result.inlineBranch = {
      pill: inlineBranch !== null,
      repo: q('#left .gp-pill__repo') !== null,
      solo: q('#left .gp-pill__git--solo')?.textContent ?? null,
      aria: inlineBranch?.getAttribute('aria-label') ?? null,
      color: getComputedStyle(q('#left .gp-pill__git--solo')).color,
      border: getComputedStyle(inlineBranch).borderTopWidth,
      dockMarkers: dock.querySelectorAll('.gp-marker').length,
    }

    await change('markerContent', 'full')
    result.inlineFull = {
      repo: q('#left .gp-pill__repo')?.textContent ?? null,
      git: q('#left .gp-pill__git')?.textContent ?? null,
    }

    // The above row ignores every appearance except off: color/plain must not
    // add the text classes or the status hues' capsule chrome, and off hides
    // it. `markerStyle` rides the snapshot, so each appearance gets its own
    // session snapshot; the mirror only carries the position/content pair.
    await change('markerPosition', 'above')
    result.aboveStyles = {}
    for (const style of ['pill', 'color', 'plain', 'off']) {
      currentSnap = { ...base, markerStyle: style }
      const host = document.createElement('div')
      host.style.cssText = 'display:flex;flex-direction:column;gap:6px;width:700px;margin:16px'
      const dockHost = document.createElement('div')
      host.append(dockHost)
      document.body.append(host)
      const root = ReactDOM.createRoot(dockHost)
      root.render(registered['conversation.input.dock']({ sessionId: `s-style-${style}` }))
      await settle(300)
      const styled = host.querySelector('.gp-marker')
      result.aboveStyles[style] = {
        marker: styled !== null,
        pillClass: styled?.classList.contains('gp-pill') ?? false,
        textClass: styled?.classList.contains('gp-pill--text') ?? false,
        colorClass: styled?.classList.contains('gp-pill--color') ?? false,
        background: styled !== null ? getComputedStyle(styled).backgroundColor : null,
        border: styled !== null ? getComputedStyle(styled).borderTopWidth : null,
        radius: styled !== null ? getComputedStyle(styled).borderTopLeftRadius : null,
        color: styled !== null ? getComputedStyle(styled).color : null,
        pillAnywhere: host.querySelector('.gp-pill') !== null,
      }
      root.unmount()
      host.remove()
      currentSnap = base
    }

    window.__mp = {
      registered, settings, form, mirror, writes, left, dock, settle,
      setSnap: (next) => { currentSnap = { ...base, ...next } },
      setSnapshotError: (error) => { snapshotError = error },
    }
    return result
  }, BASE)

  assert.deepEqual(out.initial, { leftPill: true, dockEmpty: true }, 'the default keeps the capsule in the input bar')
  assert.deepEqual({
    leftButtons: out.above.leftButtons,
    leftPill: out.above.leftPill,
    dockPills: out.above.dockPills,
    markers: out.above.markers,
  }, { leftButtons: 0, leftPill: false, dockPills: 0, markers: 1 }, 'above renders one marker in the dock and none in the toolbar')
  assert.equal(out.above.buttonTag, 'BUTTON', 'the above marker stays a real control')
  assert.equal(out.above.buttonType, 'button', 'the above marker keeps its button type')
  assert.equal(out.above.isCapsuleClass, false, 'the above marker is not the capsule class')
  assert.equal(out.above.hasLine, true, 'the above marker owns the row wrapper')
  assert.deepEqual({
    stack: out.above.stackWidth,
    outer: out.above.outerWidth,
    inner: out.above.wrapperWidth,
    card: out.above.cardWidth,
  }, { stack: 700, outer: 700, inner: 668, card: 668 }, 'the row is full width, its inner box aligns to the input card')
  for (const [label, expected] of [
    ['normal', [668, 468, 700]],
    ['embedded', [668, 468, 868]],
  ]) {
    const rows = out.widths[label]
    assert.deepEqual(rows.map((r) => r.card), expected, `${label}: the input card width per stack width`)
    for (const row of rows) {
      assert.equal(row.marker, row.card, `${label} ${row.width}px: the marker inner row equals the card width`)
      assert.equal(row.outer, row.width, `${label} ${row.width}px: the marker outer row spans the stack`)
    }
  }
  assert.equal(out.above.aria, 'fixture-repo (main)', 'the above marker keeps the full accessible name')
  assert.equal(out.above.head, 'fixture-repo', 'the above marker names the repository first')
  assert.equal(out.above.suffix, '(main)', 'the above marker shows the branch group')
  assert.equal(out.above.glyph, 'branch', 'the above marker opens on the branch glyph')
  assert.equal(out.above.dotColor, 'rgb(34, 197, 94)', 'the above marker shows synced status as the green dot')
  assert.deepEqual(out.above.style, {
    borderTopWidth: '0px',
    backgroundColor: 'rgba(0, 0, 0, 0)',
    borderRadius: '8px',
    padding: '1px 8px',
    fontSize: '12px',
    lineHeight: '20px',
    fontWeight: '400',
    color: 'rgb(129, 133, 140)',
    fontFamily: '"Fixture Sans", sans-serif',
  }, 'above follows the platform secondary-strip style rather than the capsule')
  assert.equal(out.above.boxHeight, 22, 'above uses the secondary strip’s 20px line box plus its 1px top/bottom inset')
  assert.deepEqual(out.aboveBranch, {
    head: 'main', suffix: null, aria: 'fixture-repo (main)',
  }, 'branch-only above drops the repository visibly but keeps the accessible name')
  assert.deepEqual({
    pill: out.inlineBranch.pill, repo: out.inlineBranch.repo, solo: out.inlineBranch.solo,
    aria: out.inlineBranch.aria, border: out.inlineBranch.border, dockMarkers: out.inlineBranch.dockMarkers,
  }, {
    pill: true, repo: false, solo: 'main', aria: 'fixture-repo (main)', border: '1px', dockMarkers: 0,
  }, 'branch-only inline keeps one capsule without the repo span and its parentheses')
  assert.equal(out.inlineBranch.color, 'rgb(34, 197, 94)', 'the solo branch keeps the synced branch colour')
  assert.deepEqual(out.inlineFull, { repo: 'fixture-repo', git: '(main)' }, 'full mode restores both halves')
  for (const style of ['pill', 'color', 'plain']) {
    assert.deepEqual(out.aboveStyles[style], {
      marker: true, pillClass: false, textClass: false, colorClass: false,
      background: 'rgba(0, 0, 0, 0)', border: '0px', radius: '8px', color: 'rgb(129, 133, 140)',
      pillAnywhere: false,
    }, `above ignores the ${style} appearance and keeps its secondary style`)
  }
  assert.deepEqual(out.aboveStyles.off, {
    marker: false, pillClass: false, textClass: false, colorClass: false,
    background: null, border: null, radius: null, color: null, pillAnywhere: false,
  }, 'off hides the above marker')

  // Hover paints the platform's soft hover fill, and only for hover-capable
  // pointers (the media query is the same one the platform chips use).
  await page.hover('.gp-marker')
  const hovered = await page.evaluate(() => {
    const el = document.querySelector('.gp-marker')
    return {
      hovered: el.matches(':hover'),
      background: getComputedStyle(el).backgroundColor,
      color: getComputedStyle(el).color,
      head: getComputedStyle(el.querySelector('.gp-marker__head')).color,
      suffix: getComputedStyle(el.querySelector('.gp-marker__suffix')).color,
      icon: getComputedStyle(el.querySelector('.gp-marker__ic')).color,
    }
  })
  assert.equal(hovered.hovered, true, 'the above marker is hoverable')
  assert.notEqual(hovered.background, 'rgba(0, 0, 0, 0)', 'the above marker paints the soft hover fill')
  assert.equal(hovered.color, 'rgb(97, 102, 107)', 'hover lifts the button text to label-secondary, like the platform trigger')
  assert.equal(hovered.head, 'rgb(97, 102, 107)', 'hover lifts the main text (head)')
  assert.equal(hovered.suffix, 'rgb(129, 133, 140)', 'the branch suffix stays tertiary on hover')
  assert.equal(hovered.icon, 'rgb(129, 133, 140)', 'the icon stays tertiary on hover, like the platform trigger')

  // ── settings form: both new rows appear only on a host that declares them ─
  const formOut = await page.evaluate(async () => {
    const mp = window.__mp
    await mp.form.set('markerPosition', 'inline')
    await mp.settle()
    const writeStart = mp.writes.length
    const ReactDOM = window.ReactDOM
    const host = document.createElement('div')
    host.id = 'cfg'
    document.body.append(host)
    const key = Object.keys(mp.registered).find((k) => k.startsWith('plugins.bundle.config'))
    ReactDOM.createRoot(host).render(mp.registered[key]({ t: (k) => k }))
    await mp.settle(350)
    const fieldOf = (title) => [...host.querySelectorAll('.gp-cfg__title')].find((el) => el.textContent === title)?.closest('.gp-cfg__field') ?? null
    const read = (title) => {
      const field = fieldOf(title)
      if (field === null) return null
      return {
        buttons: [...field.querySelectorAll('.gp-seg__btn')].map((el) => el.textContent),
        pressed: [...field.querySelectorAll('.gp-seg__btn')].filter((el) => el.getAttribute('aria-pressed') === 'true').map((el) => el.textContent),
        hint: field.querySelector('.gp-cfg__hint')?.textContent ?? null,
      }
    }
    const result = {
      position: read('cfg.markerPositionTitle'),
      content: read('cfg.markerContentTitle'),
    }
    const click = (title, label) => {
      const field = fieldOf(title)
      const button = [...(field?.querySelectorAll('.gp-seg__btn') ?? [])].find((el) => el.textContent === label)
      button?.click()
    }
    click('cfg.markerPositionTitle', 'cfg.markerPositionAbove')
    await mp.settle()
    click('cfg.markerContentTitle', 'cfg.markerContentBranch')
    await mp.settle()
    result.writes = mp.writes.slice(writeStart).filter(([field]) => field === 'markerPosition' || field === 'markerContent')
    result.live = {
      settings: { ...mp.settings },
      markerInDock: mp.dock.querySelector('.gp-marker') !== null,
      dockHead: mp.dock.querySelector('.gp-marker__head')?.textContent ?? null,
    }
    return result
  })

  assert.deepEqual(formOut.position, {
    buttons: ['cfg.markerPositionInline', 'cfg.markerPositionAbove'],
    pressed: ['cfg.markerPositionInline'],
    hint: 'cfg.markerPositionHint',
  }, 'the position row offers the two positions and selects the mirrored value')
  assert.deepEqual(formOut.content, {
    buttons: ['cfg.markerContentFull', 'cfg.markerContentBranch'],
    pressed: ['cfg.markerContentFull'],
    hint: 'cfg.markerContentHint',
  }, 'the content row offers the two content modes and selects the mirrored value')
  assert.deepEqual(formOut.writes, [
    ['markerPosition', 'above'],
    ['markerContent', 'branch'],
  ], 'picking each option writes its own config field')
  assert.deepEqual(formOut.live, {
    settings: { markerStyle: 'pill', markerPosition: 'above', markerContent: 'branch', placement: 'all' },
    markerInDock: true,
    dockHead: 'main',
  }, 'the settings writes reach the live marker and the branch-only above label')

  // Linked worktrees keep the kind suffix at any width: above renders it fixed
  // (flex:none), the branch name takes the ellipsis, and the row never
  // collapses to the toolbar's status-dot mode.
  const linkedOut = await page.evaluate(async () => {
    const mp = window.__mp
    mp.setSnap({
      root: '/mock/main/.agents/worktrees/feat/very-long-linked-branch-name',
      branch: 'feat/very-long-linked-branch-name',
      checkoutRole: 'linked',
    })
    const stack = document.createElement('div')
    stack.id = 'linked-stack'
    stack.style.cssText = 'display:flex;flex-direction:column;gap:6px;width:240px;margin:16px'
    stack.innerHTML = '<div id="linked-dock"></div>'
    document.body.append(stack)
    const root = window.ReactDOM.createRoot(document.getElementById('linked-dock'))
    root.render(mp.registered['conversation.input.dock']({ sessionId: 's-linked' }))
    await mp.settle(350)
    const marker = stack.querySelector('.gp-marker')
    const head = stack.querySelector('.gp-marker__head')
    const suffix = stack.querySelector('.gp-marker__suffix')
    const suffixText = stack.querySelector('.gp-marker__suffix-text')
    return {
      head: head?.textContent ?? null,
      suffix: suffix?.textContent ?? null,
      // The ellipsis lives on the inner text span; the outer group must stay
      // flex:none or a dropped fixed class would still pass this test.
      suffixTruncated: suffixText !== null ? suffixText.scrollWidth > suffixText.clientWidth + 1 : true,
      suffixWidth: suffixText !== null ? Math.round(suffixText.getBoundingClientRect().width) : 0,
      groupFlexShrink: suffix !== null ? getComputedStyle(suffix).flexShrink : null,
      headTruncated: head !== null ? head.scrollWidth > head.clientWidth + 1 : false,
      aria: marker?.getAttribute('aria-label') ?? null,
      compactClass: marker?.classList.contains('gp-pill--compact') ?? false,
      markerHeight: marker !== null ? Math.round(marker.getBoundingClientRect().height) : 0,
      markers: stack.querySelectorAll('.gp-marker').length,
    }
  })
  assert.equal(linkedOut.head, 'feat/very-long-linked-branch-name', 'a linked worktree above names it by its branch')
  // This harness binds `t()` to the raw key; the shipped dictionary maps
  // `pill.worktree` to “worktree”.
  assert.equal(linkedOut.suffix, '(pill.worktree)', 'a linked worktree keeps its kind suffix above')
  assert.equal(linkedOut.suffixTruncated, false, 'the kind suffix is never truncated in a narrow above row')
  assert.ok(linkedOut.suffixWidth > 0, 'the kind suffix has a real laid-out width')
  assert.equal(linkedOut.groupFlexShrink, '0', 'the kind suffix group is fixed and cannot shrink')
  assert.equal(linkedOut.headTruncated, true, 'the branch name takes the ellipsis instead')
  assert.equal(linkedOut.aria, 'feat/very-long-linked-branch-name (pill.worktree)', 'the accessible name keeps both halves')
  assert.equal(linkedOut.compactClass, false, 'the above row never collapses to the toolbar status dot')
  assert.equal(linkedOut.markerHeight, 22, 'the above row keeps its quiet 22px height at narrow width')
  assert.equal(linkedOut.markers, 1, 'the narrow linked mount renders one marker')

  // Primary checkout, full content, long branch at narrow width: the branch
  // group keeps its parentheses and floor like the inline pill, and the branch
  // text takes the ellipsis inside them.
  const primaryNarrow = await page.evaluate(async () => {
    const mp = window.__mp
    await mp.form.set('markerContent', 'full')
    await mp.settle()
    mp.setSnap({ root: '/mock/fixture-repo', branch: 'feat/very-long-primary-branch-name', checkoutRole: 'main' })
    const host = document.createElement('div')
    host.style.cssText = 'width:240px;margin:16px'
    const dockHost = document.createElement('div')
    host.append(dockHost)
    document.body.append(host)
    const root = window.ReactDOM.createRoot(dockHost)
    root.render(mp.registered['conversation.input.dock']({ sessionId: 's-primary-narrow' }))
    await mp.settle(350)
    const group = host.querySelector('.gp-marker__suffix')
    const text = host.querySelector('.gp-marker__suffix-text')
    const textContent = text?.textContent ?? null
    const head = host.querySelector('.gp-marker__head')
    const out = {
      head: head?.textContent ?? null,
      group: group?.textContent ?? null,
      startsWithParen: group?.textContent?.startsWith('(') ?? false,
      endsWithParen: group?.textContent?.endsWith(')') ?? false,
      groupOverflow: group !== null ? group.scrollWidth > group.clientWidth + 1 : true,
      textTruncated: text !== null ? text.scrollWidth > text.clientWidth + 1 : false,
      textContent,
      minWidth: group?.style.minWidth ?? null,
      markers: host.querySelectorAll('.gp-marker').length,
    }
    root.unmount()
    host.remove()
    return out
  })
  assert.deepEqual(primaryNarrow, {
    head: 'fixture-repo',
    group: '(feat/very-long-primary-branch-name)',
    startsWithParen: true,
    endsWithParen: true,
    groupOverflow: false,
    textTruncated: true,
    textContent: 'feat/very-long-primary-branch-name',
    minWidth: '6ch',
    markers: 1,
  }, 'the narrow primary full row keeps both parentheses and truncates only the branch text')

  // invalid-repo / timeout keep the degraded label; above renders it as the
  // same quiet row with an unclickable span (never the capsule's text class).
  const degradedOut = await page.evaluate(async () => {
    const mp = window.__mp
    mp.setSnapshotError({ code: 'invalid-repo', cwd: '/mock' })
    const host = document.createElement('div')
    host.style.cssText = 'width:700px;margin:16px'
    const dockHost = document.createElement('div')
    host.append(dockHost)
    document.body.append(host)
    const root = window.ReactDOM.createRoot(dockHost)
    root.render(mp.registered['conversation.input.dock']({ sessionId: 's-degraded' }))
    await mp.settle(350)
    const line = host.querySelector('.gp-marker-line')
    const label = host.querySelector('.gp-marker--degraded')
    const out = {
      line: line !== null,
      inner: host.querySelector('.gp-marker-line__inner') !== null,
      label: label?.textContent ?? null,
      tag: label?.tagName ?? null,
      capsuleClass: label?.classList.contains('gp-pill') ?? false,
      markers: host.querySelectorAll('.gp-marker:not(.gp-marker--degraded)').length,
    }
    root.unmount()
    host.remove()
    mp.setSnapshotError(null)
    return out
  })
  assert.deepEqual(degradedOut, {
    line: true, inner: true, label: 'pill.unavailable', tag: 'SPAN', capsuleClass: false, markers: 0,
  }, 'above renders the degraded failure label inside the quiet row as a plain span')

  assert.deepEqual(errors, [], 'the page stays error-free through hover, form writes and narrow/degraded mounts')
  console.log('marker-position: all assertions passed')
} finally {
  await browser.close()
}
