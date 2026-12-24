/**
 * Repository list model: which rows exist, what each row says, and how
 * they group.
 *
 * The load-bearing properties: an empty scan yields no tab at all (an older
 * host must keep the three-pane panel), a cwd that owns no checkout still gets
 * no synthetic "workspace root" row — only what the scan found — labels never
 * repeat a basename that already is the path, and the two checkout families
 * (the workspace's own worktrees vs unrelated repositories) split into groups
 * only when both are present — a lone group must not render a header that
 * restates the block title. The browse-root dropdown (filesRootRows) is the
 * one deliberate exception: it synthesises the project root as its first row,
 * because the browser can be rooted there even when the cwd owns no checkout.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { autoPickRepo, repoListIncomplete, repoProbeFailed, repoChoices, repoChoicesWithBranch, repoRowName, repoLabel, repoDetail, repoBranchChip, repoGroups, repoDisabledKey, repoRowTip, filesRootRows, gitRepoForFilesRoot } from '../../lib/testkit.mjs'

/** A scan entry; only the fields the list reads. */
function entry(path, name, kind) {
  return { path, name, kind, root: `/w/${path}` }
}

test('an empty scan yields no rows, so the panel keeps its three tabs', () => {
  assert.deepEqual(repoChoices([]), [])
})

test('a checkout that owns the cwd is listed as-is', () => {
  const rows = repoChoices([entry('', 'workspace', 'workspace'), entry('site', 'site', 'nested')])
  assert.deepEqual(rows.map((r) => r.path), ['', 'site'])
  assert.deepEqual(rows.map((r) => r.kind), ['workspace', 'repo'])
})

test('a cwd with no checkout of its own lists only the scanned repositories', () => {
  const rows = repoChoices([entry('alpha', 'alpha', 'nested')])
  assert.deepEqual(rows.map((r) => r.path), ['alpha'], 'no synthetic root row')
  assert.deepEqual(rows.map((r) => r.kind), ['repo'])
})

test('a linked worktree row keeps its wire fields and becomes the worktree kind', () => {
  const rows = repoChoices([
    { path: '', name: 'repo', kind: 'workspace', root: '/r', role: 'main', branch: 'main' },
    { path: '.agents/worktrees/feat/x', name: 'x', kind: 'nested', root: '/x', role: 'linked', branch: 'feat/x', locked: true },
    { path: 'site', name: 'site', kind: 'nested', root: '/s', role: 'repo' },
  ])
  assert.deepEqual(rows.map((r) => r.kind), ['workspace', 'worktree', 'repo'])
  assert.equal(rows[0].role, 'main')
  assert.equal(rows[1].branch, 'feat/x')
  assert.equal(rows[1].locked, true)
  // An older host sends none of the new fields: the row still lands in the
  // repository group instead of crashing or inventing a branch.
  const legacy = repoChoices([entry('', 'workspace', 'workspace'), entry('site', 'site', 'nested')])
  assert.equal(legacy[1].kind, 'repo')
  assert.equal(legacy[1].branch, undefined)
  assert.equal(legacy[1].disabled, undefined)
})

test('a workspace-file root is external, groups with foreign repositories, and keeps its label', () => {
  const rows = repoChoices([
    { path: '', name: 'hub', kind: 'workspace', root: '/hub' },
    { path: 'inner', name: 'inner', kind: 'nested', root: '/hub/inner', role: 'repo' },
    { path: '../service-a', name: 'service-a', kind: 'external', root: '/service-a', role: 'repo', label: 'API' },
    { path: '../service-b', name: 'service-b', kind: 'external', root: '/service-b', role: 'repo' },
  ])
  assert.deepEqual(rows.map((r) => r.kind), ['workspace', 'repo', 'external', 'external'])
  assert.equal(repoLabel(rows[2]), 'API', 'folders[].name wins over the basename/path pair')
  assert.equal(repoLabel(rows[3]), 'service-b (../service-b)', 'without a label the path disambiguates')
  const groups = repoGroups(rows)
  assert.deepEqual(groups.map((g) => g.key), ['own', 'foreign'])
  assert.deepEqual(groups[1].items.map((r) => r.path), ['inner', '../service-a', '../service-b'])
})

