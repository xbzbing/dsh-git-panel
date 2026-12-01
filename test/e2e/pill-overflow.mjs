/**
 * The composer marker (`repo (branch)`) under a checkout name longer than its
 * 280px cap.
 *
 * `.gp-pill` caps its width, but the repo span used to be `flex: none`: the name
 * kept its full text width and painted past the rounded border, while the branch
 * group — the only shrinkable item — collapsed to zero. A Session working in
 * `.agents/worktrees/<branch>` renders that checkout's basename as the repo
 * name, so the marker read `fix-mobilesafeservice-20345-billing-window ()`:
 * the branch text was in the DOM but zero pixels wide, leaving the literal
 * parentheses behind.
 *
 * Fixtures are long on purpose — a short repo name never reaches the cap, which
 * is why the short-name case is kept only as the control. Assertions read the
 * laid-out boxes and the horizontal scroll range, since a clipped line keeps a
 * plausible clientWidth.
 */
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const DIR = dirname(fileURLToPath(import.meta.url))
const NAME = 'fix-mobilesafeservice-20345-billing-window'
const WORKTREE_ROOT = '/mock/mobile-safe/.agents/worktrees/' + NAME
// Padding the marker carries on both sides; text may not reach past the inner
// edge or it would sit on the border.
const THEME = `body{margin:0;font:13px system-ui,sans-serif;
--dsw-alias-bg-base:#fff;--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#fff;
--dsw-alias-bg-layer-3:#fff;--dsw-alias-border-l1:#0000000a;--dsw-alias-border-l2:#0000001a;
--dsw-alias-interactive-bg-hover:#2631480f;--dsw-alias-label-primary:#0f1115;
--dsw-alias-label-secondary:#61666b;--dsw-alias-label-tertiary:#81858c;
--dsw-alias-state-business-primary:#4176e6;--dsw-alias-state-error-primary:#ec1313;
--dsw-alias-state-success-primary:#22c55e;--dsw-alias-state-warn-primary:#f59e0b;
background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}`

function snapFor(root, branch) {
  return {
    root, branch, head: 'de54fc0', unborn: false, dirty: true,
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
  return page.evaluate(async ({ snap, sessionId }) => {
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
      locale: { register: () => () => {}, bind: () => (key) => key },
    }
    window.__getLoaded().apply(ctx)
    const root = window.ReactDOM.createRoot(host)
    root.render(registered['conversation.input.left']({ sessionId }))
    await settle()
    await settle()

    const pill = host.querySelector('.gp-pill')
    const repo = host.querySelector('.gp-pill__repo')
    const git = host.querySelector('.gp-pill__git')
    const branch = host.querySelector('.gp-pill__branch')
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
      branch: box(branch),
      branchText: branch.textContent,
      branchMinWidth: getComputedStyle(branch).minWidth,
      pillOverflow: style.overflow,
    }
    root.unmount()
    region.remove()
    return out
  }, { snap, sessionId })
}

const cases = [
  { name: 'short checkout name (control)', snap: snapFor('/mock/project', 'main'), repo: 'project', branch: 'main' },
  { name: 'worktree-named checkout', snap: snapFor(WORKTREE_ROOT, NAME), repo: NAME, branch: NAME },
  { name: 'long checkout name, short branch', snap: snapFor(WORKTREE_ROOT, 'main'), repo: NAME, branch: 'main' },
]

const measured = []
for (const [i, entry] of cases.entries()) measured.push({ ...entry, out: await measure(entry.snap, 'sess-pill-fit-' + i) })

for (const { name, out } of measured) {
  assert.notEqual(out.pill, null, `${name}: the marker renders`)
  assert.equal(out.branchText !== '', true, `${name}: the branch text is still in the DOM`)
  assert.equal(out.text, out.repoText + '(' + out.branchText + ')', `${name}: one parenthesis pair around the branch`)
  assert.ok(
    out.pill.scrollWidth <= out.pill.clientWidth + 1,
    `${name}: nothing overflows the marker (scroll ${out.pill.scrollWidth} > client ${out.pill.clientWidth})`,
  )
  assert.ok(out.branch.width >= 28, `${name}: the branch keeps a readable floor (${out.branch.width}px)`)
  assert.ok(out.git.right <= out.content.right + 1, `${name}: the branch group ends inside the padding`)
  assert.ok(out.repo.left >= out.content.left - 1, `${name}: the repo name starts inside the padding`)
  assert.ok(out.pill.width <= 280.5, `${name}: the marker keeps its 280px cap (measured ${out.pill.width})`)
  assert.equal(out.pillOverflow, 'hidden', `${name}: the marker clips instead of painting past its border`)
}

// The control must not pay for the truncation rules: a marker that fits is
// still drawn in full, both halves.
const control = measured[0].out
assert.ok(control.repo.scrollWidth <= control.repo.clientWidth + 1, 'a short repo name is not truncated')
assert.ok(control.branch.scrollWidth <= control.branch.clientWidth + 1, 'a short branch is not truncated')
assert.ok(control.pill.width < 280, `a short marker still shrinks to its content (${control.pill.width}px)`)

// A checkout named after its worktree branch: both halves are longer than the
// cap, so both ellipsize rather than one collapsing.
const worktree = measured[1].out
assert.ok(worktree.repo.scrollWidth > worktree.repo.clientWidth, 'the long repo name ellipsizes')
assert.ok(worktree.branch.scrollWidth > worktree.branch.clientWidth, 'the long branch ellipsizes')
assert.ok(worktree.branch.width > 28, 'the branch keeps more than its floor')

// The case that produced `()`: a long checkout name beside a branch that would
// fit. The name yields the space, the branch stays readable.
const shortBranch = measured[2].out
assert.ok(shortBranch.repo.scrollWidth > shortBranch.repo.clientWidth, 'the long repo name ellipsizes')
assert.ok(
  shortBranch.branch.scrollWidth <= shortBranch.branch.clientWidth + 1,
  `a branch that fits is not truncated (scroll ${shortBranch.branch.scrollWidth} vs client ${shortBranch.branch.clientWidth})`,
)
assert.equal(shortBranch.branchText, 'main', 'the short branch keeps its text')

assert.deepEqual(errors, [], 'no console errors while rendering the marker')
await browser.close()
console.log('pill-overflow: OK')
