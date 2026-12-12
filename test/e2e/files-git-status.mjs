/**
 * Files-tab Git decorations: a changed file's row carries its status letter in
 * the theme's status hue, a folder that contains changes carries a dot, and a
 * row is never painted from a snapshot that does not describe the listed root.
 *
 * The refresh half is attributed to the button: the mock sample polls on a
 * one-hour interval, so the only sample after boot is the one the click asks
 * for. With a short interval an auto-poll would turn this runner green even
 * with the click disabled.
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
--dsw-alias-border-l1:#0000000a;--dsw-alias-border-l2:#0000001a;
--dsw-alias-interactive-bg-hover:#2631480f;--dsw-alias-label-primary:#0f1115;
--dsw-alias-label-secondary:#61666b;--dsw-alias-label-tertiary:#81858c;
--dsw-alias-state-business-primary:#4176e6;--dsw-alias-state-error-primary:#ec1313;
--dsw-alias-state-success-primary:#22c55e;--dsw-alias-state-warn-primary:#f59e0b;
background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
#panel{border:0!important}`

// The platform's own token values for the dark theme (dsh-client-ui-theme),
// so the legibility check runs against the real palette, not a fixture guess.
const DARK = {
  '--dsw-alias-bg-base': 'rgb(21, 21, 23)',
  '--dsw-alias-label-primary': 'rgb(249, 250, 251)',
  '--dsw-alias-state-business-primary': 'rgb(122, 170, 255)',
  '--dsw-alias-state-error-primary': 'rgb(242, 90, 90)',
  '--dsw-alias-state-success-primary': 'rgb(34, 197, 94)',
  '--dsw-alias-state-warn-primary': 'rgb(245, 158, 11)',
}
const LIGHT = {
  '--dsw-alias-bg-base': 'rgb(255, 255, 255)',
  '--dsw-alias-label-primary': 'rgb(15, 17, 21)',
  '--dsw-alias-state-business-primary': 'rgb(65, 118, 230)',
  '--dsw-alias-state-error-primary': 'rgb(236, 19, 19)',
  '--dsw-alias-state-success-primary': 'rgb(34, 197, 94)',
  '--dsw-alias-state-warn-primary': 'rgb(245, 158, 11)',
}

const change = (path, status, extra = {}) => ({ path, status, staged: false, isDirectory: false, ...extra })

const snap = (changes, extra = {}) => ({
  root: 'fixture-repo', branch: 'main', head: '44638f7', unborn: false, dirty: changes.length > 0,
  staged: 0, modified: 0, untracked: 0, ahead: 0, behind: 0, hasUpstream: true,
  remote: { name: 'origin', webUrl: 'https://github.com/example/repo', hostKind: 'github' },
  lastCommit: null, changes,
  stats: { fileCount: 0, staged: 0, modified: 0, untracked: 0, insertions: 0, deletions: 0, lastChangeAt: null, headCommittedAt: null },
  truncated: false, refreshIntervalMs: 3_600_000, showInputPill: true,
  defaultDiffView: 'unified', checkedAt: Date.now(), ...extra,
})

// Both status columns of one path collapse into the letter the row shows.
const FIRST = snap([
  change('README.md', 'modified', { staged: true }),
  change('README.md', 'modified'),
  change('src/new.ts', 'added', { staged: true }),
  change('src/new.ts', 'modified'),
  change('src/moved.ts', 'renamed', { staged: true, oldPath: 'src/old.ts' }),
  change('docs/guide.md', 'untracked'),
  change('conflict.txt', 'conflicted'),
  change('type.txt', 'typechange'),
  change('gone.txt', 'deleted'),
  change('bulk', 'untracked', { isDirectory: true }),
  change('plain/keep.txt', 'modified'),
  change('pkg/main/java/App.java', 'modified'),
  change('pkg/main/java/util/Helper.java', 'untracked'),
  change('sub', 'modified'),
])
const SECOND = snap([
  change('README.md', 'untracked'),
  change('docs/guide.md', 'modified'),
])

const browser = await chromium.launch()

async function boot(page, { sample = FIRST, snapshotError = null } = {}) {
  await page.goto(harness)
  await page.addStyleTag({ content: THEME })
  await page.addScriptTag({ path: resolve(E2E, 'client.js') })
  await page.evaluate(async ({ sample, snapshotError }) => {
    const ctl = {
      snap: sample, snapshotError, snapCalls: 0, dirCalls: [],
      tree: {
        '': [['src', true], ['docs', true], ['bulk', true], ['plain', true], ['sub', true],
          ['pkg', true, { chain: { path: 'pkg/main/java', label: 'pkg.main.java' } }],
          ['README.md', false], ['conflict.txt', false], ['type.txt', false], ['gone.txt', false],
          ['clean.txt', false], ['ignored.log', false, { ignored: true }]],
        src: [['new.ts', false], ['moved.ts', false], ['old.ts', false]],
        docs: [['guide.md', false], ['intro.md', false]],
        bulk: [['a.txt', false], ['b.txt', false]],
        plain: [['keep.txt', false]],
        sub: [['inner.txt', false]],
        'pkg/main/java': [['App.java', false], ['util', true]],
        'pkg/main/java/util': [['Helper.java', false]],
      },
    }
    window.__ctl = ctl
    const listing = (path) => (ctl.tree[path] ?? []).map(([name, dir, extra]) => ({
      name, dir, ...(dir ? {} : { size: 12 }), ...(extra ?? {}),
    }))
    const connection = { rpc: { call: async (_channel, endpoint, payload) => {
      const request = payload && payload.args && payload.args.request
      if (endpoint === 'dbGitPanel/snapshot') {
        ctl.snapCalls += 1
        if (ctl.snapshotError !== null) return { ok: true, value: { ok: false, error: ctl.snapshotError } }
        return { ok: true, value: { ok: true, value: ctl.snap } }
      }
      if (endpoint === 'dbGitPanel/query') {
        const q = request.query
        if (q.kind === 'dir-list') {
          ctl.dirCalls.push(q.path)
          return { ok: true, value: { ok: true, value: { kind: 'dir-list', path: q.path, truncated: false, entries: listing(q.path) } } }
        }
        if (q.kind === 'file-content') return { ok: true, value: { ok: true, value: { kind: 'file-content', path: q.path, variant: 'text', content: '', lines: 0, size: 0 } } }
        if (q.kind === 'branches') return { ok: true, value: { ok: true, value: { kind: 'branches', current: 'main', defaultBranch: null, local: [{ name: 'main', shortHash: '44638f7' }], remote: [] } } }
        if (q.kind === 'tags') return { ok: true, value: { ok: true, value: { kind: 'tags', tags: [] } } }
        if (q.kind === 'authors') return { ok: true, value: { ok: true, value: { kind: 'authors', authors: [] } } }
        if (q.kind === 'history') return { ok: true, value: { ok: true, value: { kind: 'history', total: 0, commits: [] } } }
        if (q.kind === 'last-commit-message') return { ok: true, value: { ok: true, value: { kind: 'last-commit-message', message: '' } } }
      }
      if (endpoint === 'dbGitPanel/run') return { ok: true, value: { ok: true, snapshot: ctl.snap } }
      if (endpoint === 'dbGitPanel/version') return { ok: true, value: { current: '1.8.1', repositoryUrl: '', updateAvailable: false, checkedRemote: false } }
      return { ok: false, error: { code: 'git-error', message: 'unhandled ' + endpoint } }
    } } }
    const registered = {}
    const dictionaries = {}
    const ctx = {
      get: (key) => ({ connection })[key],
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
    await new Promise((r) => setTimeout(r, 300))
    const host = document.getElementById('panel')
    host.style.width = '960px'
    host.style.height = '640px'
    window.ReactDOM.createRoot(host).render(registered['conversation.view'].component({ sessionId: 'sess-1' }))
    await new Promise((r) => setTimeout(r, 500))
  }, { sample, snapshotError })
}

const openFiles = async (page) => {
  await page.evaluate(() => {
    ;[...document.querySelectorAll('.gp-tabbar [role="tab"]')].find((t) => (t.textContent || '').includes('文件'))?.click()
  })
  await page.waitForSelector('.gp-files__tree .gp-files__entry')
}

const expand = async (page, name) => {
  await page.evaluate((name) => {
    ;[...document.querySelectorAll('.gp-files__tree .gp-files__entry--dir')]
      .find((r) => r.querySelector('.gp-tree-name')?.textContent === name)?.click()
  }, name)
  await page.waitForFunction((name) => [...document.querySelectorAll('.gp-files__tree .gp-files__entry--dir')]
    .some((r) => r.querySelector('.gp-tree-name')?.textContent === name && r.getAttribute('aria-expanded') === 'true'), name)
  await page.waitForTimeout(150)
}

/** Every entry row by its visible name, with what the decoration layer put on it. */
const readRows = (page) => page.evaluate(() => {
  const out = {}
  for (const row of document.querySelectorAll('.gp-files__tree .gp-files__entry')) {
    const name = row.querySelector('.gp-tree-name')?.textContent ?? ''
    const badge = row.querySelector('.gp-files__git-status')
    out[name] = {
      status: row.getAttribute('data-git-status'),
      letter: badge?.textContent ?? null,
      badgeHidden: badge?.getAttribute('aria-hidden') ?? null,
      dirDot: badge?.classList.contains('gp-files__git-status--dir') === true,
      ignored: row.classList.contains('gp-tree-row--ignored'),
      aria: row.getAttribute('aria-label'),
      title: row.getAttribute('title'),
      nameColor: getComputedStyle(row.querySelector('.gp-tree-name')).color,
      badgeColor: badge === null ? null : getComputedStyle(badge).color,
      opacity: getComputedStyle(row).opacity,
    }
  }
  return out
})