test('a family row groups with the repository it belongs to, not with this checkout', () => {
  // A nested repository can hold flow worktrees, and an external root can too.
  // Both arrive as `nested` rows with an anchor; grouping them by wire kind
  // would put them under "this checkout's worktrees" while their repository sits
  // under "other repositories" (ADR-0035).
  const rows = repoChoices([
    { path: '', name: 'hub', kind: 'workspace', root: '/hub' },
    { path: 'lib-a', name: 'lib-a', kind: 'nested', root: '/hub/lib-a', role: 'repo' },
    { path: 'lib-a/.agents/worktrees/feature/x', name: 'feature/x', kind: 'nested', root: '/hub/lib-a/.agents/worktrees/feature/x', role: 'linked', branch: 'feature/x', anchorPath: 'lib-a' },
    { path: '../proj', name: 'proj', kind: 'external', root: '/proj', role: 'repo' },
    { path: '../proj/.agents/worktrees/feature/y', name: 'feature/y', kind: 'nested', root: '/proj/.agents/worktrees/feature/y', role: 'linked', branch: 'feature/y', anchorPath: '../proj' },
  ])
  assert.deepEqual(rows.map((r) => r.kind), ['workspace', 'repo', 'repo', 'external', 'external'])
  const groups = repoGroups(rows)
  assert.deepEqual(groups.map((g) => g.key), ['own', 'foreign'])
  assert.deepEqual(groups[1].items.map((r) => r.path),
    ['lib-a', 'lib-a/.agents/worktrees/feature/x', '../proj', '../proj/.agents/worktrees/feature/y'],
    'each family stays next to its repository')
  // A row whose anchor is this checkout is still its own worktree.
  const own = repoChoices([
    { path: '', name: 'repo', kind: 'workspace', root: '/r', role: 'main' },
    { path: '.agents/worktrees/feat/z', name: 'z', kind: 'nested', root: '/r/.agents/worktrees/feat/z', role: 'linked', anchorPath: '' },
  ])
  assert.deepEqual(own.map((r) => r.kind), ['workspace', 'worktree'])
})

test('labels drop the path when it is the basename and keep it otherwise', () => {
  assert.equal(repoLabel(entry('site', 'site', 'nested')), 'site')
  assert.equal(repoLabel(entry('apps/web', 'web', 'nested')), 'web (apps/web)')
  assert.equal(repoLabel(entry('', 'workspace', 'workspace')), 'workspace')
})

test('the detail line is the relative path, on every row but the workspace itself', () => {
  assert.equal(repoDetail(entry('apps/web', 'web', 'nested')), 'apps/web')
  assert.equal(repoDetail(entry('alpha', 'alpha', 'nested')), 'alpha', 'a first-level directory states its path beside its name')
  assert.equal(repoDetail(entry('', 'workspace', 'workspace')), '')
})

test('a linked worktree leads with its branch and states its whole path beneath', () => {
  const wt = { path: '.agents/worktrees/review/pr-85', name: 'pr-85', kind: 'worktree', root: '/r', role: 'linked', branch: 'review/pr-85' }
  assert.equal(repoLabel(wt), 'review/pr-85', 'the branch is what the reader looks for; the directory is the same name flattened')
  assert.equal(repoDetail(wt), '.agents/worktrees/review/pr-85', 'and the branch cannot reconstruct where the checkout lives')
  assert.equal(repoBranchChip(repoLabel(wt), wt.branch), null, 'so the chip has nothing left to say')
  // A session that moved into a linked worktree lists its own cwd as
  // `kind: 'workspace'` with `role: 'linked'`: same branch name, no path.
  const own = { path: '', name: 'fix-icode-review', kind: 'workspace', root: '/r/.agents/worktrees/fix-icode-review', role: 'linked', branch: 'fix/icode-review' }
  assert.equal(repoLabel(own), 'fix/icode-review', 'the checkout in use is named by its branch too')
  assert.equal(repoDetail(own), '', 'the workspace row states no path')
})

