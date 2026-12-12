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
  change('src/intent.ts', 'added'), // `git add -N` reports an unstaged addition.
  change('src/moved.ts', 'renamed', { staged: true, oldPath: 'src/old.ts' }),
  change('docs/guide.md', 'untracked'),
  change('conflict.txt', 'conflicted'),
  change('type.txt', 'typechange'),
  change('gone.txt', 'deleted'),
  change('ignored.log', 'deleted', { staged: true }),
  change('ignored-dir/tracked.txt', 'deleted', { staged: true }),
  change('bulk', 'untracked', { isDirectory: true }),
  change('plain/keep.txt', 'modified'),
  change('pkg/main/java/App.java', 'modified'),
  change('pkg/main/java/util/Helper.java', 'untracked'),
  change('project/src/main/java/org/example/Gone.java', 'deleted'),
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
      snap: sample, snapshotError, snapCalls: 0, dirCalls: [], fileCalls: [], readRoot: sample.root,
      tree: {
        '': [['src', true], ['docs', true], ['bulk', true], ['plain', true], ['sub', true], ['CaseDir', true],
          ['ignored-dir', true, { ignored: true }], ['project', true],
          ['pkg', true, { chain: { path: 'pkg/main/java', label: 'pkg.main.java' } }],
          ['README.md', false], ['conflict.txt', false], ['type.txt', false], ['gone.txt', false],
          ['clean.txt', false], ['ignored.log', false, { ignored: true }]],
        src: [['new.ts', false], ['intent.ts', false], ['moved.ts', false], ['old.ts', false]],
        docs: [['guide.md', false], ['intro.md', false]],
        CaseDir: [['cafe\u0301.txt', false], ['other.txt', false]],
        bulk: [['a.txt', false], ['b.txt', false]],
        plain: [['keep.txt', false]],
        sub: [['inner.txt', false]],
        'pkg/main/java': [['App.java', false], ['util', true]],
        'pkg/main/java/util': [['Helper.java', false]],
        project: [['src/main/java', true, { sourceRoot: true }]],
        'project/src/main/java': [['org', true, { chain: { path: 'project/src/main/java/org/example/app', label: 'org.example.app' } }]],
        'project/src/main/java/org/example/app': [['Only.java', false]],
      },
    }
    window.__ctl = ctl
    ctl.resumePage = () => {
      for (const hidden of [true, false]) {
        Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
        document.dispatchEvent(new Event('visibilitychange'))
      }
      delete document.hidden
    }
    const listing = (path) => (ctl.tree[path] ?? []).map(([name, dir, extra]) => ({
      name, dir, ...(dir ? {} : { size: 12 }), ...(extra ?? {}),
    }))
    const connection = { rpc: { call: async (_channel, endpoint, payload) => {
      const request = payload && payload.args && payload.args.request
      if (endpoint === 'dbGitPanel/snapshot') {
        ctl.snapCalls += 1
        if (ctl.snapshotGate !== undefined) await ctl.snapshotGate
        if (ctl.snapshotError !== null) return { ok: true, value: { ok: false, error: ctl.snapshotError } }
        return { ok: true, value: { ok: true, value: ctl.snap } }
      }
      if (endpoint === 'dbGitPanel/query') {
        const q = request.query
        if (q.kind === 'dir-list') {
          ctl.dirCalls.push(q.path)
          const root = ctl.dirRoots?.[q.path] ?? ctl.readRoot
          const entries = listing(q.path)
          if (ctl.dirGate !== undefined) await ctl.dirGate
          return { ok: true, value: { ok: true, value: { kind: 'dir-list', path: q.path, root, truncated: false, entries } } }
        }
        if (q.kind === 'file-content') {
          ctl.fileCalls.push(q)
          const body = ctl.files?.[q.path] ?? { content: '' }
          if (ctl.holdFile) {
            ctl.holdFile = false
            await new Promise((resolve) => { ctl.releaseFile = resolve })
            ctl.releasedFile = true
          }
          if (ctl.gateFiles === q.path) await new Promise((resolve) => ctl.fileGates.push(resolve))
          return { ok: true, value: { ok: true, value: { kind: 'file-content', path: q.path, variant: 'text', ...body } } }
        }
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
    ctl.mount = () => {
      ctl.panel = window.ReactDOM.createRoot(host)
      ctl.panel.render(registered['conversation.view'].component({ sessionId: 'sess-1' }))
    }
    ctl.mount()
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
await expand(page, 'project')
await expand(page, 'src/main/java')
await expand(page, 'org.example.app')
const rows = await readRows(page)

const files = {
  'README.md': ['modified', 'M', '已修改'],
  'intent.ts': ['added', 'A', '新增文件'],
  'new.ts': ['added', 'A', '新增文件'],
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

for (const name of ['clean.txt', 'intro.md', 'a.txt', 'b.txt', 'inner.txt', 'old.ts', 'Only.java']) {
  assert.equal(rows[name].status, null, `${name} has no change of its own and stays unmarked`)
  assert.equal(rows[name].letter, null, `${name} shows no letter`)
}
// A collapsed untracked directory proves the directory changed, not its files.
assert.equal(rows['keep.txt'].status, 'modified', 'a tracked change under a listed folder is marked')

// A staged deletion can describe a path now occupied by an ignored file, or
// by an ignored directory that used to contain the deleted tracked file.
for (const name of ['ignored.log', 'ignored-dir']) {
  const row = rows[name]
  assert.equal(row.ignored, true, `${name} keeps its ignored class`)
  assert.ok(Number(row.opacity) < 1, `${name} stays dimmed`)
  assert.equal(row.status, null, `${name} has no Git status attribute`)
  assert.equal(row.letter, null, `${name} receives no status letter or dot`)
  assert.equal(row.aria, `${name} (已被 Git 忽略)`, `${name} announces only the ignored state`)
}

for (const dir of ['src', 'docs', 'bulk', 'plain']) {
  assert.equal(rows[dir].dirDot, true, `${dir} reports that it contains changes`)
  assert.equal(rows[dir].status, null, `${dir} is never given a file status of its own`)
  assert.equal(rows[dir].badgeHidden, 'true', `${dir}'s dot stays decorative`)
  assert.ok(rows[dir].aria.includes('(目录内有 Git 变更)'), `${dir}'s accessible name says what the dot means`)
}
const dot = await page.locator('.gp-files__git-status--dir').first().evaluate((badge) => {
  const mark = getComputedStyle(badge, '::before')
  const box = badge.getBoundingClientRect()
  const icon = badge.parentElement.querySelector('.gp-tree-ic').getBoundingClientRect()
  const fileBadge = badge.closest('.gp-files__tree').querySelector('.gp-files__entry[data-git-status] .gp-files__git-status')
  const slot = getComputedStyle(badge)
  return {
    shape: [mark.content, mark.width, mark.height, mark.borderRadius],
    usesStatusColor: mark.backgroundColor === slot.color,
    text: badge.textContent,
    placement: [slot.alignItems, slot.justifyItems],
    width: box.width,
    fileWidth: fileBadge.getBoundingClientRect().width,
    centerOffset: Math.abs(box.y + box.height / 2 - (icon.y + icon.height / 2)),
  }
})
assert.deepEqual(dot.shape, ['""', '6px', '6px', '50%'], 'folder changes use a 6px circle, not a font-dependent bullet')
assert.equal(dot.usesStatusColor, true, 'the circle keeps the theme-aware status color')
assert.equal(dot.text, '', 'the circle replaces the text glyph')
assert.deepEqual(dot.placement, ['center', 'center'], 'the circle is centered in its status slot')
assert.equal(dot.width, 14, 'the folder badge keeps the existing status slot width')
assert.equal(dot.width, dot.fileWidth, 'file letters and folder dots share the same column width')
assert.ok(dot.centerOffset <= 0.5, 'the dot and folder icon are vertically centered on the same row')
await page.emulateMedia({ forcedColors: 'active' })
const forcedDot = await page.locator('.gp-files__git-status--dir').first().evaluate((badge) => {
  const probe = document.createElement('div')
  probe.style.cssText = 'forced-color-adjust:none;color:CanvasText;background:Canvas'
  document.body.append(probe)
  const { color: text, backgroundColor: background } = getComputedStyle(probe)
  probe.remove()
  const { backgroundColor: fill, forcedColorAdjust: adjust } = getComputedStyle(badge, '::before')
  return { fill, adjust, text, background }
})
assert.equal(forcedDot.adjust, 'none', 'the system foreground is not remapped to a background')
assert.equal(forcedDot.fill, forcedDot.text, 'the dot uses the system foreground in forced colors')
assert.notEqual(forcedDot.fill, forcedDot.background, 'the dot does not blend into the forced background')
await page.emulateMedia({ forcedColors: 'none' })
// A change can name the folder row itself: a dirty submodule, or a path that
// turned from a file into a folder.
assert.equal(rows['sub'].dirDot, true, 'a change whose path is the folder itself marks that folder')
// A folded row covers the whole chain, including deletions in hidden parents.
assert.equal(rows['org.example.app'].dirDot, true, 'a deletion above the deepest directory marks the folded chain')
assert.equal(rows['org.example.app'].aria, 'org.example.app (目录内有 Git 变更)', 'the folded chain announces the change')
assert.ok(await page.evaluate(() => window.__ctl.dirCalls.includes('project/src/main/java/org/example/app')), 'expanding the folded chain requests its deepest directory')
assert.equal(rows['pkg.main.java'].dirDot, true, 'a folded chain row also reports changes under its deepest directory')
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

const spellings = await browser.newPage({ viewport: { width: 1000, height: 720 } })
watch(spellings)
await boot(spellings, { sample: snap([change('casedir/café.txt', 'modified'), change('casedir/OTHER.txt', 'added')], { worktreePathAliases: [
  { gitPath: 'casedir', worktreePath: 'CaseDir' },
  { gitPath: 'casedir/café.txt', worktreePath: 'CaseDir/cafe\u0301.txt' },
] }) })
await openFiles(spellings)
assert.equal((await readRows(spellings)).CaseDir.dirDot, true)
await expand(spellings, 'CaseDir')
const spelledRows = await readRows(spellings)
assert.equal(spelledRows['cafe\u0301.txt'].status, 'modified', 'the host alias decorates the filesystem spelling')
assert.equal(spelledRows['other.txt'].status, null, 'similar spellings without host evidence are not matched')
assert.ok(await spellings.evaluate(() => window.__ctl.dirCalls.includes('CaseDir')), 'the request uses the original directory spelling')
await spellings.close()

// A same-selector move can resolve independently in the directory and snapshot
// RPCs. Hold one side at a time: neither order may color a row from the old root.
const roots = await browser.newPage({ viewport: { width: 1000, height: 720 } })
watch(roots)
await boot(roots)
await openFiles(roots)
assert.equal((await readRows(roots))['README.md'].status, 'modified')
const rootB = '/fixture/b'
const rootC = '/fixture/c'
await roots.evaluate((sample) => {
  const ctl = window.__ctl
  ctl.snap = sample
  ctl.readRoot = sample.root
  ctl.tree[''] = [['README.md', false], ['only-b.txt', false]]
  ctl.snapshotGate = new Promise((resolve) => { ctl.releaseSnapshot = resolve })
  document.querySelector('.gp-files__refresh').click()
}, snap([change('README.md', 'untracked')], { root: rootB }))
await roots.getByRole('button', { name: 'only-b.txt' }).waitFor()
assert.equal((await readRows(roots))['README.md'].status, null, 'B listing must not use the still-visible A sample')
await roots.evaluate(() => { window.__ctl.releaseSnapshot(); delete window.__ctl.snapshotGate })
await roots.locator('.gp-files__entry[data-git-status="untracked"]').waitFor()
assert.equal((await readRows(roots))['README.md'].status, 'untracked', 'B re-lists and decorates under its own sample')

await roots.evaluate((sample) => {
  const ctl = window.__ctl
  ctl.snap = sample
  ctl.readRoot = sample.root
  ctl.tree[''] = [['README.md', false], ['only-c.txt', false], ['docs', true]]
  ctl.dirGate = new Promise((resolve) => { ctl.releaseDir = resolve })
  // The visibility signal asks the existing controller for a sample without
  // invoking Files refresh. The new root must itself trigger a root list.
  ctl.resumePage()
}, snap([change('README.md', 'added'), change('docs/guide.md', 'modified')], { root: rootC }))
await roots.waitForFunction((root) => document.querySelector('.gp-files__status-path')?.textContent.endsWith(root), rootC)
assert.equal(Object.values(await readRows(roots)).some((row) => row.status !== null), false, 'C sample must not decorate the old listing')
await roots.evaluate(() => { window.__ctl.releaseDir(); delete window.__ctl.dirGate })
await roots.getByRole('button', { name: 'only-c.txt' }).waitFor()
assert.equal((await readRows(roots))['README.md'].status, 'added')

await roots.evaluate((root) => { window.__ctl.dirRoots = { docs: root } }, rootB)
await expand(roots, 'docs')
assert.equal((await readRows(roots))['guide.md'].status, null, 'the root listing cannot vouch for a child on another root')
await roots.close()

// Same root and a different commit, learned after an immediate remount.
// The controller replays A initially, so checking the sticky cache only at
// mount would keep the obsolete child listing when the later sample says B.
const parked = await browser.newPage({ viewport: { width: 1000, height: 720 } })
watch(parked)
await boot(parked, { sample: snap([change('src/old.ts', 'modified')]) })
await openFiles(parked)
await expand(parked, 'src')
assert.equal((await readRows(parked))['old.ts'].status, 'modified')
await parked.evaluate((sample) => {
  const ctl = window.__ctl
  ctl.panel.unmount()
  ctl.snap = sample
  ctl.tree.src = [['replacement.ts', false]]
  ctl.mount()
}, snap([change('src/old.ts', 'deleted'), change('src/replacement.ts', 'untracked')], { head: 'next-head' }))
await openFiles(parked)
await parked.getByRole('button', { name: /old\.ts/ }).waitFor()
await parked.evaluate(() => {
  const ctl = window.__ctl
  ctl.dirGate = new Promise((resolve) => { ctl.releaseDir = resolve })
  ctl.resumePage()
})
await parked.waitForFunction(() => window.__ctl.dirCalls.filter((path) => path === '').length >= 3)
assert.equal((await readRows(parked))['old.ts'], undefined, 'late HEAD B discards cached A children instead of decorating them')
await parked.evaluate(() => { window.__ctl.releaseDir(); delete window.__ctl.dirGate })
await parked.getByRole('button', { name: /\bsrc\b/ }).waitFor()
await expand(parked, 'src')
assert.equal((await readRows(parked))['replacement.ts'].status, 'untracked', 'expanding shows and decorates the new child')
await parked.close()

const hidden = await browser.newPage({ viewport: { width: 1000, height: 720 } })
watch(hidden)
await boot(hidden)
await openFiles(hidden)
await hidden.evaluate(() => {
  document.querySelector('.gp-tabbar [aria-selected="false"]').click()
})
await hidden.locator('.gp-overview').waitFor()
const dirsBeforeHidden = await hidden.evaluate(() => window.__ctl.dirCalls.length)
await hidden.evaluate((sample) => {
  window.__ctl.snap = sample
  window.__ctl.tree[''] = [['after-hidden.txt', false]]
  window.__ctl.resumePage()
}, snap([change('after-hidden.txt', 'added')], { head: 'third-head' }))
// Observe the committed snapshot-driven invalidation in the mounted but hidden
// tree, not simply the fact that the snapshot request started.
await hidden.waitForFunction(() => document.querySelector('.gp-files__tree .gp-files__entry') === null)
assert.equal(await hidden.evaluate(() => window.__ctl.dirCalls.length), dirsBeforeHidden, 'a hidden Files tab does not re-list on an observed HEAD change')
await openFiles(hidden)
assert.equal((await readRows(hidden))['after-hidden.txt'].status, 'added')
assert.equal(await hidden.evaluate(() => window.__ctl.dirCalls.length), dirsBeforeHidden + 1)
await hidden.close()

// The response root is additive: an older host still lists files, but cannot
// establish that its rows came from the root described by the sample.
const oldHost = await browser.newPage({ viewport: { width: 1000, height: 720 } })
watch(oldHost)
await boot(oldHost)
await oldHost.evaluate(() => { window.__ctl.readRoot = undefined })
await openFiles(oldHost)
assert.equal((await readRows(oldHost))['README.md'].status, null)
const oldHostSnaps = await oldHost.evaluate(() => window.__ctl.snapCalls)
await oldHost.locator('.gp-files__refresh').click()
await oldHost.waitForFunction((before) => window.__ctl.snapCalls > before && !document.querySelector('.gp-files__refresh').disabled, oldHostSnaps)
assert.equal(await oldHost.evaluate(() => window.__ctl.snapCalls), oldHostSnaps + 1, 'a same-root refresh does not require a decoratable listing')
assert.equal((await readRows(oldHost))['README.md'].status, null, 'refresh does not infer a root the old host omitted')
await oldHost.close()

// Saved source gutter: no eager file reads, no extra width or copy text, and
// one logical row even when it wraps. Root/HEAD transitions never transplant
// old marks to similarly named source in a different checkout.
const source = await browser.newPage({ viewport: { width: 1000, height: 720 } })
watch(source)
const sourceRoot = FIRST.root
const initialHead = FIRST.head + 'a'.repeat(33)
const nextHead = '66378e2' + 'b'.repeat(33)
const longLine = 'wide text '.repeat(90) + 'end of line'
const content = `alpha\n${longLine}\nomega`
const changeFixture = [
  { kind: 'deleted', after: 0, count: 2 }, { kind: 'added', start: 1, count: 1 },
  { kind: 'modified', start: 2, count: 1 }, { kind: 'deleted', after: 2, count: 1 },
  { kind: 'deleted', after: 3, count: 3 },
]
await boot(source)
await source.evaluate(({ content, initialHead, changeFixture }) => {
  const ctl = window.__ctl
  const root = ctl.snap.root
  ctl.files = {
    'clean.txt': { root, content, lineChangesHead: initialHead, lineChanges: changeFixture },
    'README.md': { root, content: '# Rendered title\n', lineChangesHead: initialHead, lineChanges: [{ kind: 'added', start: 1, count: 1 }] },
    'empty.txt': { root, content: '', lineChangesHead: initialHead, lineChanges: [{ kind: 'deleted', after: 0, count: 4 }] },
    'virtual.txt': { root, content: Array.from({ length: 2200 }, (_, n) => `virtual row ${n + 1}`).join('\n'), lineChangesHead: initialHead,
      lineChanges: [{ kind: 'modified', start: 2200, count: 1 }, { kind: 'deleted', after: 2200, count: 1 }] },
    'legacy.txt': { content: 'legacy body' },
  }
  ctl.tree[''].push(...['empty.txt', 'virtual.txt', 'legacy.txt'].map((path) => [path, false]))
}, { content, initialHead, changeFixture })
await openFiles(source)
assert.equal(await source.evaluate(() => window.__ctl.fileCalls.length), 0, 'directory listing does not read file bodies or gutters')
const openBody = (path) => source.locator('.gp-files__tree').getByText(path, { exact: true }).click()
const code = source.locator('.gp-files__code')
const marks = code.getByRole('img')
const row = (n) => code.locator(`.gp-files__row[data-line="${n - 1}"]`)
await openBody('clean.txt')
await marks.last().waitFor()
const geometry = await code.evaluate((el) => {
  const rows = [...el.querySelectorAll('.gp-files__row')]
  const numbers = rows.map((row) => row.querySelector('.gp-diff-no'))
  const first = rows[0].getBoundingClientRect()
  const wrapped = rows[1].getBoundingClientRect()
  const start = el.querySelector('.gp-files__line-change--start').getBoundingClientRect()
  const between = el.querySelector('.gp-files__line-change--between').getBoundingClientRect()
  const end = el.querySelector('.gp-files__line-change--end').getBoundingClientRect()
  return { wrappedHeight: wrapped.height, rowHeight: first.height, wrappedBottom: wrapped.bottom, gapCenter: (between.top + between.bottom) / 2,
    startTop: start.top, firstTop: first.top, endBottom: end.bottom, lastBottom: rows[2].getBoundingClientRect().bottom,
    numbers: numbers.map((cell) => cell.textContent), widths: numbers.map((cell) => cell.getBoundingClientRect().width) }
})
assert.deepEqual(geometry.numbers, ['1', '2', '3'], 'line numbers stay visible without copied marker text')
assert.ok(geometry.wrappedHeight > geometry.rowHeight, 'the modified logical row genuinely wraps')
assert.equal(geometry.gapCenter, geometry.wrappedBottom, 'the deletion denotes the gap after all wrap fragments')
assert.equal(geometry.startTop, geometry.firstTop)
assert.equal(geometry.endBottom, geometry.lastBottom)
assert.equal(await marks.count(), 5)
assert.equal(await code.locator('button').count(), 0, 'decorations add no buttons')
assert.ok(await row(1).getByRole('img', { name: '新增第 1 行' }).count())
assert.ok(await row(2).getByRole('img', { name: '修改第 2 行' }).count())
assert.ok(await row(3).getByRole('img', { name: '第 3 行之后删除 3 行' }).count())
for (const [theme, tokens] of [['light', LIGHT], ['dark', DARK]]) {
  const styles = await code.evaluate((el, tokens) => {
    for (const [name, value] of Object.entries(tokens)) document.body.style.setProperty(name, value)
    const rows = [...el.querySelectorAll('.gp-files__row')].map((row) => {
      const cell = row.querySelector('.gp-diff-cell')
      const marker = row.querySelector('.gp-files__line-change--added,.gp-files__line-change--modified')
      const bounds = row.getBoundingClientRect()
      const codeBounds = cell.getBoundingClientRect()
      return { state: row.getAttribute('data-line-change'), fill: getComputedStyle(row).backgroundColor,
        shape: marker === null ? null : getComputedStyle(marker).clipPath,
        fullRow: codeBounds.right === bounds.right && codeBounds.bottom === bounds.bottom,
        overlay: getComputedStyle(cell).backgroundColor }
    })
    for (const name of Object.keys(tokens)) document.body.style.removeProperty(name)
    return rows
  }, tokens)
  assert.deepEqual(styles.map(({ state }) => state), ['added', 'modified', null])
  for (const info of styles.slice(0, 2)) {
    assert.notEqual(info.fill, 'rgba(0, 0, 0, 0)', `${theme}: changed row has a fill`)
    assert.equal(info.overlay, 'rgba(0, 0, 0, 0)', `${theme}: code doesn't cover the fill`)
    assert.ok(info.fullRow, `${theme}: fill reaches the source area's right edge and last wrap fragment`)
    assert.match(info.shape, /^polygon\(/)
  }
  assert.notEqual(styles[0].shape, styles[1].shape, `${theme}: addition and edit have different shapes, not just different colors`)
  assert.notEqual(styles[0].fill, styles[1].fill, `${theme}: addition and edit have different fills`)
  assert.equal(styles[2].fill, 'rgba(0, 0, 0, 0)', `${theme}: deletions only mark the gap, not its neighbor`)
}
await source.emulateMedia({ forcedColors: 'active' })
const forced = await marks.evaluateAll((nodes) => {
  const probe = document.createElement('div')
  probe.style.cssText = 'forced-color-adjust:none;color:CanvasText;background:Canvas'
  document.body.append(probe)
  const palette = { text: getComputedStyle(probe).color, canvas: getComputedStyle(probe).backgroundColor }
  probe.remove()
  return { palette, markers: nodes.map((node) => ({ fill: getComputedStyle(node).backgroundColor,
    shape: getComputedStyle(node).clipPath, adjust: getComputedStyle(node).forcedColorAdjust })) }
})
assert.notEqual(forced.palette.text, forced.palette.canvas)
assert.ok(forced.markers.every(({ fill, adjust }) => fill === forced.palette.text && adjust === 'none'))
assert.equal(new Set(forced.markers.map(({ shape }) => shape)).size, 3, 'all three shapes remain distinct in forced colors')
await source.emulateMedia({ forcedColors: 'none' })
assert.deepEqual(await source.evaluate(() => window.__ctl.fileCalls), [{ kind: 'file-content', path: 'clean.txt', includeLineChanges: true, expectedRoot: sourceRoot }])
await code.focus()
await source.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
assert.equal(await source.evaluate(() => document.getSelection().toString()), content, 'select all contains only the exact source, including line breaks')
const previousBody = await code.elementHandle()
await source.getByRole('button', { name: '全屏查看文件' }).click()
await source.locator('.gp-files__preview--full').waitFor()
assert.equal(await previousBody.evaluate((el) => el === document.querySelector('.gp-files__preview--full .gp-files__code')), true, 'fullscreen restyles the same source body')
assert.equal(await marks.count(), 5, 'reader keeps the gutter marks')
await source.keyboard.press('Escape')
await source.locator('.gp-files__preview--full').waitFor({ state: 'detached' })

await openBody('README.md')
await source.getByRole('heading', { name: 'Rendered title' }).waitFor()
assert.equal(await source.locator('.gp-files__line-change').count(), 0)
await source.getByRole('tab', { name: '源码' }).click()
await marks.first().waitFor()
await openBody('empty.txt')
await marks.first().waitFor()
assert.equal(await row(1).count(), 0, 'an empty body has no fabricated line numbers')
assert.ok(await marks.getAttribute('aria-label').then((label) => label.includes('4')))

await openBody('virtual.txt')
await code.locator('.gp-files__row').first().waitFor()
assert.ok(await code.locator('.gp-files__row').count() < 100, 'large source remains virtualized')
await code.evaluate((el) => { el.scrollTop = el.scrollHeight })
await row(2200).getByRole('img', { name: '修改第 2200 行' }).waitFor()
assert.equal(await row(2200).getAttribute('data-line-change'), 'modified', 'virtual rows retain the full-row tint')
assert.equal(await marks.count(), 2, 'the last virtual row has its own change and deletion marker')

await openBody('legacy.txt')
await code.getByText('legacy body').waitFor()
assert.equal(await marks.count(), 0, 'a reply without root and line metadata still opens as plain source')
const plainGutterWidth = await row(1).locator('.gp-diff-no').evaluate((el) => el.getBoundingClientRect().width)
await openBody('clean.txt')
await marks.last().waitFor()
assert.ok(geometry.widths.every((width) => width === plainGutterWidth), 'decorations never widen the existing gutter')

const switchHead = async (head) => source.evaluate((head) => {
  const ctl = window.__ctl
  ctl.snap = { ...ctl.snap, head: head.slice(0, 7) }
  ctl.files['clean.txt'] = { ...ctl.files['clean.txt'], lineChangesHead: head, lineChanges: [{ kind: 'modified', start: 3, count: 1 }] }
  ctl.resumePage()
}, head)
await source.locator('.gp-tabbar [aria-selected="false"]').first().click()
await source.locator('.gp-overview').waitFor()
const callsBeforeHead = await source.evaluate(() => window.__ctl.fileCalls.length)
await switchHead(nextHead)
await source.waitForFunction(() => document.querySelector('.gp-files__tree .gp-files__entry') === null)
assert.equal(await source.evaluate(() => window.__ctl.fileCalls.length), callsBeforeHead, 'hidden Files does not start a same-root HEAD refresh')
await openFiles(source)
await row(3).getByRole('img', { name: '修改第 3 行' }).waitFor()
assert.equal(await marks.count(), 1, 'a confirmed new HEAD invalidates the old set')
assert.equal(await source.evaluate(() => window.__ctl.fileCalls.length), callsBeforeHead + 1)

await source.evaluate(() => {
  window.__ctl.holdFile = true
  document.querySelector('.gp-files__refresh').click()
})
await source.waitForFunction(() => typeof window.__ctl.releaseFile === 'function')
await source.evaluate(({ rootB, nextHead }) => {
  const ctl = window.__ctl
  ctl.snap = { ...ctl.snap, root: rootB }
  ctl.readRoot = rootB
  ctl.tree[''].push(['only-b.txt', false])
  ctl.files['clean.txt'] = { root: rootB, content: 'checkout B source', lineChangesHead: nextHead, lineChanges: [{ kind: 'added', start: 1, count: 1 }] }
  ctl.resumePage()
}, { rootB, nextHead })
await source.getByRole('button', { name: 'only-b.txt' }).waitFor()
await openBody('clean.txt')
await code.getByText('checkout B source').waitFor()
await source.evaluate(() => window.__ctl.releaseFile())
await source.waitForFunction(() => window.__ctl.releasedFile && !document.querySelector('.gp-files__refresh').disabled)
assert.equal(await code.locator('.gp-diff-cell').textContent(), 'checkout B source', 'late A file reply did not replace same-named B source')
assert.equal(await marks.getAttribute('aria-label'), '新增第 1 行', 'late A reply did not carry its markers into B')
await source.close()

// A HEAD change while reading the rendered document must not replace its
// content or tear down an interactive HTML frame just to update hidden marks.
const rendered = await browser.newPage({ viewport: { width: 1000, height: 720 } })
watch(rendered)
await boot(rendered)
await rendered.evaluate(({ initialHead }) => {
  const ctl = window.__ctl
  ctl.tree[''].push(['preview.html', false])
  ctl.files = { 'preview.html': { root: ctl.snap.root, content: '<h1>Working preview</h1>', lineChangesHead: initialHead, lineChanges: [] } }
}, { initialHead })
await openFiles(rendered)
await rendered.locator('.gp-files__tree').getByText('preview.html', { exact: true }).click()
await rendered.getByRole('tab', { name: '渲染' }).click()
const renderedFrame = rendered.locator('.gp-files__preview iframe')
await renderedFrame.waitFor()
const savedFrame = await renderedFrame.elementHandle()
await rendered.evaluate(({ nextHead }) => {
  const ctl = window.__ctl
  ctl.snap = { ...ctl.snap, head: nextHead.slice(0, 7) }
  ctl.files['preview.html'] = { ...ctl.files['preview.html'], lineChangesHead: nextHead, lineChanges: [{ kind: 'modified', start: 1, count: 1 }] }
  ctl.tree[''].push(['head-arrived.txt', false])
  ctl.resumePage()
}, { nextHead })
await rendered.getByRole('button', { name: 'head-arrived.txt' }).waitFor()
assert.equal(await rendered.evaluate(() => window.__ctl.fileCalls.filter((q) => q.path === 'preview.html').length), 1)
assert.equal(await savedFrame.evaluate((el) => el === document.querySelector('.gp-files__preview iframe')), true)
await rendered.getByRole('tab', { name: '源码' }).click()
await rendered.getByRole('img', { name: '修改第 1 行' }).waitFor()
assert.equal(await rendered.evaluate(() => window.__ctl.fileCalls.filter((q) => q.path === 'preview.html').length), 2)
// Hold the explicit read while its parallel snapshot observes new HEAD. A
// background read cannot supersede the explicit action, even across modes.
await rendered.evaluate(({ initialHead }) => {
  const ctl = window.__ctl
  ctl.fileGates = []
  ctl.gateFiles = 'preview.html'
  ctl.snap = { ...ctl.snap, head: initialHead.slice(0, 7) }
  ctl.tree[''].push(['manual-head.txt', false])
  ctl.files['preview.html'] = { ...ctl.files['preview.html'], content: '<h1>Manual refresh result</h1>', lineChangesHead: initialHead }
  document.querySelector('.gp-files__refresh').click()
}, { initialHead })
await rendered.waitForFunction(() => window.__ctl.fileGates.length > 0)
await rendered.getByRole('button', { name: 'manual-head.txt' }).waitFor()
await rendered.getByRole('img', { name: '修改第 1 行' }).waitFor({ state: 'detached' })
await rendered.getByRole('tab', { name: '渲染' }).click()
await rendered.evaluate(() => window.__ctl.fileGates.forEach((resolve) => resolve()))
await rendered.frameLocator('.gp-files__preview iframe').getByRole('heading', { name: 'Manual refresh result' }).waitFor()
assert.equal(await rendered.evaluate(() => window.__ctl.fileGates.length), 1)
await rendered.close()

const retry = await browser.newPage({ viewport: { width: 1000, height: 720 } })
watch(retry)
await boot(retry)
await retry.evaluate(() => {
  const ctl = window.__ctl
  ctl.files = { 'clean.txt': { root: ctl.snap.root, content: 'plain text', lineChangesUnavailable: true } }
})
await openFiles(retry)
await retry.getByRole('button', { name: 'clean.txt' }).click()
await retry.locator('.gp-diff-cell').getByText('plain text').waitFor()
assert.equal(await retry.locator('.gp-files__line-change').count(), 0)
assert.equal(await retry.evaluate(() => window.__ctl.fileCalls.length), 1, 'the unavailable comparison never loops on the same HEAD')
await retry.evaluate(({ nextHead }) => {
  const ctl = window.__ctl
  ctl.snap = { ...ctl.snap, head: nextHead.slice(0, 7) }
  ctl.files['clean.txt'] = { root: ctl.snap.root, content: 'plain text', lineChangesHead: nextHead, lineChanges: [{ kind: 'modified', start: 1, count: 1 }] }
  ctl.resumePage()
}, { nextHead })
await retry.getByRole('img', { name: '修改第 1 行' }).waitFor()
assert.equal(await retry.evaluate(() => window.__ctl.fileCalls.length), 2, 'a new HEAD can recover an unavailable comparison')
await retry.close()

assert.deepEqual(errors, [], 'no console or page errors')
await browser.close()
console.log('e2e files-git-status.mjs: PASS')
