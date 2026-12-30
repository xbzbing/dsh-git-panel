/**
 * Plugin contract tests: the built host and client bundles honor the dsh
 * loader contracts.
 *
 *  - host: default export is an object plugin ({ apply, inject, Config }) that
 *    constructs the service; the service declares the
 *    subprocess/sessions/sessionPersistence injects and carries @Remote markers.
 *  - client: the bundle is a window.__ModuleLoader__.load({ id, factory })
 *    registration whose factory returns { apply, inject }, inject declares
 *    only the services apply() uses, and apply() registers both the
 *    conversation.view panel and the marker's two slots (conversation.input.left
 *    and conversation.input.dock).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import vm from 'node:vm'
import * as host from '../../lib/host/index.js'
import { MENU_ICONS } from '../../lib/testkit.mjs'

test('host bundle exports the plugin object + GitPanelService', () => {
  const plugin = host.default
  assert.equal(typeof plugin.apply, 'function', 'default export is an object plugin')
  // Fiber display name: it matches the cordis.patch.yml row id so logs such as
  // "service ... has been registered at <git-panel>" point at the right row.
  assert.equal(plugin.name, 'git-panel')
  assert.equal(typeof host.GitPanelService, 'function', 'the service class is still exported')
  assert.equal(host.GitPanelService.name, 'GitPanelService')
  assert.ok(plugin.Config !== undefined, 'the plugin object carries the config schema')
  for (const dep of ['subprocess', 'sessions', 'sessionPersistence']) {
    assert.ok(host.GitPanelService.inject.includes(dep), `static inject must include ${dep}`)
    assert.ok(plugin.inject.includes(dep), `plugin inject must include ${dep}`)
  }
  assert.equal(host.SERVICE_KEY, 'dbGitPanel')
  // Pure endpoint functions are re-exported for standalone use / testing.
  assert.equal(typeof host.runAction, 'function')
  assert.equal(typeof host.runQuery, 'function')
  assert.equal(typeof host.snapshotForSession, 'function')
  assert.equal(typeof host.readVersionInfo, 'function')
  assert.equal(typeof host.checkLatestVersion, 'function')
  assert.equal(typeof host.compareVersions, 'function')
})

test('hideComposer is declared volatile with an off default', () => {
  // The settings mirror projects only volatile fields, and the client reads
  // this one from the mirror: dropping `.volatile()` (or renaming the key)
  // would hide the switch and the marker with every other test still green.
  const field = host.default.Config.dict.hideComposer
  assert.ok(field !== undefined, 'the config schema declares hideComposer')
  assert.equal(field.meta.volatile, true, 'the settings host only projects volatile fields')
  assert.equal(field.meta.default, false, 'the switch is off unless the profile opts in')
})

test('markerPosition and markerContent are declared volatile with the toolbar defaults', () => {
  // The settings mirror projects only volatile fields: dropping `.volatile()`
  // (or renaming a key) would hide the rows and the live preference with every
  // other test still green. The defaults keep the original toolbar marker.
  const position = host.default.Config.dict.markerPosition
  const content = host.default.Config.dict.markerContent
  assert.ok(position !== undefined, 'the config schema declares markerPosition')
  assert.ok(content !== undefined, 'the config schema declares markerContent')
  assert.equal(position.meta.volatile, true, 'markerPosition is projected into the settings mirror')
  assert.equal(content.meta.volatile, true, 'markerContent is projected into the settings mirror')
  assert.equal(position.meta.default, 'inline', 'the default position stays in the input bar')
  assert.equal(content.meta.default, 'full', 'the default content stays repository + branch')
})

// The host publishes its endpoints through typert's SRC reflection: the Gateway
// reads each method's parameter list out of its source text, so the parameter
// NAMES are the wire argument keys and a signature it cannot derive is refused
// before the body runs (dsh `packages/api/gateway/src/index.ts`,
// `methodParameterNames`). Three ways to break that are invisible to
// TypeScript, and each one breaks every affected endpoint:
//   - renaming a parameter renames the wire key, while the client sends a fixed
//     `{ args: { request } }` payload;
//   - destructuring, a default value or a rest parameter makes the method
//     unbindable;
//   - `signal` must be the final parameter wherever it is accepted.
// Running against `lib/host` also pins the "host output is never minified" rule:
// minification renames parameters and would take down all seven endpoints.
test('host endpoints keep the typert SRC wire contract', () => {
  const EXPECTED = {
    snapshot: ['request', 'signal'],
    run: ['request', 'signal'],
    query: ['request', 'signal'],
    suggest: ['request', 'signal'],
    version: ['request'],
    openFile: ['request'],
    writeFile: ['request'],
  }
  // The shared constant is the type the client's invoke() accepts, so the two
  // halves cannot list different endpoints.
  assert.deepEqual([...host.REMOTE_METHODS], Object.keys(EXPECTED), 'REMOTE_METHODS is the single endpoint list')
  const proto = host.GitPanelService.prototype
  for (const [endpoint, params] of Object.entries(EXPECTED)) {
    const fn = proto[endpoint]
    assert.equal(typeof fn, 'function', `${endpoint} must stay a prototype method`)
    const list = /^[^(]*\(([^)]*)\)/.exec(Function.prototype.toString.call(fn))?.[1] ?? ''
    const raws = list.split(',').map((part) => part.trim()).filter(Boolean)
    for (const raw of raws) {
      assert.ok(!raw.includes('='), `${endpoint}: '${raw}' must not carry a default (SRC rejects it)`)
      assert.ok(!/[{[]/.test(raw), `${endpoint}: '${raw}' must not destructure (SRC rejects it)`)
      assert.ok(!raw.startsWith('...'), `${endpoint}: '${raw}' must not be a rest parameter (SRC rejects it)`)
    }
    assert.deepEqual(raws, params, `${endpoint} wire arguments (the client sends { args: { request } })`)
  }
})

// The shipped host half is a plain ESM package: one js per src/host module plus
// its declaration, and the pure src/shared modules it imports. Every relative
// import must therefore resolve to a file that is actually shipped — a missing
// sibling breaks the runtime import and the published type declarations at the
// same time.
test('shipped host and shared trees resolve every relative import', () => {
  const roots = ['host', 'shared'].map((name) => new URL(`../../lib/${name}/`, import.meta.url))
  const files = roots.flatMap((root) => readdirSync(root)
    .filter((file) => file.endsWith('.js') || file.endsWith('.d.ts'))
    .map((file) => new URL(file, root)))
  const specifier = /(?:from\s*|import\s*\(\s*)['"](\.[^'"]+)['"]/g
  const missing = []
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(specifier)) {
      const target = new URL(match[1].split(/[?#]/, 1)[0], file)
      const candidates = [target, new URL(`${target.href}.js`), new URL(`${target.href}.d.ts`)]
      if (!candidates.some((candidate) => existsSync(candidate))) missing.push(`${file.pathname} -> ${match[1]}`)
    }
  }
  assert.deepEqual(missing, [], 'every relative import must point at a shipped file')
})

// N15: the config values hard-coded in cordis.patch.yml must match the host's
// DEFAULT_CONFIG, or a default change silently drifts from the shipped row.
test('cordis.patch.yml config matches DEFAULT_CONFIG', () => {
  const patch = readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8')
  const num = (key) => Number(new RegExp(`${key}:\\s*(\\d+)`).exec(patch)?.[1])
  for (const key of ['timeoutMs', 'maxBytes', 'maxChanges', 'refreshIntervalMs']) {
    assert.equal(num(key), host.DEFAULT_CONFIG[key], `${key} in patch must equal DEFAULT_CONFIG`)
  }
})

/** One React/react-dom stub, shared by every client-factory test. */
function sandboxRequire(primitives = { MarkdownText: () => ({}) }) {
  return (spec) => {
    if (spec === 'react') return { createElement: () => ({}), useState: () => [null, () => {}], useEffect: () => {}, useRef: () => ({ current: null }), useMemo: (f) => f(), useCallback: (f) => f, useLayoutEffect: () => {}, memo: (c) => c, Fragment: 'fragment', createContext: (value) => ({ _value: value, Provider: 'provider' }), useContext: () => undefined }
    if (spec === 'react-dom') return { createPortal: () => ({}) }
    if (spec === 'react/jsx-runtime') return { jsx: () => ({}), jsxs: () => ({}), Fragment: 'fragment' }
    if (spec === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error('unexpected require: ' + spec)
  }
}

function loadClient() {
  const code = readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8')
  let handoff = null
  const sandbox = {
    window: { __ModuleLoader__: { load: (h) => { handoff = h } } },
    document: {
      querySelector: () => null,
      createElement: () => ({ dataset: {}, appendChild() {}, remove() {} }),
      head: { querySelector: () => null, appendChild() {} },
      // The client marks <html> for the Git tab's composer switch.
      documentElement: { setAttribute: () => {}, removeAttribute: () => {} },
    },
    require: sandboxRequire(),
    Object, Symbol, console, Array, JSON, Date, Set, Map,
  }
  vm.createContext(sandbox)
  vm.runInContext(code, sandbox)
  assert.ok(handoff, 'client bundle must call window.__ModuleLoader__.load')
  return handoff
}

test('client bundle is a ModuleLoader registration with id dsh-git-panel', () => {
  const handoff = loadClient()
  assert.equal(handoff.id, '@xbzbing/dsh-git-panel')
  assert.equal(typeof handoff.factory, 'function')
})

// The three install-identity strings must stay equal, or the composed tree
// skips the row (name mismatch) or the client registration misses its graph
// row — either way the panel disappears (the 0.1.0 npm-install regression).
test('install identity is consistent across manifest, patch row, bundle id', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  const patch = readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8')
  const handoff = loadClient()
  const rowName = /name:\s*['"]?([^\s'"]+)/.exec(patch)?.[1]
  assert.equal(pkg.name, '@xbzbing/dsh-git-panel')
  assert.equal(rowName, pkg.name, 'cordis.patch.yml row name must equal package name')
  assert.equal(handoff.id, pkg.name, 'ModuleLoader registration id must equal package name')
  // `dsh.client.inject` names client PACKAGE rows — dsh uses the edges to order
  // factory arrival — so it is not where a platform seed is declared. Seeds
  // (react, react-dom, @deepseek-ai/dsh-client-ui-primitives) resolve through the
  // shell's frozen module table, which is why build.mjs keeps the whole
  // `@deepseek-ai/*` scope external. A seed name here would be a dead edge: dsh
  // skips an unknown package row, so it can never order anything (ADR-0032).
  assert.deepEqual([...pkg.dsh.client.inject].sort(), [
    '@deepseek-ai/dsh-api-workspace-controller',
    '@deepseek-ai/dsh-client-connection',
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-context-menu',
    '@deepseek-ai/dsh-client-ui-conversation',
    '@deepseek-ai/dsh-client-ui-sidebar-right',
  ], 'inject declares client package rows only, never a platform seed')
})

test('compatibility metadata does not advertise pre-admission releases', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.engines.dsh, pkg.dsh.compatibility.dsh,
    'engines.dsh and the plugin compatibility range are the same admission range')
  assert.equal(pkg.dsh.compatibility.dshReleases, undefined,
    'no stale per-release compatible claims outside the admitted range')
})