test('a worktree with no branch keeps its directory, and the main checkout its repository name', () => {
  const base = { path: '.agents/worktrees/a', name: 'a', kind: 'worktree', root: '/a' }
  assert.equal(repoLabel({ ...base, role: 'linked', branch: null }), 'a', 'a detached HEAD has no branch to print')
  assert.equal(repoLabel({ ...base, role: 'linked' }), 'a', 'an unreported branch keeps the directory')
  assert.equal(repoLabel({ ...base, role: 'linked', branch: '' }), 'a', 'an empty branch claims nothing')
  assert.equal(repoLabel({ ...base, role: 'main', branch: 'main' }), 'a', 'the main checkout is the repository, not a branch of it')
  assert.equal(repoLabel({ ...base, role: 'linked', branch: 'feat/a', label: 'Sidebar' }), 'Sidebar', "the workspace file's name still wins")
})

test('a live branch renames the checkout it was sampled in, and only that one', () => {
  const choices = repoChoices([
    { path: '', root: '/r/.agents/worktrees/feat/a', name: 'a', kind: 'workspace', role: 'linked', branch: 'feat/a' },
    { path: 'wts/b', root: '/r/.agents/worktrees/feat/b', name: 'b', kind: 'nested', role: 'linked', branch: 'feat/b' },
    { path: 'site', root: '/r/site', name: 'site', kind: 'nested', role: 'repo' },
  ])
  const live = repoChoicesWithBranch(choices, '/r/.agents/worktrees/feat/a', 'feat/next')
  // The three places that name the checked row read the same field: the row
  // label, the chip's dedupe and the collapsed head's label.
  assert.equal(live[0].branch, 'feat/next', 'the checked row takes the live HEAD')
  assert.equal(repoRowName(live[0]), 'feat/next')
  assert.equal(repoLabel(live[0]), 'feat/next', 'the collapsed head reads the same label')
  assert.equal(repoBranchChip(repoLabel(live[0]), live[0].branch), null, 'and the chip has nothing stale to add')
  assert.equal(live[1], choices[1], 'another checkout keeps the branch its scan reported')
  assert.equal(live[2], choices[2], 'a repository nobody sampled is untouched')
  // Roots, not request tags, identify a checkout: the matched row is the one
  // whose absolute root the sample was taken in.
  const other = repoChoicesWithBranch(choices, '/r/.agents/worktrees/feat/b', 'feat/moved')
  assert.equal(other[0], choices[0], 'the first checkout keeps its scan value')
  assert.equal(other[1].branch, 'feat/moved')
})

test('a live detached HEAD drops the branch name; no sample changes nothing', () => {
  const own = repoChoices([{
    path: '', name: 'sidebar', kind: 'workspace', role: 'linked', branch: 'feat/sidebar', root: '/r/wt',
  }])[0]
  const detached = repoChoicesWithBranch([own], '/r/wt', null)
  assert.equal(detached[0].branch, null, 'detached is a state, not an absence')
  assert.equal(repoRowName(detached[0]), 'sidebar', 'with no branch the directory names the row')
  assert.equal(repoBranchChip(repoLabel(detached[0]), detached[0].branch), null, 'a detached HEAD never prints a branch name where the row renders it')
  // A switch in flight has no live sample; an older host reports no branch:
  // neither may rewrite a row.
  const rows = [own]
  assert.equal(repoChoicesWithBranch(rows, null, 'feat/next'), rows, 'no live sample returns the list as-is')
  assert.equal(repoChoicesWithBranch(rows, '/r/wt', undefined), rows, 'an unreported branch claims nothing')
  assert.equal(repoChoicesWithBranch(rows, '', 'feat/next'), rows, 'an unknown checkout root is no anchor')
})

