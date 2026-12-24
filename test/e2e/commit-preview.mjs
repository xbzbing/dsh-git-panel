/**
 * The commit preview is a read-only, row-anchored card. This runner drives the
 * real panel through the four things CSS alone cannot guarantee:
 *
 * 1. placement — a long body in a middle row must open on the roomier side and
 *    clip there, never sit on top of the row it describes nor leave its panel;
 * 2. the pointer — the card ignores it, so a press inside the card's rectangle
 *    must not select the row it covers (keyboard focus keeps the card up while
 *    the mouse is free to click it);
 * 3. the message — the card shows a bounded prefix and says where the rest is,
 *    a failed read reports the failure instead of "no message";
 * 4. the lifetime — a scroll during the dwell cancels the card, a scroll of the
 *    list closes an open one, and a history reload that moves the rows closes it
 *    too (the anchor element cannot report its own movement).
 */
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const E2E = dirname(fileURLToPath(import.meta.url))
const harness = 'file://' + resolve(E2E, 'harness.html')
const THEME = `body{margin:0;font:13px system-ui,sans-serif;
/* The panel reserves the platform composer's height at the bottom; the fixture
   has no composer, so the columns must get the whole panel (a short-panel case
   is only meaningful when the history list is not squeezed by that reserve). */
--dsh-composer-height:0px;
--edu-fhpcf-cm-wrmz:#fff;--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#f7f8fa;
--dsw-alias-bg-layer-3:#fff;--dsw-alias-bg-module-platform:#e9eaec;
--dsw-alias-border-l1:#0000000a;--dsw-alias-border-l2:#0000001a;
--dsw-alias-interactive-bg-hover:#2631480f;--dsw-alias-label-primary:#0f1115;
--dsw-alias-label-secondary:#61666b;--dsw-alias-label-tertiary:#81858c;
--dsw-alias-state-business-primary:#4176e6;--dsw-alias-state-error-primary:#ec1313;
--dsw-alias-state-success-primary:#22c55e;--dsw-alias-state-warn-primary:#f59e0b;
background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
#panel{border:0!important}`

const SNAP = {
  root: 'fixture-repo', branch: 'main', head: '44638f7', unborn: false, dirty: false,
  staged: 0, modified: 0, untracked: 0, ahead: 0, behind: 0, hasUpstream: true,
  remote: { name: 'origin', webUrl: 'https://github.com/example/repo', hostKind: 'github' },
  lastCommit: null, changes: [],
  stats: { fileCount: 0, staged: 0, modified: 0, untracked: 0, insertions: 0, deletions: 0, lastChangeAt: null, headCommittedAt: null },
  truncated: false, // A poll every 200ms is the panel's own refresh: the reorder
  // case needs a history reload the test did not ask for.
  refreshIntervalMs: 200, showInputPill: true,
  defaultDiffView: 'unified', checkedAt: Date.now(),
}