test('client factory returns a plugin with apply + inject', () => {
  const handoff = loadClient()
  const plugin = handoff.factory(sandboxRequire())
  assert.equal(typeof plugin.apply, 'function')
  assert.ok(Array.isArray(plugin.inject))
  // inject declares exactly the services apply() consumes — no more, no less.
  assert.deepEqual([...plugin.inject].sort(), ['connection', 'locale', 'slots'])
})

test('apply registers the conversation.view panel and both marker slots', () => {
  const handoff = loadClient()
  const plugin = handoff.factory(sandboxRequire())
  const registered = []
  const namespaces = []
  const ctx = {
    get: () => undefined,
    effect: (cb) => { try { cb() } catch { /* ignore */ } },
    on: () => () => {},
    inject: (_deps, cb) => cb(ctx),
    slots: {
      inject: (_name, provider) => provider(),
      register: (reg) => { registered.push(reg.name); return () => {} },
    },
    locale: { register: (ns) => { namespaces.push(ns); return () => {} }, bind: () => (k) => k },
  }
  plugin.apply(ctx)
  assert.ok(registered.includes('conversation.view'), 'panel slot registered')
  assert.ok(registered.includes('conversation.input.left'), 'marker slot registered')
  assert.ok(registered.includes('conversation.input.dock'), 'above-composer marker slot registered')
  // The two halves meet on one name: the client registers its dictionaries
  // (and prefixes every RPC endpoint) with the host's service key.
  assert.deepEqual([...new Set(namespaces)], [host.SERVICE_KEY], 'client namespace equals the host service key')
})

