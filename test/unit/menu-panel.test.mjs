/**
 * The panel's dispatch: which platform target family a captured value becomes,
 * and what it carries. The browser's relative path must reach the platform as an
 * absolute one; an image pane must reach it as a data URL with no path at all.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { panelMenuOwner, MENU_KIND } from '../../lib/testkit.mjs'

const t = (key) => key

/** A `contextMenus` service that records the target it was asked to resolve. */
function recorder() {
  const asked = []
  const service = {
    register: () => () => {},
    notify: () => {},
    close: () => {},
    resolve: (target) => {
      asked.push(target)
      // One canned view per family, so the projection keeps the kind's own
      // entries and the assertions see a realistic group.
      const views = target.kind === 'directory'
        ? [
            { id: 'open-in-app.directory/reveal', label: 'Reveal' },
            { id: 'open-in-app.directory/copyPath', label: 'Copy path' },
          ]
        : [{ id: 'file-actions.image/copy', label: 'Copy image' }]
      return {
        source: { getSnapshot: () => views },
        ready: Promise.resolve(),
        select: () => {},
        dispose: () => {},
      }
    },
  }
  return { service, asked }
}

const FACTS = { isGit: false, revDiff: false, pathHistory: false }
const CALLBACKS = { compareRevision: () => {}, compareRef: () => {}, showHistory: () => {} }

function owner(service, browseRoot = '/work/repo', facts = FACTS) {
  return panelMenuOwner({
    env: () => ({ t, menus: service, facts }),
    browseRoot: () => browseRoot,
    identity: () => ({ sessionId: 's', repo: '' }),
    callbacks: () => CALLBACKS,
    repos: () => ({ commands: { fetch: () => {} }, facts: () => ({ canFetch: true }) }),
    observe: () => [],
  })
}

/** A panel showing one repository, with the menu owners' optional faces. */
function panel(service, { sessionId = 's', repo = '', browseRoot = '/work/repo', canFetch = true } = {}) {
  return panelMenuOwner({
    env: () => ({ t, menus: service, facts: FACTS }),
    browseRoot: () => browseRoot,
    identity: () => ({ sessionId, repo }),
    callbacks: () => CALLBACKS,
    repos: () => ({ commands: { fetch: () => {} }, facts: () => ({ canFetch }) }),
    observe: () => [],
  })
}

const identity = { sessionId: 's', owner: 'p', repo: '' }

/**
 * The two groups as the platform merges them: the borrowed (platform) entries
 * first, then the plugin's own. Both are contributions in their own right, which
 * is what keeps a slow platform from taking the plugin's entries with it.
 */
async function merged(owner, kind, value) {
  const signal = new AbortController().signal
  return [...await owner.borrowed(kind, value, signal), ...owner.own(kind, value)]
}

test('a file row asks the platform for the absolute path', async () => {
  const { service, asked } = recorder()
  await merged(owner(service), MENU_KIND.file, { ...identity, path: 'src/a.ts', root: null, ignored: false }, new AbortController().signal)
  assert.deepEqual(asked[0], { kind: 'file', value: { sessionId: 's', path: '/work/repo/src/a.ts' } })
})

test('a directory row asks the directory family', async () => {
  const { service, asked } = recorder()
  await merged(owner(service), MENU_KIND.directory, { ...identity, path: 'src', root: null, ignored: false }, new AbortController().signal)
  assert.equal(asked[0].kind, 'directory')
  assert.equal(asked[0].value.path, '/work/repo/src')
})

test('an image pane asks the image family with the data URL and no path', async () => {
  const { service, asked } = recorder()
  const actions = await merged(owner(service), MENU_KIND.image, {
    ...identity, url: 'data:image/png;base64,AA', name: 'logo@a1b2c3d.png', mediaType: 'image/png',
  }, new AbortController().signal)
  assert.deepEqual(asked[0], {
    kind: 'image',
    value: { url: 'data:image/png;base64,AA', name: 'logo@a1b2c3d.png', mediaType: 'image/png' },
  })
  assert.equal('path' in asked[0].value, false, 'no path: the picture is not a workspace file')
  assert.deepEqual(actions.map((a) => a.id), ['file-actions.image/copy'])
})

test('without the menu service a tree row resolves to nothing (its entries all need it)', async () => {
  // The platform group and the composer entry are both absent here: the group
  // needs the service, and the quote entry needs a composer this stub lacks.
  const actions = await merged(owner(undefined), 
    MENU_KIND.file, { ...identity, path: 'a.ts', root: null, ignored: false }, new AbortController().signal,
  )
  assert.deepEqual(actions.map((a) => a.id), [])
})

