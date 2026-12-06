/**
 * The composer marker under its 280px cap, in both naming modes.
 *
 * A primary checkout reads `<repo> (<branch>)`; a linked worktree reads
 * `<branch> (worktree)`, because `git worktree add .agents/worktrees/<branch>`
 * already names the directory after the branch. `.gp-pill` caps its width, but
 * the repo span used to be `flex: none`: the name kept its full text width and
 * painted past the rounded border, while the branch group — the only shrinkable
 * item — collapsed to zero. A Session in `.agents/worktrees/<branch>` therefore
 * rendered `fix-mobilesafeservice-20345-billing-window ()`: the branch text was
 * in the DOM but zero pixels wide, leaving the literal parentheses behind.
 *
 * Fixtures are long on purpose — a short name never reaches the cap, which is
 * why the short case is kept only as the control. Assertions read the laid-out
 * boxes and the horizontal scroll range, since a clipped line keeps a plausible
 * clientWidth.
 */
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { pillNoticePriority } from './tooltip-interactions-scenario.mjs'

const DIR = dirname(fileURLToPath(import.meta.url))
const NAME = 'fix-mobilesafeservice-20345-billing-window'
const WORKTREE_ROOT = '/mock/mobile-safe/.agents/worktrees/' + NAME
const LONG_MAIN = '/mock/mobile-safeservice-20345-billing-window'
// The harness binds `t()` to the key itself; this runner maps the one copy it
// measures so the parentheses carry the words the bundle ships at runtime.
const WORKTREE_LABEL = 'worktree'
const THEME = `body{margin:0;font:13px system-ui,sans-serif;
--dsw-alias-bg-base:#fff;--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#fff;
--dsw-alias-bg-layer-3:#fff;--dsw-alias-border-l1:#0000000a;--dsw-alias-border-l2:#0000001a;
--dsw-alias-interactive-bg-hover:#2631480f;--dsw-alias-label-primary:#0f1115;
--dsw-alias-label-secondary:#61666b;--dsw-alias-label-tertiary:#81858c;
--dsw-alias-state-business-primary:#4176e6;--dsw-alias-state-error-primary:#ec1313;
--dsw-alias-state-success-primary:#22c55e;--dsw-alias-state-warn-primary:#f59e0b;
background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}`

function snapFor(root, branch, checkoutRole) {
  return {
    root, branch, checkoutRole, head: 'de54fc0', unborn: false, dirty: true,
    staged: 0, modified: 1, untracked: 0, ahead: 0, behind: 0, hasUpstream: true,
    remote: null, lastCommit: null,
    changes: [{ path: 'a.txt', status: 'modified', staged: false, isDirectory: false }],
    stats: { fileCount: 1, staged: 0, modified: 1, untracked: 0, insertions: 1, deletions: 0, lastChangeAt: Date.now(), headCommittedAt: null },
    truncated: false, refreshIntervalMs: 0, showInputPill: true, defaultDiffView: 'unified', checkedAt: Date.now(),
  }
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 900, height: 400 } })
const errors = []
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message))
await page.goto('file://' + resolve(DIR, 'harness.html'))
await page.addStyleTag({ content: THEME })
await page.addScriptTag({ path: resolve(DIR, '../../lib/client.js') })
await page.addScriptTag({ path: resolve(DIR, 'mock-rpc.mjs') })

/** Render one marker in its own 900px conversation region and measure it. */
async function measure(snap, sessionId) {
  return page.evaluate(async ({ snap, sessionId, worktreeLabel }) => {
    const settle = async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      await new Promise((r) => setTimeout(r, 80))
    }
    const region = document.createElement('div')
    region.setAttribute('data-conversation-region', '')
    region.style.width = '900px'
    const host = document.createElement('div')
    region.appendChild(host)
    document.body.appendChild(region)

    const registered = {}
    const { connection } = window.createGitPanelMock(snap)
    const services = { connection }
    const ctx = {
      get: (key) => services[key], effect: (cb) => cb(), on: () => () => {},
      inject: (_deps, cb) => cb(ctx),
      slots: {
        inject: (_name, provider) => provider(),
        register: (reg, component) => {
          const key = reg.key === undefined ? reg.name : reg.name + '::' + reg.key
          registered[key] = component
          return () => {}
        },
      },
      locale: {
        register: () => () => {},
        bind: () => (key) => key === 'pill.worktree' ? worktreeLabel : key,
      },
    }
    window.__getLoaded().apply(ctx)
    const root = window.ReactDOM.createRoot(host)
    root.render(registered['conversation.input.left']({ sessionId }))
    await settle()
    await settle()

    const pill = host.querySelector('.gp-pill')
    const repo = host.querySelector('.gp-pill__repo')
    const git = host.querySelector('.gp-pill__git')
    const suffix = host.querySelector('.gp-pill__branch')
    const box = (el) => {
      if (el === null) return null
      const r = el.getBoundingClientRect()
      return {
        left: r.left, right: r.right, width: r.width, height: r.height,
        clientWidth: el.clientWidth, scrollWidth: el.scrollWidth,
      }
    }
    const style = getComputedStyle(pill)
    const out = {
      text: pill.textContent,
      pill: box(pill),
      content: {
        left: pill.getBoundingClientRect().left + Number.parseFloat(style.paddingLeft),
        right: pill.getBoundingClientRect().right - Number.parseFloat(style.paddingRight),
      },
      repo: box(repo),
      repoText: repo.textContent,
      git: box(git),
      suffix: box(suffix),
      suffixText: suffix.textContent,
      // Laid-out text width of the branch itself: a span wider than its text
      // means a floor is reserving space the label does not need.
      suffixTextWidth: (() => {
        const range = document.createRange()
        range.selectNodeContents(suffix)
        return range.getBoundingClientRect().width
      })(),
      pillOverflow: style.overflow,
    }
    root.unmount()
    region.remove()
    return out
  }, { snap, sessionId, worktreeLabel: WORKTREE_LABEL })
}