/** Contrast of every marked row's text against the surface behind it. */
const contrastUnder = (page, tokens) => page.evaluate((tokens) => {
  for (const [name, value] of Object.entries(tokens)) document.body.style.setProperty(name, value)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const rgba = (css) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data] }
  const channel = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
  const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
  const ratio = (a, b) => { const x = luminance(a); const y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
  const out = {}
  for (const row of document.querySelectorAll('.gp-files__tree .gp-files__entry[data-git-status]')) {
    const name = row.querySelector('.gp-tree-name')
    let behind = null
    for (let el = name; el !== null && behind === null; el = el.parentElement) {
      const c = rgba(getComputedStyle(el).backgroundColor)
      if (c[3] === 255) behind = c
    }
    out[name.textContent] = ratio(rgba(getComputedStyle(name).color), behind)
  }
  for (const name of Object.keys(tokens)) document.body.style.removeProperty(name)
  return out
}, tokens)

const noticeOf = (page) => page.evaluate(() => {
  const bar = document.querySelector('.gp-files__tree-wrap .gp-notice')
  return bar === null ? null : { text: bar.querySelector('.gp-notice__text')?.textContent ?? '', role: bar.getAttribute('role') }
})

const errors = []
const watch = (page) => {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message))
}

// ── Letters, folder dots, ignored rows, theme hues ───────────────────────
const page = await browser.newPage({ viewport: { width: 1000, height: 720 } })
watch(page)
await boot(page)
await openFiles(page)
for (const dir of ['src', 'docs', 'bulk', 'plain', 'sub']) await expand(page, dir)
await expand(page, 'pkg.main.java')
await expand(page, 'util')
const rows = await readRows(page)