test('an image shows nothing without the menu service (its only group is the platform one)', async () => {
  const actions = await merged(owner(undefined), 
    MENU_KIND.image, { ...identity, url: 'data:image/png;base64,AA' }, new AbortController().signal,
  )
  assert.deepEqual(actions, [])
})

test('a value of the wrong family resolves to no actions instead of a wrong menu', async () => {
  const { service } = recorder()
  // An image value captured under the file kind: no root to resolve against.
  const actions = await merged(owner(service), MENU_KIND.file, { ...identity, url: 'data:,' }, new AbortController().signal)
  assert.deepEqual(actions, [])
})

test('a repository switch under an open menu resolves to nothing', async () => {
  const { service, asked } = recorder()
  const switched = panelMenuOwner({
    env: () => ({ t, menus: service, facts: FACTS }),
    browseRoot: () => '/work/repo',
    identity: () => ({ sessionId: 's', repo: 'other-repo' }),
    callbacks: () => CALLBACKS,
    observe: () => [],
  })
  const actions = await merged(switched, 
    MENU_KIND.file, { ...identity, repo: '', path: 'a.ts', root: null, ignored: false }, new AbortController().signal,
  )
  assert.deepEqual(actions, [])
  assert.deepEqual(asked, [], 'the platform is never even asked')
})

test('tag push revalidates the owner, real checkout, capability and displayed destinations at click time', () => {
  let active = true
  let live = identity
  let busy = false
  const capable = { root: '/work/repo', capabilities: { tagPush: true }, pushRemotes: ['origin'] }
  let snapshot = capable
  const fired = []
  const tag = { ...identity, name: 'v1', ref: 'refs/tags/v1', isTag: true, checkoutRoot: capable.root }
  const panel = panelMenuOwner({
    env: () => ({ t, facts: FACTS }), callbacks: () => CALLBACKS,
    identity: () => live, snapshot: () => snapshot, active: () => active,
    overview: () => ({ commands: { pushTag: (_row, name, remotes) => fired.push({ name, remotes }) }, facts: () => ({ busy }) }),
  })
  const resolve = () => panel.own(MENU_KIND.branch, tag).find((a) => a.id === 'push-tag')
  const open = resolve()
  assert.ok(open)
  for (const changed of [null, { ...capable, root: '/elsewhere' }, { ...capable, pushRemotes: ['backup'] }, { ...capable, capabilities: {} }, { ...capable, pushRemotes: [] }]) {
    snapshot = changed
    void open.run()
    if (changed?.pushRemotes?.[0] !== 'backup') assert.equal(resolve(), undefined)
  }
  snapshot = capable
  for (const moved of [{ ...identity, repo: 'nested' }, { ...identity, sessionId: 'other' }]) {
    live = moved
    assert.equal(resolve(), undefined)
    void open.run()
  }
  live = identity
  active = false
  assert.equal(resolve(), undefined)
  void open.run()
  active = true
  busy = true
  assert.equal(resolve().disabled, true)
  void open.run()
  assert.deepEqual(fired, [])
  busy = false
  void open.run()
  assert.deepEqual(fired, [{ name: 'v1', remotes: ['origin'] }])
})

test('a browse-root switch under an open menu resolves to nothing', async () => {
  const { service, asked } = recorder()
  const moved = panelMenuOwner({
    env: () => ({ t, menus: service, facts: FACTS }),
    browseRoot: () => '/work/other',
    identity: () => ({ sessionId: 's', repo: '' }),
    callbacks: () => CALLBACKS,
    observe: () => [],
  })
  const actions = await merged(moved, 
    MENU_KIND.file, { ...identity, path: 'a.ts', root: '/work/repo', ignored: false }, new AbortController().signal,
  )
  assert.deepEqual(actions, [])
  assert.deepEqual(asked, [])
})

test('an unresolved root (null) still asks the platform: the tree may not know its root yet', async () => {
  const { service, asked } = recorder()
  const actions = await merged(owner(service), 
    MENU_KIND.file, { ...identity, path: 'a.ts', root: null, ignored: false }, new AbortController().signal,
  )
  // The browser contributes nothing of its own without a composer; the platform
  // group is still asked, resolved against the panel's browse root.
  assert.deepEqual(asked, [{ kind: 'file', value: { sessionId: 's', path: '/work/repo/a.ts' } }])
  assert.deepEqual(actions.map((a) => a.id), [], 'this stub offers no file views')
})

