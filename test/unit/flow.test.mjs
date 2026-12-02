/**
 * Git Flow's pure decisions: which flow a branch belongs to, which long-lived
 * branch it starts on and lands in, which menu entries are offered, and the
 * default tag a finished release / hotfix proposes. No renderer involved.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  detectFlowBranch, flowBranchName, defaultTagName, flowBases, flowMainlines, finishTarget, finishTargets, startBase,
  flowMenuItems, nextFlowVersion, parseFlowVersion, flowLane, startFlowPreview, finishFlowPreview,
  flowPreviewChain, flowPreviewRemotes, flowWorktreePath, flowRepoContext, FLOW_WORKTREE_POOL,
} from '../../lib/testkit.mjs'

const BRANCHES = ['main', 'develop', 'feature/login', 'release/1.2.0']

test('a branch belongs to a flow by its prefix', () => {
  assert.deepEqual(detectFlowBranch('feature/login'), { kind: 'feature', name: 'login' })
  assert.deepEqual(detectFlowBranch('hotfix/1.2.1'), { kind: 'hotfix', name: '1.2.1' })
  assert.deepEqual(detectFlowBranch('release/1.2.0'), { kind: 'release', name: '1.2.0' })
})

test('plain and prefix-only names belong to no flow', () => {
  assert.equal(detectFlowBranch(null), null)
  assert.equal(detectFlowBranch('main'), null)
  assert.equal(detectFlowBranch('feature/'), null)
  assert.equal(detectFlowBranch('feat/login'), null)
})

test('a flow name is folded into its full branch', () => {
  assert.equal(flowBranchName('feature', 'login'), 'feature/login')
  assert.equal(flowBranchName('hotfix', ' 1.2.1 '), 'hotfix/1.2.1')
})

test('unsafe names are refused before they reach the wire', () => {
  for (const bad of ['', '   ', 'a b', 'a..b', '-x', '/x', 'x/', 'x.lock', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', 'a@{b']) {
    assert.equal(flowBranchName('feature', bad), null, `must refuse ${JSON.stringify(bad)}`)
  }
  assert.equal(flowBranchName('feature', '修复/登录'), 'feature/修复/登录')
})

test('bases resolve main, master and develop', () => {
  assert.deepEqual(flowBases(['main', 'develop'], null), { develop: 'develop', main: 'main' })
  assert.deepEqual(flowBases(['master', 'develop'], null), { develop: 'develop', main: 'master' })
  assert.deepEqual(flowBases(['trunk'], 'trunk'), { develop: null, main: 'trunk' })
  assert.deepEqual(flowBases(['main'], null), { develop: null, main: 'main' })
  assert.deepEqual(flowBases([], null), { develop: null, main: null })
})

test('the host default decides between main and master when both exist', () => {
  assert.deepEqual(flowBases(['main', 'master'], 'master'), { develop: null, main: 'master' })
  assert.deepEqual(flowBases(['main', 'master'], 'main'), { develop: null, main: 'main' })
  assert.deepEqual(flowBases(['main', 'master'], null), { develop: null, main: 'main' }, 'main first without a default')
})

test('every main-line branch present can start a hotfix', () => {
  assert.deepEqual(flowMainlines(['main', 'master', 'develop'], 'main'), ['main', 'master'])
  assert.deepEqual(flowMainlines(['master', 'develop'], 'master'), ['master'])
  assert.deepEqual(flowMainlines(['trunk', 'develop'], 'trunk'), ['trunk'], 'a non-standard default is a main line too')
  assert.deepEqual(flowMainlines(['develop'], null), [])
})

test('a feature starts on develop, or on main when develop is not created yet', () => {
  assert.equal(startBase('feature', { develop: 'develop', main: 'main' }), 'develop')
  assert.equal(startBase('feature', { develop: null, main: 'main' }), 'main')
  assert.equal(startBase('feature', { develop: null, main: null }), null)
  assert.equal(startBase('release', { develop: null, main: 'main' }), null)
  assert.equal(startBase('hotfix', { develop: 'develop', main: 'main' }), 'main')
})

test('a release and a hotfix land on the main line, a feature on develop', () => {
  assert.equal(finishTarget('hotfix', { develop: 'develop', main: 'main' }), 'main')
  assert.equal(finishTarget('feature', { develop: 'develop', main: 'main' }), 'develop')
  assert.equal(finishTarget('release', { develop: 'develop', main: 'main' }), 'main')
  assert.equal(finishTarget('feature', { develop: null, main: 'main' }), null)
})

test('only a hotfix chooses its target among the main lines', () => {
  const both = ['main', 'master']
  assert.deepEqual(finishTargets('feature', { develop: 'develop', main: 'main' }, both), {
    options: ['develop'], selected: 'develop', editable: false, backMerge: [],
  })
  assert.deepEqual(finishTargets('release', { develop: 'develop', main: 'main' }, both), {
    options: ['main'], selected: 'main', editable: false, backMerge: ['develop'],
  })
  // The remote's default line is preselected, and both stay selectable.
  assert.deepEqual(finishTargets('hotfix', { develop: 'develop', main: 'master' }, both), {
    options: ['main', 'master'], selected: 'master', editable: true, backMerge: ['develop'],
  })
  assert.deepEqual(finishTargets('hotfix', { develop: 'develop', main: 'main' }, both), {
    options: ['main', 'master'], selected: 'main', editable: true, backMerge: ['develop'],
  })
})

test('a lone main line is still shown for a hotfix, but it is no choice', () => {
  assert.deepEqual(finishTargets('hotfix', { develop: 'develop', main: 'main' }, ['main']), {
    options: ['main'], selected: 'main', editable: false, backMerge: ['develop'],
  })
  assert.equal(finishTargets('hotfix', { develop: 'develop', main: null }, []), null)
  assert.equal(finishTargets('release', { develop: null, main: 'main' }, ['main']), null, 'a release needs develop to merge back into')
})

test('finish entries exist only on the matching current branch', () => {
  const onFeature = flowMenuItems({ current: 'feature/login', local: BRANCHES, defaultBranch: 'main' })
  const byId = Object.fromEntries(onFeature.map((item) => [item.id, item.disabled]))
  assert.equal(byId['finish-feature'], false)
  assert.equal(byId['finish-hotfix'], true)
  assert.equal(byId['finish-release'], true)
  assert.equal(byId['start-feature'], false)
  assert.equal(byId['integrate-develop'], false)

  const onHotfix = Object.fromEntries(flowMenuItems({ current: 'hotfix/1.2.1', local: [...BRANCHES, 'hotfix/1.2.1'], defaultBranch: 'main' }).map((item) => [item.id, item.disabled]))
  assert.equal(onHotfix['finish-hotfix'], false)
  assert.equal(onHotfix['finish-feature'], true)

  const onRelease = Object.fromEntries(flowMenuItems({ current: 'release/1.2.0', local: BRANCHES, defaultBranch: 'main' }).map((item) => [item.id, item.disabled]))
  assert.equal(onRelease['finish-release'], false)
})

test('the menu groups the three flows and separates them', () => {
  const items = flowMenuItems({ current: 'main', local: BRANCHES, defaultBranch: 'main' })
  assert.deepEqual(items.map((item) => item.id), [
    'start-feature', 'integrate-develop', 'finish-feature',
    'start-hotfix', 'finish-hotfix',
    'start-release', 'finish-release',
  ])
  assert.deepEqual(items.map((item) => item.group), [0, 0, 0, 1, 1, 2, 2])
})

test('integrate is offered only while a feature branch is checked out', () => {
  for (const current of ['main', 'develop', 'release/1.2.0', 'hotfix/1.2.1', null]) {
    const items = Object.fromEntries(flowMenuItems({ current, local: BRANCHES, defaultBranch: 'main' }).map((item) => [item.id, item.disabled]))
    assert.equal(items['integrate-develop'], true, `current=${current}`)
  }
  const onFeature = Object.fromEntries(flowMenuItems({ current: 'feature/login', local: BRANCHES, defaultBranch: 'main' }).map((item) => [item.id, item.disabled]))
  assert.equal(onFeature['integrate-develop'], false)
})

test('busy disables every entry', () => {
  const items = flowMenuItems({ current: 'feature/login', local: BRANCHES, defaultBranch: 'main', busy: true })
  assert.ok(items.every((item) => item.disabled))
})

test('without develop, feature start still works but release and integrate do not', () => {
  const items = Object.fromEntries(flowMenuItems({ current: 'main', local: ['main'], defaultBranch: 'main' }).map((item) => [item.id, item.disabled]))
  assert.equal(items['start-feature'], false)
  assert.equal(items['start-release'], true)
  assert.equal(items['integrate-develop'], true)
})

test('release and hotfix propose their branch suffix as the tag', () => {
  assert.equal(defaultTagName('release/1.2.0'), '1.2.0')
  assert.equal(defaultTagName('hotfix/1.2.1'), '1.2.1')
  assert.equal(defaultTagName('feature/login'), 'login')
})

test('a version tag is parsed with its v and padded parts', () => {
  assert.deepEqual(parseFlowVersion('v1.4.2'), { prefix: 'v', major: 1, minor: 4, patch: 2 })
  assert.deepEqual(parseFlowVersion('2'), { prefix: '', major: 2, minor: 0, patch: 0 })
  assert.deepEqual(parseFlowVersion('v2.1'), { prefix: 'v', major: 2, minor: 1, patch: 0 })
  assert.deepEqual(parseFlowVersion('v1.2.3-rc.1'), { prefix: 'v', major: 1, minor: 2, patch: 3 })
  assert.equal(parseFlowVersion('latest'), null)
  assert.equal(parseFlowVersion('release-1.2.3'), null)
})

test('a release bumps the minor and zeroes the patch, keeping the v', () => {
  assert.equal(nextFlowVersion('release', ['v1.4.2']), 'v1.5.0')
  assert.equal(nextFlowVersion('release', ['1.4.2']), '1.5.0')
  assert.equal(nextFlowVersion('release', ['V0.9.9', 'V1.0.0']), 'V1.1.0')
})

test('a hotfix bumps the patch', () => {
  assert.equal(nextFlowVersion('hotfix', ['v1.4.2']), 'v1.4.3')
  assert.equal(nextFlowVersion('hotfix', ['V2']), 'V2.0.1')
})

test('the highest version wins numerically, not by tag order', () => {
  assert.equal(nextFlowVersion('hotfix', ['v1.2.9', 'v1.2.10']), 'v1.2.11')
  assert.equal(nextFlowVersion('release', ['v1.0.0', 'v0.9.9']), 'v1.1.0')
})

test('no version tag means no suggestion', () => {
  assert.equal(nextFlowVersion('release', []), null)
  assert.equal(nextFlowVersion('release', ['latest', 'build-7']), null)
  assert.equal(nextFlowVersion('hotfix', ['v1.2.3-rc.1']), 'v1.2.4')
})

test('preview nodes take their lane from the branch name', () => {
  assert.equal(flowLane('main'), 'main')
  assert.equal(flowLane('master'), 'main')
  assert.equal(flowLane('develop'), 'develop')
  assert.equal(flowLane('feature/login'), 'feature')
  assert.equal(flowLane('release/1.2.0'), 'release')
  assert.equal(flowLane('hotfix/1.2.1'), 'hotfix')
  assert.equal(flowLane('trunk'), 'other', 'a custom base stays neutral')
  assert.equal(flowLane('feature/'), 'other', 'a prefix alone is not a flow branch')
})

test('a start preview branches off the base and checks the new branch out', () => {
  assert.deepEqual(startFlowPreview({ flow: 'feature', branch: 'feature/login', base: 'develop', hasDevelop: true }), {
    createsDevelop: false,
    routes: [{
      from: { name: 'develop', lane: 'develop', state: 'existing' },
      to: { name: 'feature/login', lane: 'feature', state: 'created' },
      action: 'checkout',
    }],
    ops: [],
  })
})

test('a start preview draws the pushed branch under the new local branch', () => {
  const preview = startFlowPreview({
    flow: 'release', branch: 'release/1.3.0', base: 'develop', hasDevelop: true,
    pushRefs: ['origin/release/1.3.0'],
  })
  assert.deepEqual(preview.ops, [{ kind: 'push', refs: ['origin/release/1.3.0'] }])
  assert.deepEqual(flowPreviewRemotes(preview.ops, 'origin'), [
    { ref: 'origin/release/1.3.0', branch: 'release/1.3.0', deleted: false },
  ])
})

test('the first feature preview creates develop before the branch', () => {
  assert.deepEqual(startFlowPreview({ flow: 'feature', branch: 'feature/login', base: 'main', hasDevelop: false }), {
    createsDevelop: true,
    routes: [
      {
        from: { name: 'main', lane: 'main', state: 'existing' },
        to: { name: 'develop', lane: 'develop', state: 'created' },
        action: null,
      },
      {
        from: { name: 'develop', lane: 'develop', state: 'existing' },
        to: { name: 'feature/login', lane: 'feature', state: 'created' },
        action: 'checkout',
      },
    ],
    ops: [],
  })
})

test('a release finish previews the tag, the back-merge and the cleanup', () => {
  assert.deepEqual(finishFlowPreview({
    flow: 'release', branch: 'release/1.2.0', target: 'main', backMerge: ['develop'],
    strategy: 'merge', tag: '1.2.0', deleteBranch: true, deleteRemote: true,
    pushRefs: ['origin/main', 'origin/develop'], remoteName: 'origin',
  }), {
    createsDevelop: false,
    routes: [
      {
        from: { name: 'release/1.2.0', lane: 'release', state: 'deleted' },
        to: { name: 'main', lane: 'main', state: 'existing' },
        action: 'merge',
        tag: '1.2.0',
      },
      {
        from: { name: 'main', lane: 'main', state: 'existing' },
        to: { name: 'develop', lane: 'develop', state: 'existing' },
        action: 'backMerge',
      },
    ],
    ops: [{ kind: 'delete' }, { kind: 'deleteRemote', branch: 'release/1.2.0', refs: ['origin/release/1.2.0'] }, { kind: 'push', refs: ['origin/main', 'origin/develop'] }],
  })
})

test('a kept branch stays solid and drops the delete op', () => {
  const preview = finishFlowPreview({
    flow: 'feature', branch: 'feature/login', target: 'develop', backMerge: [],
    strategy: 'squash', tag: '', deleteBranch: false, deleteRemote: false, pushRefs: null,
  })
  assert.equal(preview.routes[0].from.state, 'existing')
  assert.equal(preview.routes[0].action, 'squash')
  assert.equal(preview.routes[0].tag, undefined)
  assert.deepEqual(preview.ops, [])
})

test('a feature finish chains the release start after develop', () => {
  const preview = finishFlowPreview({
    flow: 'feature', branch: 'feature/login', target: 'develop', backMerge: [],
    strategy: 'merge', tag: '', deleteBranch: true, deleteRemote: false,
    pushRefs: ['origin/develop', 'origin/release/1.4.0'], startRelease: 'release/1.4.0',
  })
  assert.deepEqual(preview.routes.map((route) => route.to), [
    { name: 'develop', lane: 'develop', state: 'existing' },
    { name: 'release/1.4.0', lane: 'release', state: 'created' },
  ])
  assert.equal(preview.routes[1].action, 'checkout')
  assert.deepEqual(flowPreviewChain(preview.routes).map((node) => node.name), ['feature/login', 'develop', 'release/1.4.0'])
})

test('a squashed delete is previewed as forced', () => {
  const preview = finishFlowPreview({
    flow: 'feature', branch: 'feature/login', target: 'develop', backMerge: [],
    strategy: 'squash', tag: '', deleteBranch: true, deleteRemote: false,
    pushRefs: ['origin/develop'], forceDelete: true,
  })
  assert.deepEqual(preview.ops, [{ kind: 'delete', force: true }, { kind: 'push', refs: ['origin/develop'] }])
})

test('the chain joins the edges into one left-to-right branch list', () => {
  const preview = finishFlowPreview({
    flow: 'release', branch: 'release/1.2.0', target: 'main', backMerge: ['develop'],
    strategy: 'merge', tag: '1.2.0', deleteBranch: true, deleteRemote: false,
    pushRefs: null, remoteName: 'origin',
  })
  assert.deepEqual(flowPreviewChain(preview.routes).map((node) => node.name), ['release/1.2.0', 'main', 'develop'])
  // The first edge starts the chain; each target is appended once.
  assert.equal(flowPreviewChain([]).length, 0)
})

test('remote deletion preview uses the configured upstream ref', () => {
  const preview = finishFlowPreview({
    flow: 'feature', branch: 'feature/x', target: 'develop', backMerge: [],
    strategy: 'merge', tag: '', deleteBranch: true, deleteRemote: true,
    pushRefs: null, remoteName: 'origin', remoteDeleteRef: 'refs/remotes/origin/review/x',
  })
  assert.deepEqual(preview.ops, [
    { kind: 'delete', },
    { kind: 'deleteRemote', branch: 'feature/x', refs: ['origin/review/x'] },
  ])
})

test('remote branches sit under their local branch, split on the full remote name', () => {
  const ops = [
    { kind: 'push', refs: ['up/stream/main', 'up/stream/develop'] },
    { kind: 'deleteRemote', refs: ['up/stream/release/1.2.0'] },
  ]
  assert.deepEqual(flowPreviewRemotes(ops, 'up/stream'), [
    { ref: 'up/stream/main', branch: 'main', deleted: false },
    { ref: 'up/stream/develop', branch: 'develop', deleted: false },
    { ref: 'up/stream/release/1.2.0', branch: 'release/1.2.0', deleted: true },
  ])
  assert.deepEqual(flowPreviewRemotes(ops, null), [])
  // A ref from another remote is not drawn under our branches.
  assert.deepEqual(flowPreviewRemotes([{ kind: 'push', refs: ['origin/main'] }], 'up'), [])
})

test('a worktree start resolves the branch name verbatim under the pool', () => {
  // The same mapping dsh's worktree service uses, so the directory the dialog
  // promises is the one `enter_worktree` looks up: the branch name is a
  // relative path, never flattened or rewritten.
  assert.equal(FLOW_WORKTREE_POOL, '.agents/worktrees')
  assert.equal(flowWorktreePath('feature/login'), '.agents/worktrees/feature/login')
  assert.equal(flowWorktreePath('hotfix/1.2.1'), '.agents/worktrees/hotfix/1.2.1')
  assert.equal(flowWorktreePath('release/1.2.0'), '.agents/worktrees/release/1.2.0')
  // A segment that is empty or walks the tree cannot become a directory: the
  // dialog then shows no directory instead of one the host would refuse.
  assert.equal(flowWorktreePath('feature/./x'), null)
  assert.equal(flowWorktreePath('feature//x'), null)
  assert.equal(flowWorktreePath('feature/../x'), null)
  // A session that can reach several repositories spells the pool with the
  // repository in front; an empty base is the cwd's own repository and adds
  // nothing (ADR-0035).
  assert.equal(flowWorktreePath('feature/login', 'proj-a'), 'proj-a/.agents/worktrees/feature/login')
  assert.equal(flowWorktreePath('feature/login', ''), '.agents/worktrees/feature/login')
  assert.equal(flowWorktreePath('feature/login', null), '.agents/worktrees/feature/login')
  assert.equal(flowWorktreePath('feature/../x', 'proj-a'), null)
})

test('a flow start names the repository its pool belongs to, and spells the path from it', () => {
  const rows = [
    // The cwd's own repository; the anchor row is the primary, so the pool is
    // addressed relative to the cwd.
    { path: '', root: '/w/repo', name: 'repo', kind: 'workspace', role: 'main', primaryRoot: '/w/repo' },
    // A nested repository whose worktree family is listed under it. Its primary
    // is itself, which the host names for a row it read records for.
    { path: 'lib-a', root: '/w/lib-a', name: 'dir-a', kind: 'nested', role: 'repo', primaryRoot: '/w/lib-a' },
    { path: 'lib-a/.agents/worktrees/feature/x', root: '/w/lib-a/.agents/worktrees/feature/x', name: 'feature/x', kind: 'nested', role: 'linked', branch: 'feature/x', anchorPath: 'lib-a', primaryRoot: '/w/lib-a' },
    // An external root: its selector is the workspace-file path.
    { path: '../projects/ext', root: '/p/ext', name: 'ext-dir', kind: 'external', role: 'repo', label: 'API', primaryRoot: '/p/ext' },
    // A linked worktree is its repository's row, but not its primary: the pool
    // sits elsewhere, so the prefix is that primary's path.
    { path: '', root: '/w/repo/.agents/worktrees/feature/y', name: 'feature/y', kind: 'workspace', role: 'linked', branch: 'feature/y', primaryRoot: '/w/repo' },
  ]
  assert.deepEqual(flowRepoContext(rows, ''), { name: 'repo', poolBase: '' },
    'the cwd repository addresses the pool directly')
  assert.deepEqual(flowRepoContext(rows, 'lib-a'), { name: 'dir-a', poolBase: 'lib-a' },
    'a nested repository is named by its directory and reached by its selector')
  assert.deepEqual(flowRepoContext(rows, 'lib-a/.agents/worktrees/feature/x'),
    { name: 'dir-a', poolBase: 'lib-a' }, 'a family row names its anchor, not its own branch')
  assert.deepEqual(flowRepoContext(rows, '../projects/ext'), { name: 'API', poolBase: '../projects/ext' },
    'an external root is named by its workspace label and spelled by its selector')
  assert.equal(flowRepoContext(rows, 'nope'), null, 'a row the list does not carry says nothing')
  // An older host (or a family read that failed) reports no primary. An anchor
  // whose own directory might be a linked checkout is then unnameable: its name
  // is the branch flattened, and the dialog would print that as a repository.
  // "Cannot say" is the honest answer, and the form simply omits the line.
  const older = [
    { path: 'lib-a', root: '/w/lib-a', name: 'dir-a', kind: 'nested', role: 'repo' },
    { path: '', root: '/w/repo', name: 'repo', kind: 'workspace', role: 'main' },
    { path: '', root: '/w/repo/.agents/worktrees/feat/x', name: 'feat-x', kind: 'workspace', role: 'linked', branch: 'feat/x' },
  ]
  assert.equal(flowRepoContext(older, 'lib-a'), null, 'a nested anchor without its primary cannot be named')
  assert.equal(flowRepoContext(older, 'nope'), null, 'a row the list does not carry says nothing')
  assert.deepEqual(
    flowRepoContext([{ path: '', root: '/w/repo', name: 'repo', kind: 'workspace', role: 'main' }], ''),
    { name: 'repo', poolBase: '' },
    'the explicit main role proves the cwd addresses the pool with an empty selector',
  )
  assert.equal(flowRepoContext([older[2]], ''), null,
    'a session inside a linked worktree without the primary names no repository')
})

test('a session inside a linked worktree names the repository, not its own directory', () => {
  // The cwd's row is the checkout the session moved into: its own name is the
  // directory git created (`multirepo-worktree`), which is the branch flattened,
  // not the repository. The primary is what names the repository, and the row's
  // branch is what the form prints beside it.
  const linked = [{
    path: '', root: '/w/dsh-git-panel/.agents/worktrees/feat/multirepo-worktree',
    name: 'multirepo-worktree', kind: 'workspace', role: 'linked', branch: 'feat/multirepo-worktree',
    primaryRoot: '/w/dsh-git-panel',
  }]
  assert.deepEqual(flowRepoContext(linked, ''), { name: 'dsh-git-panel', poolBase: '/w/dsh-git-panel' })
  // An older host reports no primary: nothing here says where the repository is,
  // so the form omits the line instead of calling the checkout directory a
  // repository (the review reproduced exactly that in a mixed-version install).
  const older = [{ ...linked[0], primaryRoot: undefined }]
  assert.equal(flowRepoContext(older, ''), null)
})

test('an unknown workspace checkout role cannot prove the repository or pool', () => {
  // Disabled checkout detection, a failed family probe, and an older host can
  // all leave the cwd row without a role or primary: it may be a linked checkout.
  const workspace = {
    path: '', root: '/w/repo/.agents/worktrees/feature/x', name: 'x', kind: 'workspace',
  }
  assert.equal(flowRepoContext([workspace], ''), null, 'the cwd alone does not prove a main checkout')
  const child = {
    path: '../y', root: '/w/repo/.agents/worktrees/feature/y', name: 'feature/y',
    kind: 'nested', role: 'linked', anchorPath: '',
  }
  assert.equal(flowRepoContext([workspace, child], child.path), null,
    'an anchored child cannot inherit a repository name from an unprobed workspace')
  assert.deepEqual(flowRepoContext([{ ...workspace, primaryRoot: '/w/repo' }], ''),
    { name: 'repo', poolBase: '/w/repo' }, 'a known primary supplies both answers without a role')
})

test('a missing anchor needs the selected checkout primary before naming a repository', () => {
  const child = {
    path: 'missing/.agents/worktrees/feature/x', root: '/w/repo/.agents/worktrees/feature/x',
    name: 'feature/x', kind: 'nested', role: 'linked', anchorPath: 'missing',
  }
  assert.equal(flowRepoContext([child], child.path), null, 'a missing anchor supplies no proof')
  assert.deepEqual(flowRepoContext([{ ...child, primaryRoot: '/w/repo' }], child.path),
    { name: 'repo', poolBase: '/w/repo' }, 'the primary remains usable when its anchor row is missing')
})