const files = {
  'README.md': ['modified', 'M', '已修改'],
  'new.ts': ['added', 'A', '已暂存的新增文件'],
  'moved.ts': ['renamed', 'R', '已重命名'],
  'guide.md': ['untracked', 'U', '未跟踪'],
  'conflict.txt': ['conflicted', '!', '有冲突'],
  'type.txt': ['typechange', 'T', '文件类型已变更'],
  // The listing still carries a file the sample reports as deleted.
  'gone.txt': ['deleted', 'D', '已删除'],
}
for (const [name, [status, letter, label]] of Object.entries(files)) {
  const row = rows[name]
  assert.ok(row !== undefined, `${name} is listed`)
  assert.equal(row.status, status, `${name} carries the status of its two Git columns`)
  assert.equal(row.letter, letter, `${name} shows its status letter`)
  assert.equal(row.badgeHidden, 'true', `${name}'s letter is decorative; the accessible name carries the meaning`)
  assert.ok(row.aria.includes(`(${label})`), `${name}'s accessible name names the status`)
  assert.equal(row.badgeColor, row.nameColor, `${name}'s letter and name share one hue`)
}

for (const name of ['clean.txt', 'intro.md', 'a.txt', 'b.txt', 'inner.txt', 'old.ts']) {
  assert.equal(rows[name].status, null, `${name} has no change of its own and stays unmarked`)
  assert.equal(rows[name].letter, null, `${name} shows no letter`)
}
// A collapsed untracked directory proves the directory changed, not its files.
assert.equal(rows['keep.txt'].status, 'modified', 'a tracked change under a listed folder is marked')