const hex = (i) => i.toString(16).padStart(2, '0').repeat(20)
/** This commit's message cannot be read (see the show interceptor below). */
const FAIL_INDEX = 6
const COMMITS = Array.from({ length: 40 }, (_, i) => ({
  hash: hex(i),
  shortHash: hex(i).slice(0, 7),
  subject: `commit ${i}`,
  author: 'Tester',
  dateIso: new Date(Date.now() - i * 60_000).toISOString(),
  parents: i === 39 ? [] : [hex(i + 1)],
  refs: i === 0 ? [{ kind: 'branch', name: 'main', head: true }] : [],
}))
const historyReply = (commits) => ({ ok: true, value: { ok: true, value: { kind: 'history', total: commits.length, commits } } })
const BODY = Array.from({ length: 40 }, (_, i) => `body line ${i + 1}`).join('\n')

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } })
  const errors = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message))
  await page.goto(harness)
  await page.addStyleTag({ content: THEME })
  await page.addScriptTag({ path: resolve(E2E, 'mock-rpc.mjs') })
  await page.addScriptTag({ path: resolve(E2E, 'client.js') })

  await page.evaluate(async ({ snap, commits, history, body, failIndex, strict }) => {
    const { connection, fixture } = window.createGitPanelMock(snap)
    window.fixture = fixture
    window.__commits = commits
    window.__showReads = []
    fixture.history = history
    const inner = connection.rpc.call.bind(connection.rpc)
    connection.rpc.call = async (channel, endpoint, payload) => {
      const request = payload && payload.args && payload.args.request
      const q = request && request.query
      if (endpoint === 'dbGitPanel/query' && q && q.kind === 'show') {
        // One commit's message cannot be read: the card must report a failure,
        // not claim the commit has no body.
        window.__showReads.push(q.ref)
        if (q.ref === commits[failIndex].hash) return { ok: true, value: { ok: false, error: { code: 'git-error', message: 'show refused' } } }
        return { ok: true, value: { ok: true, value: {
          kind: 'show', ref: q.ref, commit: commits.find((c) => c.hash === q.ref) ?? { hash: q.ref },
          body, stats: [], insertions: 0, deletions: 0,
        } } }
      }
      return inner(channel, endpoint, payload)
    }

    const registered = {}
    const dictionaries = {}
    const ctx = {
      get: (key) => key === 'connection' ? connection : undefined,
      effect: (cb) => { try { cb() } catch { /* ignore */ } },
      on: () => () => {},
      inject: (_deps, cb) => cb(ctx),
      slots: { inject: (_name, provider) => provider(), register: (reg, component) => { registered[reg.name] = { reg, component }; return () => {} } },
      locale: {
        register: (ns, dict) => { dictionaries[ns] = dict },
        bind: (ns) => (key, params) => {
          const text = dictionaries[ns]?.zh?.[key] ?? key
          return params === undefined ? text : text.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m))
        },
      },
    }
    window.__getLoaded().apply(ctx)
    await new Promise((r) => setTimeout(r, 400))
    const panel = registered['conversation.view'].component({ sessionId: 'sess-1' })
    window.ReactDOM.createRoot(document.getElementById('panel')).render(strict
      ? window.React.createElement(window.React.StrictMode, null, panel)
      : panel)
    await new Promise((r) => setTimeout(r, 900))
  }, {
    snap: SNAP, commits: COMMITS, history: historyReply(COMMITS), body: BODY, failIndex: FAIL_INDEX,
    strict: process.env.E2E_REACT_MODE === 'development',
  })

  const rows = page.locator('.gp-commit-row')
  await rows.first().waitFor()
  assert.equal(await page.locator('.gp-panel').getAttribute('data-layout'), 'wide', 'the runner mounts the wide overview')
  assert.ok(await rows.count() >= 12, `the virtual window mounts enough rows (${await rows.count()})`)

  const card = page.locator('[data-gp-tip-kind="detail"]')
  const rowRect = async (index) => {
    const box = await rows.nth(index).boundingBox()
    assert.ok(box !== null, `row ${index} has a box`)
    return box
  }
  const inside = async (index, offset) => {
    const box = await rowRect(index)
    await page.mouse.move(box.x + box.width / 2 + offset, box.y + box.height / 2)
  }

  // ── 1. placement, clipping and the height cap ────────────────────────────
  await inside(8, 0)
  await card.waitFor()
  await page.locator('.gp-hovercard__body').waitFor()
  const geo = await (async () => {
    const box = await rowRect(8)
    const rect = await card.boundingBox()
    const panel = await page.locator('.gp-panel').boundingBox()
    const body = await page.locator('.gp-hovercard__body').evaluate((node) => ({
      lines: (node.textContent ?? '').split('\n').length,
      overflowY: getComputedStyle(node).overflowY,
    }))
    return { box, rect, panel, body, more: await page.locator('.gp-hovercard__more').count() }
  })()
  assert.ok(geo.rect !== null && geo.panel !== null, 'the card and its panel are visible')
  const below = geo.rect.y >= geo.box.y + geo.box.height
  const above = geo.rect.y + geo.rect.height <= geo.box.y
  assert.ok(below || above, `the card sits beside its row, not over it (row ${Math.round(geo.box.y)}..${Math.round(geo.box.y + geo.box.height)}, card ${Math.round(geo.rect.y)}..${Math.round(geo.rect.y + geo.rect.height)})`)
  if (below) assert.ok(geo.rect.y >= geo.box.y + geo.box.height + 7, 'the card keeps its gap below the row')
  else assert.ok(geo.rect.y + geo.rect.height <= geo.box.y - 7, 'the card keeps its gap above the row')
  assert.ok(geo.rect.y >= geo.panel.y - 1, 'the card never paints above its panel')
  assert.ok(geo.rect.y + geo.rect.height <= geo.panel.y + geo.panel.height + 1, 'the card never paints below its panel')
  assert.ok(geo.rect.width <= geo.box.width + 1, 'the card is not wider than its row')
  assert.ok(geo.body.lines <= 16, `the body is a bounded prefix (${geo.body.lines} lines)`)
  assert.equal(geo.more, 1, 'a clipped body says where the complete message lives')
  assert.equal(geo.body.overflowY, 'hidden', 'the clipped body is not a scrollport the pointer cannot reach')
  assert.match(await page.locator('.gp-hovercard__more').textContent(), /点击行查看完整信息/, 'the hint names the detail entry')

  // The body is read from the panel's own cache, so the detail pane shows the
  // complete message while the card shows the prefix.
  assert.match(await page.locator('.gp-hovercard__body').textContent(), /^body line 1\n/, 'the preview starts at the first line')

  await page.mouse.move(4, 4)
  await card.waitFor({ state: 'detached' })

  // ── 2. a press inside the card cannot select the row it covers ───────────
  await page.mouse.click(4, 4)
  let focused = -1
  for (let i = 0; i < 160; i++) {
    await page.keyboard.press('Tab')
    if (await page.evaluate(() => document.activeElement?.classList?.contains('gp-commit-row') === true)) { focused = i; break }
  }
  assert.notEqual(focused, -1, 'keyboard focus reaches a commit row')
  await card.waitFor()
  const target = await page.evaluate(() => {
    const node = document.querySelector('[data-gp-tip-kind="detail"]')
    const rect = node.getBoundingClientRect()
    const anchor = document.activeElement
    for (let dy = 12; dy < rect.height - 12; dy += 6) {
      for (const x of [rect.left + 14, rect.left + rect.width / 2, rect.right - 14]) {
        const y = rect.top + dy
        const row = document.elementFromPoint(x, y)?.closest?.('.gp-commit-row')
        if (row !== null && row !== undefined && row !== anchor) {
          return { x, y, subject: row.querySelector('.gp-commit-subject')?.textContent ?? '' }
        }
      }
    }
    return null
  })
  assert.ok(target !== null, 'the card covers another row, so the click-through is testable')
  await page.mouse.click(target.x, target.y)
  await page.waitForTimeout(150)
  assert.equal(await page.locator('.gp-commit-row--active').count(), 0, `a press aimed at the card does not select "${target.subject}" underneath`)
  assert.equal(await page.locator('.gp-detail__subject').count(), 0, 'the press opens no commit detail')
  assert.equal(await card.count(), 0, 'the press drops the card instead')
  assert.equal(
    await page.evaluate(() => document.activeElement?.classList?.contains('gp-commit-row') === true), true,
    'the press leaves keyboard focus on the row it was previewing',
  )

  // Escape closes the preview without moving the focus that opened it.
  await page.keyboard.press('Tab')
  await card.waitFor()
  await page.keyboard.press('Escape')
  await card.waitFor({ state: 'detached' })
  assert.equal(
    await page.evaluate(() => document.activeElement?.classList?.contains('gp-commit-row') === true), true,
    'Escape closes the card and leaves the row focused',
  )

  // Issue #183: a keyboard-opened preview can still be mounted when the
  // divider moves, unlike a mouse preview that closes on pointer leave.
  const divider = page.locator('.gp-overview .gp-resizer:visible').last()
  const handle = await divider.boundingBox()
  assert.ok(handle !== null, 'the right overview divider is visible')
  const history = page.locator('.gp-history__list')
  const widthBeforeDrag = await history.evaluate((node) => node.clientWidth)
  const x = handle.x + handle.width / 2
  const y = handle.y + Math.min(80, handle.height / 2)
  await page.mouse.move(x, y)
  await page.keyboard.press('Tab')
  await card.waitFor()
  await page.locator('.gp-hovercard__body').waitFor()
  await page.mouse.down()
  await page.mouse.move(x - 95, y, { steps: 18 })
  await page.mouse.up()
  assert.deepEqual(errors, [], 'dragging with a keyboard preview must not crash the panel')
  await page.waitForFunction((width) => document.querySelector('.gp-history__list')?.clientWidth < width, widthBeforeDrag)
  assert.equal(await page.locator('.gp-panel').isVisible(), true, 'the Git panel remains usable after the drag')
  await page.keyboard.press('Escape')
  await card.waitFor({ state: 'detached' })
  await divider.dblclick()
  await page.waitForFunction((width) => document.querySelector('.gp-history__list')?.clientWidth === width, widthBeforeDrag)

  // An overlay above the card keeps its own clicks: only a press that would land
  // on a covered row is swallowed.
  await page.keyboard.press('Tab')
  await card.waitFor()
  const overlay = await page.evaluate(() => {
    const rect = document.querySelector('[data-gp-tip-kind="detail"]').getBoundingClientRect()
    const button = document.createElement('button')
    button.id = 'fixture-above-card'
    button.textContent = 'above'
    button.style.cssText = `position:fixed;z-index:2000;left:${rect.left + rect.width / 2 - 20}px;top:${rect.top + 10}px;width:40px;height:24px`
    button.addEventListener('click', () => { window.__aboveCardClicks = (window.__aboveCardClicks ?? 0) + 1 })
    document.body.append(button)
    return { x: rect.left + rect.width / 2, y: rect.top + 22 }
  })
  await page.mouse.click(overlay.x, overlay.y)
  assert.equal(await page.evaluate(() => window.__aboveCardClicks), 1, 'a press on an overlay above the card is not swallowed')
  await page.evaluate(() => { document.getElementById('fixture-above-card')?.remove() })

  // ── 3. a failed read is not an empty message ─────────────────────────────
  await page.mouse.move(4, 4)
  await card.waitFor({ state: 'detached' })
  const failRow = rows.nth(FAIL_INDEX)
  assert.equal(await failRow.count(), 1, 'the failing commit row is mounted')
  await failRow.hover()
  await card.waitFor()
  await page.locator('.gp-hovercard__status').waitFor()
  assert.equal(await page.locator('.gp-hovercard__status').textContent(), '详情加载失败', 'a failed read reports the failure')
  assert.equal(await page.locator('.gp-hovercard__body').count(), 0, 'a failed read renders no body')
  assert.equal(await page.locator('.gp-hovercard__more').count(), 0, 'a failed read promises no truncation hint')

  // ── 4. scrolling during the dwell cancels the preview ────────────────────
  await page.mouse.move(4, 4)
  await card.waitFor({ state: 'detached' })
  const readsBefore = await page.evaluate(() => window.__showReads.length)
  await inside(4, 0)
  await page.evaluate(() => {
    // A real scroll of the list bubbles here too; the synthetic event isolates
    // the dwell cancellation from the row under the resting pointer changing.
    const list = document.querySelector('.gp-history__list')
    list.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  await page.waitForTimeout(420)
  assert.equal(await card.count(), 0, 'a scroll during the dwell raises no card')
  assert.equal(await page.evaluate(() => window.__showReads.length), readsBefore, 'the cancelled dwell never starts a read')

  // ── 5. scrolling the list closes an open card ────────────────────────────
  await page.mouse.move(4, 4)
  await inside(4, 0)
  await card.waitFor()
  await page.mouse.wheel(0, 120)
  await card.waitFor({ state: 'detached' })

  // ── 6. the card follows its row across a history reload ──────────────────
  // The anchor is the row element, not a captured rectangle: a refresh that
  // inserts a commit at the head moves every row down, and the card must
  // re-measure instead of keeping the position it had a moment ago. In the
  // development StrictMode lane this also guards against effect cleanup leaving
  // the frame marked pending when React replays the card's effects (#183).
  await page.mouse.click(4, 4)
  await page.locator('.gp-history__list').evaluate((el) => { el.scrollTop = 0 })
  await page.waitForTimeout(200)
  let refocused = false
  for (let i = 0; i < 160 && !refocused; i++) {
    await page.keyboard.press('Tab')
    refocused = await page.evaluate(() => document.activeElement?.classList?.contains('gp-commit-row') === true)
  }
  assert.equal(refocused, true, 'keyboard focus reaches a commit row again')
  await card.waitFor()
  const probe = () => page.evaluate(() => {
    const row = document.activeElement
    const anchor = row.getBoundingClientRect()
    const cardNode = document.querySelector('[data-gp-tip-kind="detail"]')
    if (cardNode === null) throw new Error('the preview card is not mounted')
    const cardRect = cardNode.getBoundingClientRect()
    return {
      top: anchor.top, bottom: anchor.bottom,
      label: row.getAttribute('aria-label'),
      cardTop: cardRect.top, cardBottom: cardRect.bottom,
      subject: document.querySelector('.gp-hovercard__subject')?.textContent ?? '',
    }
  })
  const before = await probe()
  assert.equal(before.subject, before.label.split(' · ')[0], 'the card shows the focused row')
  await page.evaluate(() => {
    const head = { ...window.__commits[0], hash: 'ff'.repeat(20), shortHash: 'ffffff', subject: 'feat: brand new head' }
    window.fixture.history = { ok: true, value: { ok: true, value: { kind: 'history', total: window.__commits.length + 1, commits: [head, ...window.__commits] } } }
  })
  // The subject cell also carries the branch chip ("main"), so match the text.
  await page.waitForFunction(() => document.querySelector('.gp-commit-row .gp-commit-subject')?.textContent?.includes('feat: brand new head'))
  await page.waitForTimeout(300)
  const after = await probe()
  assert.equal(await card.count(), 1, 'a reload that keeps the row keeps its card')
  assert.equal(after.label, before.label, 'focus stayed on the same commit')
  assert.equal(after.subject, before.subject, 'the card still describes the same commit')
  assert.ok(after.top > before.top, `the row moved down with the inserted head (${Math.round(before.top)} -> ${Math.round(after.top)})`)
  assert.ok(
    Math.abs((after.cardTop - before.cardTop) - (after.top - before.top)) <= 2,
    `the card moved with its row (row +${Math.round(after.top - before.top)}px, card +${Math.round(after.cardTop - before.cardTop)}px)`,
  )
  const gap = after.cardTop >= after.bottom ? after.cardTop - after.bottom : after.top - after.cardBottom
  assert.ok(gap >= 7, `the card keeps its gap after the reload (${Math.round(gap)}px)`)

  // ── 7. a short panel: rows with no room get no card, and a card that does fit
  //        keeps its gap, its panel and a readable body ──────────────────────
  // The card is up from the focused row, not from the pointer: blur closes it.
  await page.evaluate(() => document.activeElement?.blur?.())
  await card.waitFor({ state: 'detached' })
  await page.evaluate(() => { document.getElementById('panel').style.height = '220px' })
  await page.waitForTimeout(300)
  const settled = () => page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  }))
  let shown = 0
  let hidden = 0
  for (let index = 0; index < Math.min(await rows.count(), 4); index++) {
    const row = rows.nth(index)
    // A short panel scrolls its own columns; only a row whose centre really is
    // the row (not the toolbar above it) can be hovered by a real pointer.
    const point = await row.evaluate((node) => {
      const r = node.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return hit !== null && node.contains(hit) ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null
    })
    if (point === null) continue
    await page.mouse.move(point.x, point.y)
    await page.waitForTimeout(320)
    // A card can mount while its body is loading and dismiss once that body
    // makes it too tall for the short panel. Wait for the row's settled state
    // before deciding whether it has a card to measure.
    if (await card.count() > 0) {
      await page.waitForFunction(() => {
        const node = document.querySelector('[data-gp-tip-kind="detail"]')
        return node === null || (node.querySelector('.gp-hovercard__body') !== null
          && getComputedStyle(node).visibility === 'visible')
      })
      await settled()
    }
    if (await card.count() === 0) { hidden += 1; await page.mouse.move(4, 4); continue }
    shown += 1
    const box = await row.boundingBox()
    const rect = await card.boundingBox()
    const panel = await page.locator('.gp-panel').boundingBox()
    assert.ok(rect.y >= box.y + box.height + 7 || rect.y + rect.height <= box.y - 7, `short panel row ${index}: the card does not cover its row`)
    assert.ok(rect.y >= panel.y - 1 && rect.y + rect.height <= panel.y + panel.height + 1, `short panel row ${index}: the card stays inside the panel`)
    const bodyHeight = await page.locator('.gp-hovercard__body').evaluate((node) => node.clientHeight)
    assert.ok(bodyHeight > 0, `short panel row ${index}: a shown card keeps a readable body (${bodyHeight}px)`)
    await page.mouse.move(4, 4)
    await card.waitFor({ state: 'detached' })
  }
  assert.ok(hidden > 0, 'a panel with no room beside a row shows no card instead of a stub')
  assert.ok(shown > 0, 'rows that still have room keep their preview in a short panel')

  assert.deepEqual(errors, [], 'no console errors')
  console.log('e2e/commit-preview: placement, click-through, failure, clipping and lifetime assertions passed')
} finally {
  await browser.close()
}