test('a session switch under an open menu resolves to nothing', async () => {
  const { service } = recorder()
  const other = panelMenuOwner({
    env: () => ({ t, menus: service, facts: FACTS }),
    browseRoot: () => '/work/repo',
    identity: () => ({ sessionId: 'other-session', repo: '' }),
    callbacks: () => CALLBACKS,
    observe: () => [],
  })
  const actions = await merged(other, 
    MENU_KIND.file, { ...identity, path: 'a.ts', root: null, ignored: false }, new AbortController().signal,
  )
  assert.deepEqual(actions, [])
})

test('a repository row asks the platform for the row\'s own absolute root', async () => {
  const { service, asked } = recorder()
  const actions = await merged(owner(service), 
    MENU_KIND.repos, { ...identity, repo: 'apps/cli', root: '/work/apps/cli' }, new AbortController().signal,
  )
  assert.deepEqual(asked[0], {
    kind: 'directory',
    value: { sessionId: 's', path: '/work/apps/cli' },
  }, 'the platform directory family, addressed by the row absolute root')
  assert.deepEqual(actions.map((a) => a.id), [
    'open-in-app.directory/reveal', 'open-in-app.directory/copyPath', 'fetch-remote',
  ])
})

test('a repository row survives a repository pick inside the panel', async () => {
  const { service, asked } = recorder()
  // The panel moved to another checkout after the row was captured: a chooser
  // row still names its own root, so its menu stays valid.
  const switched = panel(service, { repo: 'other' })
  const actions = await merged(switched, 
    MENU_KIND.repos, { ...identity, repo: 'apps/cli', root: '/work/apps/cli' }, new AbortController().signal,
  )
  assert.equal(asked.length, 1)
  assert.ok(actions.length > 0)
})

test('a repository row without a root resolves to nothing', async () => {
  const { service, asked } = recorder()
  const actions = await merged(owner(service), 
    MENU_KIND.repos, { ...identity, repo: '', root: '' }, new AbortController().signal,
  )
  assert.deepEqual(actions, [])
  assert.deepEqual(asked, [], 'an unknown root is never sent to the platform')
})

test('a session switch still empties a repository row', async () => {
  const { service } = recorder()
  const actions = await merged(panel(service, { sessionId: 'other' }), 
    MENU_KIND.repos, { ...identity, repo: 'apps/cli', root: '/work/apps/cli' }, new AbortController().signal,
  )
  assert.deepEqual(actions, [])
})

test('a change action keeps its Git root while the old entries survive a vanished row', async () => {
  let active = true
  let snapshot = { root: '/work/git', changes: [{ path: 'a.ts', staged: false, isDirectory: false }] }
  const calls = []
  const reviewed = []
  const commands = { openDiff: (...args) => calls.push(args), stage: () => {}, openDiscard: () => {}, openReview: (path) => reviewed.push(path) }
  const face = panelMenuOwner({
    env: () => ({ t, facts: FACTS }),
    browseRoot: () => '/work/independent-browser',
    identity: () => identity,
    snapshot: () => snapshot,
    active: () => active,
    callbacks: () => CALLBACKS,
    changes: () => ({ commands, facts: () => ({ busy: false }), pick: () => new Set() }),
    observe: () => [],
  })
  const value = { ...identity, path: 'a.ts', staged: false, checkoutRoot: '/work/git' }
  const actions = face.own(MENU_KIND.change, value)
  assert.deepEqual(actions.map((a) => a.id), ['open-diff', 'open-review', 'stage', 'discard'], 'an independent browse root does not invalidate a Git change')
  await actions[0].run()
  assert.deepEqual(calls, [['a.ts', false]])
  snapshot = { ...snapshot, root: '/work/other' }
  await actions[0].run()
  assert.equal(calls.length, 1, 'captured actions cannot move to the new Git root')
  assert.deepEqual(face.own(MENU_KIND.change, value), [])
  snapshot = { root: '/work/git', changes: [] }
  const withoutRow = face.own(MENU_KIND.change, value)
  assert.deepEqual(withoutRow.map((a) => a.id), ['open-diff', 'stage', 'discard'], 'a stale or vanished row keeps the entries that never needed it')
  await withoutRow[0].run()
  assert.equal(calls.length, 2, 'open diff acts on the captured path, not on a fresh list membership')
  const capturedReview = actions.find((a) => a.id === 'open-review')
  await capturedReview.run()
  assert.deepEqual(reviewed, [], 'a captured review entry refuses once its row is gone')
  await actions[0].run()
  assert.equal(calls.length, 3)
  snapshot = { root: '/work/git', changes: [{ path: 'a.ts', staged: true }] }
  assert.deepEqual(face.own(MENU_KIND.change, value).map((a) => a.id), ['open-diff', 'stage', 'discard'], 'the other side is not the captured row')
  snapshot = { root: '/work/git', changes: [{ path: 'a.ts', staged: false }] }
  active = false
  await withoutRow[0].run()
  assert.equal(calls.length, 3, 'an unmounted owner cannot dispatch')
  assert.deepEqual(face.own(MENU_KIND.change, value), [])
  active = true
  snapshot = null
  assert.deepEqual(face.own(MENU_KIND.change, value), [])
})