assert.equal(rows['ignored.log'].ignored, true, 'the ignored row keeps its class')
assert.ok(Number(rows['ignored.log'].opacity) < 1, 'the ignored row stays dimmed')

for (const dir of ['src', 'docs', 'bulk', 'plain']) {
  assert.equal(rows[dir].dirDot, true, `${dir} reports that it contains changes`)
  assert.equal(rows[dir].status, null, `${dir} is never given a file status of its own`)
  assert.ok(rows[dir].aria.includes('(目录内有 Git 变更)'), `${dir}'s accessible name says what the dot means`)
}
// A change can name the folder row itself: a dirty submodule, or a path that
// turned from a file into a folder.
assert.equal(rows['sub'].dirDot, true, 'a change whose path is the folder itself marks that folder')
// A folded package chain row stands for its deepest directory: the dot is read
// off that path, not off the first segment its dotted label hides.
assert.equal(rows['pkg.main.java'].dirDot, true, 'a folded chain row reports changes under its deepest directory')
assert.equal(rows['pkg.main.java'].title, 'pkg/main/java', 'the folded row still spells out the directory it expands')
assert.equal(rows['App.java'].status, 'modified', 'a file under the folded chain is marked by its real path')
assert.equal(rows['util'].dirDot, true, 'a folder under the folded chain reports its own changes')
assert.equal(rows['Helper.java'].status, 'untracked', 'a file deeper under the folded chain is marked')

const defaultColor = rows['clean.txt'].nameColor
for (const name of Object.keys(files)) {
  assert.notEqual(rows[name].nameColor, defaultColor, `${name} is tinted away from the default text color`)
}
// Four hues for seven letters: a new file reads the same whether it is staged or
// still untracked, an edit the same whether the type also changed, and a
// deletion the same as a conflict.
assert.equal(rows['new.ts'].nameColor, rows['guide.md'].nameColor, 'staged and untracked new files share the added hue')
assert.equal(rows['README.md'].nameColor, rows['type.txt'].nameColor, 'an edit and a type change share the modified hue')
assert.equal(rows['gone.txt'].nameColor, rows['conflict.txt'].nameColor, 'a deletion and a conflict share the error hue')
const hues = new Set([rows['new.ts'].nameColor, rows['README.md'].nameColor, rows['conflict.txt'].nameColor, rows['moved.ts'].nameColor])
assert.equal(hues.size, 4, 'added, modified, conflicted and renamed each have their own hue')
const before = rows['new.ts'].nameColor
await page.evaluate(() => document.body.style.setProperty('--dsw-alias-state-success-primary', 'rgb(0, 0, 255)'))
const after = await page.evaluate(() => getComputedStyle([...document.querySelectorAll('.gp-files__tree .gp-files__entry')]
  .find((r) => r.querySelector('.gp-tree-name')?.textContent === 'new.ts').querySelector('.gp-tree-name')).color)
assert.notEqual(after, before, 'the hue follows the theme token rather than a hard-coded color')
await page.evaluate(() => document.body.style.removeProperty('--dsw-alias-state-success-primary'))

// Small status text must clear 4.5:1 on the real palette of both themes.
for (const [theme, tokens] of [['light', LIGHT], ['dark', DARK]]) {
  const ratios = await contrastUnder(page, tokens)
  for (const name of Object.keys(files)) assert.equal(typeof ratios[name], 'number', `${theme}: ${name} was measured`)
  for (const [name, ratio] of Object.entries(ratios)) {
    assert.ok(ratio >= 4.5, `${theme}: ${name} reads at ${ratio.toFixed(2)}:1 (needs 4.5:1)`)
  }
}