test('the branch chip claims only a branch the label does not already state', () => {
  assert.equal(repoBranchChip('feat-issue161-repo-search', 'feat-issue161-repo-search'), null, 'a directory that is its own branch prints the name once')
  assert.equal(repoBranchChip('sidebar', 'feat/sidebar'), 'feat/sidebar', 'a branch the name cannot guess still earns the chip')
  assert.equal(repoBranchChip('fixture-repo', 'main'), 'main', 'so does a workspace checkout whose HEAD differs from its name')
  assert.equal(repoBranchChip('anything', undefined), null, 'an unknown branch claims nothing')
  assert.equal(repoBranchChip('anything', null), null, 'a detached HEAD is stated by its own chip, never this one')
})

test('groups split the family from the workspace; a single group stays alone', () => {
  const own = { path: '', name: 'repo', kind: 'workspace', root: '/r' }
  const wt = { path: 'wts/a', name: 'a', kind: 'worktree', root: '/a', branch: 'a' }
  const foreign = { path: 'site', name: 'site', kind: 'repo', root: '/s' }

  const one = repoGroups([own, wt])
  assert.equal(one.length, 1, 'one family earns no header')
  assert.equal(one[0].key, 'own')
  assert.equal(one[0].selectable, 2)

  const both = repoGroups([own, wt, foreign])
  assert.deepEqual(both.map((g) => g.key), ['own', 'foreign'], 'the family leads, the workspace follows')
  assert.deepEqual(both.map((g) => g.items.length), [2, 1])

  const onlyForeign = repoGroups([foreign])
  assert.equal(onlyForeign.length, 1, 'a non-checkout workspace is one flat list, as before')
  assert.equal(onlyForeign[0].key, 'foreign')
  assert.equal(repoGroups([]).length, 0)
})

test('disabled rows count in the group but not as selectable', () => {
  const rows = [
    { path: '', name: 'repo', kind: 'workspace', root: '/r' },
    { path: 'wt/out', name: 'out', kind: 'worktree', root: '/o', disabled: 'outside' },
    { path: 'wt/gone', name: 'gone', kind: 'worktree', root: '/g', disabled: 'stale' },
    { path: '../copy', name: 'copy', kind: 'worktree', root: '/c', disabled: 'uncertified' },
  ]
  const groups = repoGroups(rows)
  assert.equal(groups[0].items.length, 4)
  assert.equal(groups[0].selectable, 1, 'the count badge must show both numbers')
  assert.equal(repoDisabledKey(rows[1]), 'repos.disabled.outside')
  assert.equal(repoDisabledKey(rows[2]), 'repos.disabled.stale')
  // A record this repository does not own states that, not "outside the cwd":
  // the row is outside precisely because the certification check failed.
  assert.equal(repoDisabledKey(rows[3]), 'repos.disabled.uncertified')
  assert.equal(repoDisabledKey(rows[0]), null, 'an ordinary row carries no reason')
})

test('the main checkout of a worktree session reads as family, not as a foreign repo', () => {
  // A session that moved into a linked worktree gets the main work tree as a
  // row with `role: 'main'`. It belongs to the same family, so it groups with
  // the worktrees and is labelled by name with the relative path beneath — a
  // `repo` kind would file it under the unrelated repositories instead.
  const choices = repoChoices([
    { path: '', root: '/r/.agents/worktrees/x', name: 'x', kind: 'workspace', role: 'linked', branch: 'feat/x' },
    { path: '../../../..', root: '/r', name: 'r', kind: 'nested', role: 'main', branch: 'main' },
  ])
  assert.deepEqual(choices.map((c) => c.kind), ['workspace', 'worktree'])
  const groups = repoGroups(choices)
  assert.equal(groups.length, 1, 'one family means one group, no foreign header')
  assert.equal(groups[0].key, 'own')
  assert.equal(groups[0].selectable, 2, 'the main checkout outside the cwd is selectable')
  assert.equal(repoLabel(choices[1]), 'r', 'the name leads')
  assert.equal(repoDetail(choices[1]), '../../../..', 'and the relative path is the detail line')
  assert.equal(repoDisabledKey(choices[1]), null, 'no reason to show')
})