/** Mount one marker under a stable id so Playwright can hover it. */
async function mount(snap, sessionId, hostId) {
  return page.evaluate(async ({ snap, sessionId, hostId }) => {
    const settle = async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      await new Promise((r) => setTimeout(r, 80))
    }
    const region = document.createElement('div')
    region.setAttribute('data-conversation-region', '')
    region.style.width = '900px'
    const host = document.createElement('div')
    host.id = hostId
    region.appendChild(host)
    document.body.appendChild(region)
    const registered = {}
    const { connection } = window.createGitPanelMock(snap)
    const services = { connection }
    const ctx = {
      get: (key) => services[key], effect: (cb) => cb(), on: () => () => {},
      inject: (_deps, cb) => cb(ctx),
      slots: {
        inject: (_name, provider) => provider(),
        register: (reg, component) => {
          const key = reg.key === undefined ? reg.name : reg.name + '::' + reg.key
          registered[key] = component
          return () => {}
        },
      },
      locale: {
        register: () => () => {},
        bind: () => (key) => key === 'pill.worktree' ? 'worktree' : key,
      },
    }
    window.__getLoaded().apply(ctx)
    window.__pillRoot = window.ReactDOM.createRoot(host)
    window.__pillRoot.render(registered['conversation.input.left']({ sessionId }))
    await settle()
    await settle()
  }, { snap, sessionId, hostId })
}

/** Hover the marker and read its tooltip lines, then clean up. */
async function tipLines(snap, sessionId, hostId) {
  await mount(snap, sessionId, hostId)
  const pill = page.locator(`#${hostId} .gp-pill`)
  await pill.hover()
  await page.getByRole('tooltip').waitFor()
  const lines = await page.evaluate(() => {
    // The tip is portaled to the body, outside the mount host, and is the
    // platform's text bubble: one line per fact.
    const tip = document.querySelector('[role="tooltip"]')
    return tip === null ? [] : tip.textContent.split('\n')
  })
  await page.evaluate(() => {
    window.__pillRoot?.unmount()
  })
  await page.getByRole('tooltip').waitFor({ state: 'detached' })
  return lines
}

const cases = [
  { name: 'short primary checkout (control)', snap: snapFor('/mock/project', 'main', 'main'), repo: 'project', suffix: 'main' },
  { name: 'primary checkout with a long directory name', snap: snapFor(LONG_MAIN, 'main', 'main'), repo: 'mobile-safeservice-20345-billing-window', suffix: 'main' },
  { name: 'linked worktree names its branch', snap: snapFor('/mock/project/.agents/worktrees/fix-pill', 'feat/pill', 'linked'), repo: 'feat/pill', suffix: WORKTREE_LABEL },
  { name: 'linked worktree with a long branch', snap: snapFor(WORKTREE_ROOT, NAME, 'linked'), repo: NAME, suffix: WORKTREE_LABEL },
  { name: 'short branch keeps its own width', snap: snapFor('/mock/project', 'dev', 'main'), repo: 'project', suffix: 'dev' },
  { name: 'primary with a long directory and a long branch', snap: snapFor(LONG_MAIN, NAME, 'main'), repo: 'mobile-safeservice-20345-billing-window', suffix: NAME },
]

const measured = []
for (const [i, entry] of cases.entries()) measured.push({ ...entry, out: await measure(entry.snap, 'sess-pill-fit-' + i) })

for (const { name, out } of measured) {
  assert.notEqual(out.pill, null, `${name}: the marker renders`)
  assert.equal(out.suffixText !== '', true, `${name}: the parentheses always carry text`)
  assert.equal(out.text, out.repoText + '(' + out.suffixText + ')', `${name}: one parenthesis pair around the content`)
  assert.ok(
    out.pill.scrollWidth <= out.pill.clientWidth + 1,
    `${name}: nothing overflows the marker (scroll ${out.pill.scrollWidth} > client ${out.pill.clientWidth})`,
  )
  assert.ok(out.suffix.width >= 14, `${name}: the group never collapses below two parens plus 2ch (${out.suffix.width}px)`)
  assert.ok(out.git.right <= out.content.right + 1, `${name}: the parenthesized half ends inside the padding`)
  assert.ok(out.repo.left >= out.content.left - 1, `${name}: the name starts inside the padding`)
  assert.ok(out.pill.width <= 280.5, `${name}: the marker keeps its 280px cap (measured ${out.pill.width})`)
  assert.equal(out.pillOverflow, 'hidden', `${name}: the marker clips instead of painting past its border`)
}