/** Exercise the shipped apply → deferred mount → keyed slot registration chain,
 * not just registerMenuIcons' ability to accept an arbitrary override. */
function mountedMenuIcons(primitives) {
  const plugin = loadClient().factory(sandboxRequire(primitives))
  const icons = new Map()
  const disposers = []
  const ctx = {
    get: (key) => key === 'contextMenus' ? { register: () => () => {} } : undefined,
    effect: (cb) => { const off = cb(); if (typeof off === 'function') disposers.push(off) },
    on: () => () => {},
    inject: (_deps, cb) => cb(ctx),
    slots: {
      inject: (_name, provider) => provider(),
      register: (reg, component) => {
        if (reg.name === 'contextMenu.icon') icons.set(reg.key, component)
        return () => { if (reg.name === 'contextMenu.icon') icons.delete(reg.key) }
      },
    },
    locale: { register: () => () => {}, bind: () => (k) => k },
  }
  plugin.apply(ctx)
  return { icons, dispose: () => { for (const off of disposers.reverse()) off() } }
}

test('shipped menu mount registers the platform review glyph and releases its slots', () => {
  const platformGlyph = () => null
  const mounted = mountedMenuIcons({ IconFilesDiffOutlineRegular: platformGlyph })
  assert.equal(mounted.icons.get(MENU_ICONS.review), platformGlyph,
    'apply must pass REVIEW_GLYPH to the review key, not leave its fallback')
  assert.deepEqual([...mounted.icons.keys()].sort(), Object.values(MENU_ICONS).sort())
  assert.notEqual(mounted.icons.get(MENU_ICONS.review), mounted.icons.get(MENU_ICONS.quote))
  mounted.dispose()
  assert.equal(mounted.icons.size, 0, 'plugin teardown releases the keyed icon registrations')
})