test('the browse-root menu leads with the project root, then every checkout', () => {
  const rows = filesRootRows('/r', [
    { path: '', name: 'repo', kind: 'workspace', root: '/r' },
    { path: 'wts/a', name: 'a', kind: 'worktree', root: '/a', role: 'linked', branch: 'feat/a' },
    { path: 'site', name: 'site', kind: 'repo', root: '/s' },
  ], null)
  assert.deepEqual(rows.map((r) => r.selector), ['', 'wts/a', 'site'], 'the workspace row collapses into the project root')
  assert.equal(rows[0].kind, 'project')
  assert.equal(rows[0].root, '/r')
  assert.equal(rows[0].active, false, 'following marks no root row — the follow row is the caller\'s')
  assert.equal(rows[1].name, 'feat/a', 'the branch names the root here too')
  assert.equal(rows[1].path, 'wts/a', 'the grey line repeats the switcher\'s detail rule')
  assert.equal(rows[2].path, 'site', 'a first-level repository keeps its own path')
})

test('the browse-root menu names an external root the way the switcher does', () => {
  // `folders[].name` is the name the user sees in their editor; two menus must
  // not show two different names for one root.
  const rows = filesRootRows('/hub', [
    { path: '', name: 'hub', kind: 'workspace', root: '/hub' },
    { path: '../service-a', name: 'service-a', kind: 'external', root: '/service-a', role: 'repo', label: 'API' },
    { path: '../service-b', name: 'service-b', kind: 'external', root: '/service-b', role: 'repo' },
  ], null)
  assert.equal(rows[1].name, 'API', 'the workspace file\'s label wins here too')
  assert.equal(rows[1].path, '../service-a', 'the selector stays on the grey line')
  assert.equal(rows[2].name, 'service-b', 'without a label the basename leads')
})

test('the browse-root menu marks the manual pick and keeps disabled rows listed', () => {
  const rows = filesRootRows('/p', [
    { path: '', name: 'p', kind: 'workspace', root: '/p' },
    { path: 'site', name: 'site', kind: 'repo', root: '/s' },
    { path: 'gone', name: 'gone', kind: 'repo', root: '/g', disabled: 'stale' },
  ], 'site')
  assert.equal(rows[0].active, false, 'the project root is not the pick')
  assert.equal(rows[1].active, true, 'the picked checkout is marked')
  assert.equal(rows[2].disabled, 'stale', 'disabled entries stay visible and marked')
  assert.equal(rows[2].active, false)

  const project = filesRootRows('/p', [], '')
  assert.equal(project.length, 1, 'a workspace without checkouts still offers the project root')
  assert.equal(project[0].active, true, "'' is the project-root pick itself")
  assert.equal(project[0].root, '/p')
})

test('a browse-root pick that lands on a checkout drags Git along', () => {
  const entries = [
    { path: '', name: 'p', kind: 'workspace', root: '/p' },
    { path: 'site', name: 'site', kind: 'nested', root: '/p/site' },
    { path: 'gone', name: 'gone', kind: 'nested', root: '/p/gone', disabled: 'stale' },
  ]
  assert.equal(gitRepoForFilesRoot('site', entries), 'site', 'a checkout root switches Git to it')
  assert.equal(gitRepoForFilesRoot('', entries), '', 'a project root that is a checkout switches Git back to it')
  assert.equal(gitRepoForFilesRoot(null, entries), null, 'the follow row moves the browser, not Git')
  assert.equal(gitRepoForFilesRoot('gone', entries), null, 'a disabled row cannot be switched to')
  assert.equal(gitRepoForFilesRoot('elsewhere', entries), null, 'a root the list does not offer is no checkout')
  const nonGit = entries.slice(1)
  assert.equal(gitRepoForFilesRoot('', nonGit), null, 'a project root that is no repository leaves Git where it is')
  assert.equal(gitRepoForFilesRoot('site', nonGit), 'site')
})

const tipText = (lines) => lines.map((line) => line.text).join('\n')
const tipKinds = (lines) => lines.map((line) => line.kind)