// ── The refresh button updates the decorations ────────────────────────────
const partialNotice = await noticeOf(page)
assert.ok(partialNotice !== null, 'a directory-level untracked entry raises the partial notice')
await page.waitForTimeout(400)
const idle = await page.evaluate(() => ({ snaps: window.__ctl.snapCalls, dirs: window.__ctl.dirCalls.length }))
idle.openDirs = await page.evaluate(() => document.querySelectorAll('.gp-files__tree .gp-files__entry--dir[aria-expanded="true"]').length)
assert.equal(idle.snaps, 1, 'nothing re-samples before the click (the interval is an hour away)')
assert.equal((await readRows(page))['README.md'].status, 'modified', 'the rows are untouched before the click')
await page.evaluate((next) => { window.__ctl.snap = next }, SECOND)
await page.evaluate(() => document.querySelector('.gp-files__refresh').click())
await page.waitForFunction(() => [...document.querySelectorAll('.gp-files__tree .gp-files__entry')]
  .some((r) => r.querySelector('.gp-tree-name')?.textContent === 'README.md' && r.getAttribute('data-git-status') === 'untracked'), null, { timeout: 3000 })
const refreshed = await readRows(page)
const settled = await page.evaluate(() => ({
  snaps: window.__ctl.snapCalls, dirs: window.__ctl.dirCalls.length,
  disabled: document.querySelector('.gp-files__refresh').disabled,
}))
assert.equal(settled.snaps, 2, 'the click asks the shared controller for exactly one more sample')
assert.equal(settled.dirs, idle.dirs + idle.openDirs + 1, 'the click also re-lists the root and every open folder once')
assert.equal(settled.disabled, false, 'the control re-enables once the sample lands')
assert.equal(refreshed['README.md'].status, 'untracked', 'the refreshed sample repaints the row')
assert.equal(refreshed['guide.md'].status, 'modified', 'a path that changed status follows the new sample')
assert.equal(refreshed['new.ts'].status, null, 'a path the new sample no longer reports loses its mark')
assert.equal(refreshed['src'].dirDot, false, 'a folder whose changes are gone loses its dot')
assert.equal(refreshed['docs'].dirDot, true, 'a folder that still contains changes keeps its dot')
assert.equal(refreshed['pkg.main.java'].dirDot, false, 'a folded chain row loses its dot with the changes under it')
assert.equal(refreshed['App.java'].status, null, 'a file under the folded chain loses its mark with them')
assert.equal(refreshed['sub'].dirDot, false, 'a folder named by a change loses its dot with it')
assert.equal(await noticeOf(page), null, 'a list of files only raises no notice')
await page.close()

// ── Each incomplete shape raises the notice on its own ───────────────────
const incomplete = [
  ['a capped list', snap([change('README.md', 'modified')], { truncated: true })],
  ['collapsed untracked entries', snap([change('README.md', 'modified')], { untrackedCollapsed: true })],
  ['an untracked nested repository', snap([change('nested', 'untracked', { isDirectory: true })])],
]
for (const [label, sample] of incomplete) {
  const probe = await browser.newPage({ viewport: { width: 1000, height: 720 } })
  watch(probe)
  await boot(probe, { sample })
  await openFiles(probe)
  const notice = await noticeOf(probe)
  assert.ok(notice !== null, `${label} raises a notice in the tree column`)
  assert.equal(notice.role, 'status', `${label}: the notice is announced`)
  assert.ok(notice.text.includes('未标记不代表没有变更'), `${label}: the notice says an unmarked row may still have changed`)
  await probe.evaluate(() => document.querySelector('.gp-files__tree-wrap .gp-notice__close').click())
  assert.equal(await noticeOf(probe), null, `${label}: the notice can be dismissed`)
  await probe.close()
}

// ── No aligned snapshot: nothing is painted ──────────────────────────────
const plain = await browser.newPage({ viewport: { width: 1000, height: 720 } })
watch(plain)
await boot(plain, { snapshotError: { code: 'not-a-git-repo', cwd: '/mock/workspace' } })
await plain.waitForSelector('.gp-files__tree .gp-files__entry')
const degraded = await plain.evaluate(async () => {
  const before = window.__ctl.snapCalls
  document.querySelector('.gp-files__refresh').click()
  await new Promise((r) => setTimeout(r, 300))
  return {
    snaps: window.__ctl.snapCalls - before,
    marked: document.querySelectorAll('.gp-files__tree [data-git-status], .gp-files__tree .gp-files__git-status').length,
  }
})
assert.equal(degraded.marked, 0, 'a directory that is not a checkout gets no decorations')
assert.equal(degraded.snaps, 0, 'the refresh button asks for no sample when there is none to align with')
await plain.close()

assert.deepEqual(errors, [], 'no console or page errors')
await browser.close()
console.log('e2e files-git-status.mjs: PASS')