// The control must not pay for the truncation rules: a marker that fits is
// still drawn in full, both halves.
const control = measured[0].out
assert.ok(control.repo.scrollWidth <= control.repo.clientWidth + 1, 'a short repo name is not truncated')
assert.ok(control.suffix.scrollWidth <= control.suffix.clientWidth + 1, 'a short branch is not truncated')
assert.ok(control.pill.width < 280, `a short marker still shrinks to its content (${control.pill.width}px)`)

// A long directory name in a primary checkout: the name yields the space, the
// branch stays whole.
const longMain = measured[1].out
assert.ok(longMain.repo.scrollWidth > longMain.repo.clientWidth, 'the long repo name ellipsizes')
assert.ok(
  longMain.suffix.scrollWidth <= longMain.suffix.clientWidth + 1,
  `a branch that fits is not truncated (scroll ${longMain.suffix.scrollWidth} vs client ${longMain.suffix.clientWidth})`,
)
assert.equal(longMain.suffixText, 'main', 'the primary checkout keeps the branch inside the parentheses')

// The naming rule: a linked worktree names the branch, not the directory, and
// says which kind of checkout it is. Its directory here is `fix-pill`, so a
// directory-name label would be visible immediately.
const linked = measured[2].out
assert.equal(linked.repoText, 'feat/pill', 'the branch names the worktree, not its directory')
assert.equal(linked.suffixText, WORKTREE_LABEL, 'the parentheses name the checkout kind')
assert.ok(linked.repo.scrollWidth <= linked.repo.clientWidth + 1, 'a branch that fits is not truncated')

// The reported case: a 43-character worktree branch. The branch ellipsizes; the
// kind — short by construction — stays whole, so the marker never reads `()`.
const longLinked = measured[3].out
assert.equal(longLinked.repoText, NAME, 'the long branch is still the name')
assert.ok(longLinked.repo.scrollWidth > longLinked.repo.clientWidth, 'the long branch ellipsizes')
assert.ok(
  longLinked.suffix.scrollWidth <= longLinked.suffix.clientWidth + 1,
  'the checkout kind is never truncated',
)
assert.ok(longLinked.suffixText.length >= 8, 'the parentheses keep the whole kind label')

// A branch shorter than the group floor must not reserve that width: `(dev )`
// with the close paren pushed right was the cost of putting the floor on the
// branch itself.
const shortBranch = measured[4].out
assert.ok(
  Math.abs(shortBranch.suffix.width - shortBranch.suffixTextWidth) < 1,
  `a short branch is exactly as wide as its text (${shortBranch.suffix.width} vs ${shortBranch.suffixTextWidth})`,
)
assert.ok(shortBranch.git.right <= shortBranch.content.right + 1, 'the short branch group still sits inside the padding')

// Both halves longer than the cap in a primary checkout: the branch itself
// ellipsizes inside the group, which keeps the parentheses non-empty.
const longBoth = measured[5].out
assert.ok(longBoth.suffix.scrollWidth > longBoth.suffix.clientWidth, 'the long branch ellipsizes inside the parentheses')
assert.ok(longBoth.suffix.width >= 28, `the squeezed branch keeps 4ch inside the 6ch group (${longBoth.suffix.width}px)`)
assert.equal(longBoth.suffixText, NAME, 'the branch text is still the label')
assert.ok(longBoth.git.right <= longBoth.content.right + 1, 'the squeezed group ends inside the padding')

// A linked worktree's marker names the kind, not the checkout state: a detached
// HEAD there is only visible in the tooltip (the repository row's own tip still
// spells it out, and the two surfaces must not disagree).
const linkedTip = await tipLines(snapFor(WORKTREE_ROOT, 'feat/pill', 'linked'), 'sess-tip-linked', 'tip-linked')
assert.equal(linkedTip[0], WORKTREE_ROOT, 'the tip still opens with the checkout path')
assert.ok(!linkedTip.includes('pill.detached'), 'an attached worktree does not claim a detached HEAD')
const detachedTip = await tipLines(snapFor(WORKTREE_ROOT, null, 'linked'), 'sess-tip-detached', 'tip-detached')
assert.ok(detachedTip.includes('pill.detached'), 'a detached linked worktree says so in the tip')

// The failure notice and ordinary hover share a single native button. Keep the
// page blank: no Git tab or sidebar service may turn the intended failed click
// into a successful navigation.
await page.evaluate(() => {
  document.getElementById('panel').hidden = true
  document.getElementById('tabbar').hidden = true
})
await mount({ ...snapFor('/mock/notice', 'main', 'main'), refreshIntervalMs: 600000 }, 'sess-pill-notice', 'pill-notice')
try { await pillNoticePriority(page, '#pill-notice button.gp-pill') }
finally { await page.evaluate(() => window.__pillRoot?.unmount()) }

assert.deepEqual(errors, [], 'no console errors while rendering the marker')
await browser.close()
console.log('pill-overflow: OK')