test('the row hover tip stacks branch over absolute root, one per line', () => {
  const ws = { path: '', name: 'fixture-repo', kind: 'workspace', root: '/r/wts/a', branch: 'main' }
  const lines = repoRowTip(ws, 'main', { detached: 'HEAD is detached', disabled: null })
  assert.equal(tipText(lines), 'main\n/r/wts/a')
  assert.deepEqual(tipKinds(lines), ['branch', 'path'], 'the path line is last so the renderer can rule above it')
  // A worktree's label *is* the branch; restating it on the tip is the same
  // duplication the chip refuses.
  const wt = repoChoices([{ path: 'wts/a', name: 'a', kind: 'nested', role: 'linked', branch: 'feat/x', root: '/r/wts/a' }])[0]
  assert.equal(tipText(repoRowTip(wt, 'feat/x', { detached: 'HEAD is detached', disabled: null })), '/r/wts/a', 'the label already prints the branch')
})

test('the hover tip leads with the disabled reason when the row cannot be chosen', () => {
  const gone = repoChoices([{ path: 'gone', name: 'gone', kind: 'nested', root: '/r/gone', disabled: 'stale' }])[0]
  const lines = repoRowTip(gone, 'old', { detached: 'HEAD is detached', disabled: 'directory is gone' })
  assert.equal(tipText(lines), 'directory is gone\nold\n/r/gone', 'reason, then branch, then path')
  assert.deepEqual(tipKinds(lines), ['reason', 'branch', 'path'], 'the reason keeps its own kind: it earns no branch icon')
})

test('the hover tip states a detached HEAD as its own line and skips an unknown branch', () => {
  const entry = { path: 'site', name: 'site', kind: 'nested', root: '/r/site' }
  const detached = repoChoices([{ ...entry, branch: null }])[0]
  const lines = repoRowTip(detached, null, { detached: 'HEAD is detached', disabled: null })
  assert.equal(tipText(lines), 'HEAD is detached\n/r/site')
  assert.deepEqual(tipKinds(lines), ['branch', 'path'], 'a detached HEAD is still the branch line')
  const unsampled = repoChoices([entry])[0]
  assert.equal(tipText(repoRowTip(unsampled, undefined, { detached: 'HEAD is detached', disabled: null })), '/r/site', 'a foreign row nobody sampled claims no branch')
  assert.equal(tipText(repoRowTip(unsampled, '', { detached: 'HEAD is detached', disabled: null })), '/r/site', 'an empty branch is not a claim either')
})

test('the hover tip falls back to the label when the checkout reports no root', () => {
  const ws = { path: '', name: 'ws', root: '', kind: 'workspace' }
  const lines = repoRowTip(ws, 'main', { detached: 'HEAD is detached', disabled: null })
  assert.equal(tipText(lines), 'main\nws')
  assert.deepEqual(tipKinds(lines), ['branch', 'path'], 'the label sits on the path line')
})

// A files-only session opens its first sub-repository on its own. The rows are
// only evidence while the list is the current successful read: a scan in
// flight still shows the previous rows, and the one attempt per session is not
// repeated, so a pick made from stale rows would strand the session at its
// project root.
test('the automatic first pick reads a ready list and spends one attempt', () => {
  const rows = repoChoices([entry('', 'workspace', 'workspace'), entry('site', 'site', 'nested'), entry('api', 'api', 'nested')])
  assert.equal(autoPickRepo(rows, true, false), 'site', 'the first selectable sub-repository')
  assert.equal(autoPickRepo(rows, false, false), null, 'rows of a scan in flight are not evidence')
  assert.equal(autoPickRepo(rows, true, true), null, 'a spent attempt is not retried from the same rows')
  assert.equal(autoPickRepo(repoChoices([entry('', 'workspace', 'workspace')]), true, false), null, 'a root with no sub-repository has nothing to open')
})