test('shipped menu mount without the platform glyph keeps review distinct from quote and diff', () => {
  const mounted = mountedMenuIcons({})
  assert.equal(typeof mounted.icons.get(MENU_ICONS.review), 'function')
  assert.notEqual(mounted.icons.get(MENU_ICONS.review), mounted.icons.get(MENU_ICONS.quote),
    'glyph availability cannot make the review entry look like a composer quote')
  assert.notEqual(mounted.icons.get(MENU_ICONS.review), mounted.icons.get(MENU_ICONS.changes))
  mounted.dispose()
})

// DSH STORE's catalog automation blocks install when an install-time lifecycle
// script is present: the shipped tree (npm pack output, not the git repo)
// carries a prebuilt lib/, so no build must run during `npm install` / git
// install. Keep build under an explicit script the author runs by hand; the
// release workflow packs lib/ and scripts/assert-pack.mjs checks the tarball.
test('no install-time lifecycle scripts are declared', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  const installHooks = ['preinstall', 'install', 'postinstall', 'prepare', 'prepublish', 'prepublishOnly', 'prepack', 'postpack']
  for (const hook of installHooks) {
    assert.equal(pkg.scripts?.[hook], undefined, `${hook} must not run during install; build lib/ by hand before release`)
  }
  // The build entry stays available as an explicit, author-invoked script.
  assert.equal(pkg.scripts.build, 'node build.mjs', 'build remains an explicit script')
})

test('package metadata ships every UI language and names its detail document', async () => {
  const { DICTIONARIES } = await import('../../lib/testkit.mjs')
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  const files = new Set(pkg.files)
  for (const id of Object.keys(DICTIONARIES)) {
    const meta = JSON.parse(readFileSync(new URL(`../../locale/${id}.json`, import.meta.url), 'utf8')).meta
    assert.ok(typeof meta.title === 'string' && meta.title !== '', `${id}: title`)
    assert.ok(typeof meta.description === 'string' && meta.description !== '', `${id}: description`)
    if (meta.detail === undefined) continue
    // The plugin page reads meta.detail along the language chain; the file
    // must ship in the tarball and be a package-relative Markdown path.
    assert.match(meta.detail, /^[^/\\:][^\\:]*\.md$/, `${id}: detail is a package-relative Markdown path`)
    assert.ok(files.has(meta.detail), `${id}: ${meta.detail} ships in package.json files`)
    assert.ok(existsSync(new URL(`../../${meta.detail}`, import.meta.url)), `${id}: ${meta.detail} exists`)
  }
  // DSH resolves every locale file through the package exports map; one that
  // is not exported fails the whole metadata read on the plugin page.
  const shipped = readdirSync(new URL('../../locale/', import.meta.url)).filter((f) => f.endsWith('.json'))
  for (const f of shipped) assert.equal(pkg.exports[`./locale/${f}`], `./locale/${f}`, `locale/${f} is exported`)
  assert.deepEqual(shipped.map((f) => f.slice(0, -5)).sort(), Object.keys(DICTIONARIES).sort(), 'one locale file per UI language')
  // Every UI language names its own detail document.
  for (const id of Object.keys(DICTIONARIES)) {
    const meta = JSON.parse(readFileSync(new URL(`../../locale/${id}.json`, import.meta.url), 'utf8')).meta
    assert.equal(meta.detail, `docs/details/DETAIL.${id}.md`, `${id} names its own detail document`)
  }
})

test('the detail documents load their images from absolute URLs', () => {
  // The plugin page renders README images from inside the package or from an
  // http(s) URL only; docs/ assets do not ship, so a relative image never loads.
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  const details = readdirSync(new URL('../../docs/details/', import.meta.url)).filter((f) => f.endsWith('.md'))
  for (const doc of ['README.md', 'README.en.md', ...details.map((f) => `docs/details/${f}`)]) {
    const text = readFileSync(new URL(`../../${doc}`, import.meta.url), 'utf8')
    const images = [...text.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)].map((m) => m[1])
    if (doc.startsWith('README')) assert.ok(images.length > 0, `${doc} has images`)
    for (const src of images) {
      const shipped = pkg.files.some((entry) => src === entry || src.startsWith(entry.replace(/\/?$/, '/')))
      assert.ok(/^https:\/\//.test(src) || shipped, `${doc}: ${src} must be an https URL or a shipped file`)
    }
  }
})