test('a change borrows only the official sidebar action for its captured Git path', async () => {
  const asked = []
  const selected = []
  let snapshot = { root: 'C:\\checkout with spaces', changes: [{ path: '新目录/new.ts', staged: true, isDirectory: false }] }
  let active = true
  const service = { resolve: (target) => {
    asked.push(target)
    return { ready: Promise.resolve(), source: { getSnapshot: () => [
      { id: 'open-in-app.file/sidebar', label: 'Sidebar', disabled: false, icon: { key: 'official.sidebar' } },
      { id: 'open-in-app.file/float', label: 'Float' },
    ] }, select: (id) => selected.push(id), dispose: () => {} }
  } }
  const face = panelMenuOwner({
    env: () => ({ t, menus: service, facts: FACTS }), browseRoot: () => '/unrelated/files',
    identity: () => ({ ...identity, repo: 'linked' }), snapshot: () => snapshot, active: () => active,
    observe: () => [],
  })
  const value = { ...identity, repo: 'linked', path: '新目录/new.ts', staged: true, checkoutRoot: snapshot.root }
  const [action] = await face.borrowed(MENU_KIND.change, value, new AbortController().signal)
  assert.deepEqual(asked[0], { kind: 'file', value: { sessionId: 's', path: 'C:\\checkout with spaces\\新目录\\new.ts' } })
  assert.equal(action.id, 'open-in-app.file/sidebar')
  assert.equal(action.label, 'menu.viewFile')
  assert.deepEqual(action.icon, { key: 'official.sidebar' })
  await action.run()
  assert.deepEqual(selected, ['open-in-app.file/sidebar'])
  snapshot = { ...snapshot, root: 'C:\\other' }
  await action.run()
  assert.equal(selected.length, 1)
  snapshot = { ...snapshot, root: value.checkoutRoot, changes: [{ ...snapshot.changes[0], isDirectory: true }] }
  assert.deepEqual(await face.borrowed(MENU_KIND.change, value, new AbortController().signal), [], 'directory folding is not a file')
  snapshot = { ...snapshot, changes: [{ ...snapshot.changes[0], isDirectory: false }] }
  active = false
  await action.run()
  assert.equal(selected.length, 1, 'unmounted owner cannot dispatch')
})

test('a change is discarded when the Git root moves while the official menu is preparing', async () => {
  let release
  const ready = new Promise((resolve) => { release = resolve })
  let snapshot = { root: '/git', changes: [{ path: 'a.ts', staged: false, isDirectory: false }] }
  let asked = 0
  const menus = { resolve: () => { asked += 1; return { ready, source: { getSnapshot: () => [{ id: 'open-in-app.file/sidebar', label: 'Sidebar' }] }, dispose: () => {} } } }
  const face = panelMenuOwner({
    env: () => ({ t, menus }),
    identity: () => identity, snapshot: () => snapshot, active: () => true,
  })
  const pending = face.borrowed(MENU_KIND.change, { ...identity, path: 'a.ts', staged: false, checkoutRoot: '/git' }, new AbortController().signal)
  assert.equal(asked, 1, 'the asynchronous official query really started')
  snapshot = { ...snapshot, root: '/new' }
  release()
  assert.deepEqual(await pending, [])
})

test('a formerly ordinary change row cannot open review after becoming a folded directory', async () => {
  const reviewed = []
  let snapshot = { root: '/git', changes: [{ path: 'a.ts', staged: false, isDirectory: false }] }
  const face = panelMenuOwner({
    env: () => ({ t, facts: FACTS }), identity: () => identity, snapshot: () => snapshot, active: () => true,
    callbacks: () => CALLBACKS,
    changes: () => ({ commands: { openDiff: () => {}, openReview: (path) => reviewed.push(path), stage: () => {}, openDiscard: () => {} }, facts: () => ({ busy: false }), pick: () => new Set() }),
  })
  const value = { ...identity, path: 'a.ts', staged: false, checkoutRoot: '/git' }
  const action = face.own(MENU_KIND.change, value).find((action) => action.id === 'open-review')
  assert.ok(action)
  snapshot = { ...snapshot, changes: [{ ...snapshot.changes[0], isDirectory: true }] }
  await action.run()
  assert.deepEqual(reviewed, [])
  assert.ok(!face.own(MENU_KIND.change, value).some((action) => action.id === 'open-review'))
})