test('the automatic first pick skips rows it cannot choose', () => {
  const rows = repoChoices([
    entry('', 'workspace', 'workspace'),
    { ...entry('gone', 'gone', 'nested'), disabled: 'stale' },
    entry('site', 'site', 'nested'),
  ])
  assert.equal(autoPickRepo(rows, true, false), 'site', 'a stale row is not a landing spot')
})

test('one incomplete-list predicate guards partial workspace discovery and failed worktrees', () => {
  const rows = repoChoices([entry('site', 'site', 'nested')])
  for (const codeWorkspace of [undefined, { state: 'applied', roots: 0 }, { state: 'applied', roots: 1 }]) {
    const complete = { kind: 'repo-list', repos: [], cwd: '/w', codeWorkspace }
    assert.equal(repoListIncomplete(complete), false, 'old hosts and complete empty lists are authoritative')
    assert.equal(repoListIncomplete({ ...complete, worktrees: 'failed' }), true)
  }
  for (const roots of [0, 1, undefined]) {
    const partial = { kind: 'repo-list', repos: [], cwd: '/w', worktrees: 'ok', codeWorkspace: { state: 'applied', roots, partial: true } }
    assert.equal(repoListIncomplete(partial), true, 'partial is independent of root count')
    assert.equal(autoPickRepo(rows, !repoListIncomplete(partial), false), null, 'unanswered folders cannot trigger an automatic selection')
  }
  assert.equal(repoListIncomplete(null), false)
  assert.equal(repoListIncomplete(undefined), false)
})

test('a truncated list keeps picks but does not read as a failed probe', () => {
  const failed = { cwd: '/w', repos: [], worktrees: 'failed' }
  const truncated = { cwd: '/w', repos: [], worktrees: 'ok', worktreesTruncated: true }
  const partial = { cwd: '/w', repos: [], codeWorkspace: { state: 'applied', roots: 1, partial: true } }
  const complete = { cwd: '/w', repos: [] }
  // "There may be more rows" is one answer for the pick repair: a remembered
  // selector missing here is not proof it is gone.
  for (const list of [failed, truncated, partial]) {
    assert.equal(repoListIncomplete(list), true, JSON.stringify(list))
  }
  assert.equal(repoListIncomplete(complete), false)
  // Following the session's checkout and the first-mount auto-pick ask a
  // different question: did the probe fail? A list cut at its row ceiling still
  // names the rows it carries, so it must not silently switch those off.
  assert.equal(repoProbeFailed(failed), true)
  assert.equal(repoProbeFailed(partial), true)
  assert.equal(repoProbeFailed(truncated), false)
  assert.equal(repoProbeFailed(complete), false)
  assert.equal(repoListIncomplete(null), false)
  assert.equal(repoProbeFailed(undefined), false)
})

test('environment anchors are external repositories and keep their family group', () => {
  const rows = repoChoices([
    { path: '../service-a', name: 'service-a', kind: 'environment', root: '/service-a', role: 'repo' },
    { path: '../wt-a', name: 'wt-a', kind: 'nested', root: '/wt-a', role: 'linked', anchorPath: '../service-a' },
    { path: '../service-b', name: 'service-b', kind: 'environment', root: '/service-b', role: 'repo' },
  ])
  assert.deepEqual(rows.map((r) => r.kind), ['external', 'external', 'external'])
  assert.deepEqual(repoGroups(rows).map((g) => g.key), ['foreign'])
  assert.equal(repoLabel(rows[0]), 'service-a (../service-a)')
})

test('an unanswered environment directory keeps picks but does not switch off follow', () => {
  const list = { cwd: '/w', repos: [], workspaceEnvironment: { roots: 1, partial: true } }
  assert.equal(repoListIncomplete(list), true, 'absence from a partial environment is not evidence')
  assert.equal(repoProbeFailed(list), false, 'the cwd family is still complete; the source is additive')
  assert.equal(repoListIncomplete({ cwd: '/w', repos: [], workspaceEnvironment: { roots: 1 } }), false)
  assert.equal(repoListIncomplete({ cwd: '/w', repos: [] }), false, 'an older host sends no field')
})
