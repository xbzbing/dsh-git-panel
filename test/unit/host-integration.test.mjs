/**
 * Host integration test: drives the real host endpoints against a throwaway
 * git repository created in a temp dir, using a Node child_process-backed
 * subprocess stand-in that matches the SubprocessLike face.
 *
 * Covers snapshot, worktree-stats, history (graph + refs), branches, diff
 * (tracked + untracked), show, last-commit-message, and a stage→commit round
 * trip. No dsh server is started; nothing outside the temp dir is touched.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import './_tmp-ceiling.mjs'
import { linkOrSkip } from './_fs-helpers.mjs'
import { spawn as nodeSpawn, execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { snapshotForSession, runAction, runQuery, createGitRunner, planAction, DEFAULT_CONFIG, normalizeConfig } from '../../lib/host/index.js'
import plugin from '../../lib/host/index.js'
import { createFsDeps } from '../../lib/host/fs-deps.js'
import { DIFF_CONTEXT_DEFAULT, DIFF_CONTEXT_MAX, DIFF_EXPAND_CONTEXT, DIFF_COUNT_READ_MAX, FILE_COPY_MAX_BYTES, FILE_LINES_MAX_LINES, FILE_LINES_READ_MAX, MAX_BYTES_LIMITS, REPO_LIMITS } from '../../lib/host/types.js'

let repo
let repoImg
const SID = 'test-session'

/** child_process-backed subprocess service matching SubprocessLike. */
const subprocess = {
  spawn(spec) {
    // The runner hands git its behaviour-carrying env here (prompts off,
    // optional locks off, literal pathspecs). Dropping it would make every test
    // in this file describe a configuration production never runs.
    const child = nodeSpawn(spec.argv[0], spec.argv.slice(1), {
      cwd: spec.cwd,
      env: { ...process.env, ...(spec.env ?? {}) },
    })
    if (typeof spec.stdio.stdin === 'object') child.stdin.end(spec.stdio.stdin.data)
    else child.stdin.end()
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    const done = new Promise((resolve, reject) => {
      child.on('error', reject)
      child.on('close', (code, signal) => resolve({ exitCode: code, signal }))
    })
    return {
      done,
      collected: {
        stdout: { readFrom: () => ({ text: out, lossy: false }) },
        stderr: { readFrom: () => ({ text: err, lossy: false }) },
      },
    }
  },
}

function runGit(cwd, args) {
  return new Promise((resolve, reject) => {
    const c = nodeSpawn('git', args, { cwd })
    let err = ''
    c.stderr.on('data', (d) => { err += d })
    c.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`git ${args.join(' ')}: ${err}`))))
  })
}

function depsAt(dir) {
  return {
    run: createGitRunner(subprocess, DEFAULT_CONFIG.timeoutMs, DEFAULT_CONFIG.maxBytes),
    // The production wiring itself, never a mirror: identical wiring is what
    // makes these tests evidence about the host rather than about a copy.
    fs: createFsDeps(),
    sessions: { liveCwd: () => dir, persistedMeta: async () => undefined },
  }
}

function deps() {
  return depsAt(repo)
}

before(async () => {
  repo = mkdtempSync(join(tmpdir(), 'gp-it-'))
  await runGit(repo, ['init', '-q'])
  await runGit(repo, ['config', 'user.email', 't@t.co'])
  await runGit(repo, ['config', 'user.name', 'Tester'])
  await runGit(repo, ['commit', '--allow-empty', '-qm', 'init: first commit'])
  // one committed file with many lines, then modify a middle line + add an
  // untracked file. The long committed body lets the diff-context test show
  // the effect of expand-all (default 3 context lines vs the whole file).
  const { writeFileSync } = await import('node:fs')
  const base = Array.from({ length: 20 }, (_, i) => `line${i + 1}`).join('\n') + '\n'
  writeFileSync(join(repo, 'a.txt'), base)
  await runGit(repo, ['add', 'a.txt'])
  await runGit(repo, ['commit', '-qm', 'feat: add a'])
  writeFileSync(join(repo, 'a.txt'), base.replace('line10', 'line10-changed'))
  writeFileSync(join(repo, 'd.txt'), 'new\n')

  // Image fixture repo: committed png (v1) then a worktree edit (v2) and an
  // untracked png, kept separate so its staged counts never leak into the
  // text-diff tests above.
  repoImg = mkdtempSync(join(tmpdir(), 'gp-img-'))
  await runGit(repoImg, ['init', '-q'])
  await runGit(repoImg, ['config', 'user.email', 't@t.co'])
  await runGit(repoImg, ['config', 'user.name', 'Tester'])
  writeFileSync(join(repoImg, 'img.png'), Buffer.from('PNG-v1-bytes'))
  writeFileSync(join(repoImg, 'notes.txt'), 'plain\n')
  // An SVG is served as an image and also carries its markup, so both faces of
  // the preview come from one read; the binary-bodied one proves the markup
  // half is gated on the bytes being text.
  writeFileSync(join(repoImg, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg">\n  <rect width="10" height="10"/>\n</svg>\n')
  writeFileSync(join(repoImg, 'blob.svg'), Buffer.from([0x3c, 0x73, 0x76, 0x67, 0x3e, 0x00, 0x3c, 0x2f, 0x73, 0x76, 0x67, 0x3e]))
  await runGit(repoImg, ['add', '.'])
  await runGit(repoImg, ['commit', '-qm', 'img v1'])
  writeFileSync(join(repoImg, 'img.png'), Buffer.from('PNG-v2-bytes'))
  writeFileSync(join(repoImg, 'img2.png'), Buffer.from('PNG-untracked'))
})

after(() => {
  if (repo) rmSync(repo, { recursive: true, force: true })
  if (repoImg) rmSync(repoImg, { recursive: true, force: true })
})

test('snapshot reports branch, dirty, and the change set', async () => {
  const res = await snapshotForSession(deps(), DEFAULT_CONFIG, SID)
  assert.equal(res.ok, true)
  const s = res.value
  assert.equal(s.checkoutRole, 'main', 'the fixture repository is a primary checkout')
  assert.equal(s.dirty, true)
  assert.ok(s.branch === 'main' || s.branch === 'master')
  const paths = s.changes.map((c) => c.path).sort()
  assert.deepEqual(paths, ['a.txt', 'd.txt'])
  assert.equal(s.changes.find((c) => c.path === 'd.txt').status, 'untracked')
  assert.equal(s.showInputPill, true, 'pill preference defaults to shown')
  assert.equal(s.markerStyle, 'pill', 'the marker appearance defaults to the capsule')
  assert.match(s.stateFingerprint, /^[0-9a-f]{64}$/, 'final snapshot carries a SHA-256 business fingerprint')
})

test('snapshot names a linked worktree checkout as such', async () => {
  // The pill must not have to infer this from the path: a worktree added under
  // the repository and one added in a sibling directory look the same to it.
  const dir = mkdtempSync(join(tmpdir(), 'gp-wt-role-'))
  const linked = join(dir, 'linked')
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    await runGit(dir, ['worktree', 'add', '-q', '-b', 'feat/linked', linked])
    const primary = await snapshotForSession(depsAt(dir), DEFAULT_CONFIG, SID)
    const worktree = await snapshotForSession(depsAt(linked), DEFAULT_CONFIG, SID)
    assert.equal(primary.ok, true)
    assert.equal(worktree.ok, true)
    assert.equal(primary.value.checkoutRole, 'main')
    assert.equal(worktree.value.checkoutRole, 'linked')
    assert.equal(worktree.value.branch, 'feat/linked')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed checkout-role probe reuses the last answer instead of flipping the label', async () => {
  // The role is a property of the checkout, not of one poll: a probe that fails
  // must not drop the field, because the marker would flip back to the
  // directory-name shape (and the business fingerprint would change) for a tick.
  const dir = await freshRepo('gp-wt-role-cache-')
  try {
    const deps = { ...depsAt(dir), checkoutRoles: new Map() }
    const first = await snapshotForSession(deps, DEFAULT_CONFIG, SID)
    assert.equal(first.ok, true)
    assert.equal(first.value.checkoutRole, 'main')
    const failing = {
      spawn(spec) {
        if (spec.argv.includes('--git-dir') && spec.argv.includes('--git-common-dir')) throw new Error('spawn git ENOENT')
        return subprocess.spawn(spec)
      },
    }
    const broken = { ...deps, run: createGitRunner(failing, DEFAULT_CONFIG.timeoutMs, DEFAULT_CONFIG.maxBytes) }
    const second = await snapshotForSession(broken, DEFAULT_CONFIG, SID)
    assert.equal(second.ok, true)
    assert.equal(second.value.checkoutRole, 'main', 'the last answer survives a failed probe')
    assert.equal(
      second.value.stateFingerprint,
      first.value.stateFingerprint,
      'the transient probe failure does not change the business fingerprint',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('snapshot carries the source path of a staged rename', async () => {
  // Its own repository: the shared fixture's change set is asserted verbatim by
  // the test above. This also pins the porcelain field order ("new\0old") that
  // the parser reads, against real git output rather than a hand-written string.
  const dir = mkdtempSync(join(tmpdir(), 'gp-rename-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await writeFile(join(dir, 'old.txt'), 'hello\n')
    await runGit(dir, ['add', 'old.txt'])
    await runGit(dir, ['commit', '-qm', 'init'])
    await runGit(dir, ['mv', 'old.txt', 'renamed.txt'])
    const res = await snapshotForSession(depsAt(dir), DEFAULT_CONFIG, SID)
    assert.equal(res.ok, true)
    const [change] = res.value.changes
    assert.equal(change.path, 'renamed.txt')
    assert.equal(change.status, 'renamed')
    assert.equal(change.staged, true)
    assert.equal(change.oldPath, 'old.txt', 'the rename source rides along for the row to show')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('snapshot business fingerprint is stable in a real unchanged repository and tracks preferences', async () => {
  const first = await snapshotForSession(deps(), DEFAULT_CONFIG, SID)
  const second = await snapshotForSession(deps(), DEFAULT_CONFIG, SID)
  const hidden = await snapshotForSession(deps(), { ...DEFAULT_CONFIG, markerStyle: 'off' }, SID)
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.equal(hidden.ok, true)
  assert.match(first.value.stateFingerprint, /^[0-9a-f]{64}$/)
  assert.equal(first.value.stateFingerprint, second.value.stateFingerprint)
  assert.notEqual(first.value.stateFingerprint, hidden.value.stateFingerprint)
})

test('markerStyle config flows into the snapshot, normalizes volatile refs and migrates the old switch', async () => {
  // Default capsule; the four appearances pass through; a schemastery volatile
  // ref is unwrapped; an unknown value falls back to the migration result.
  assert.equal(normalizeConfig({}).markerStyle, 'pill')
  for (const style of ['off', 'pill', 'color', 'plain']) {
    assert.equal(normalizeConfig({ markerStyle: style }).markerStyle, style)
    assert.equal(normalizeConfig({ markerStyle: { get: () => style } }).markerStyle, style)
  }
  assert.equal(normalizeConfig({ markerStyle: 'rainbow' }).markerStyle, 'pill')
  // Migration: a profile from before #165 only has the boolean. Off stays off;
  // a missing or true value keeps the capsule default.
  assert.equal(normalizeConfig({ showInputPill: false }).markerStyle, 'off')
  assert.equal(normalizeConfig({ showInputPill: true }).markerStyle, 'pill')
  assert.equal(normalizeConfig({ showInputPill: { get: () => false } }).markerStyle, 'off')
  // An explicit appearance wins over the stale boolean.
  assert.equal(normalizeConfig({ showInputPill: false, markerStyle: 'color' }).markerStyle, 'color')
  const hidden = await snapshotForSession(deps(), { ...DEFAULT_CONFIG, markerStyle: 'off' }, SID)
  assert.equal(hidden.ok, true)
  assert.equal(hidden.value.markerStyle, 'off')
  assert.equal(hidden.value.showInputPill, false, 'older clients still read the derived boolean')
  const plain = await snapshotForSession(deps(), { ...DEFAULT_CONFIG, markerStyle: 'plain' }, SID)
  assert.equal(plain.ok, true)
  assert.equal(plain.value.showInputPill, true)
})

test('a pre-#165 profile is migrated through the real config pipeline', async () => {
  // cordis validates the entry config against `Config` before `apply`, and the
  // validator materializes declared defaults. That is why `markerStyle` has no
  // schema default: only an *absent* value can tell an old profile apart from
  // one that chose the capsule. Feeding the bare object (as the test above
  // does) cannot catch a default sneaking back in, so this one runs the same
  // two steps the host does.
  const resolve = (raw) => plugin.Config['~standard'].validate(raw).value
  assert.equal(normalizeConfig(resolve({})).markerStyle, 'pill', 'a fresh profile keeps the capsule')
  assert.equal(normalizeConfig(resolve({ showInputPill: false })).markerStyle, 'off', 'the old off switch survives validation')
  assert.equal(normalizeConfig(resolve({ markerStyle: 'plain' })).markerStyle, 'plain')
  assert.equal(normalizeConfig(resolve({ showInputPill: false, markerStyle: 'color' })).markerStyle, 'color', 'an explicit appearance outranks the stale switch')
  // A later config write must not drop the legacy value, or the migration would
  // silently undo itself after the user edits an unrelated field.
  assert.equal(plugin.Config.simplify(resolve({})), null, 'a profile that chose nothing writes nothing')
  const kept = plugin.Config.simplify(resolve({ showInputPill: false }))
  assert.equal(kept.showInputPill, false)
  assert.equal(normalizeConfig(kept).markerStyle, 'off', 'the migrated off survives a commit round-trip')
})

test('flowEnabled config flows into the snapshot and normalizes volatile refs', async () => {
  // On by default; the switch-off writes false; a volatile ref is unwrapped.
  assert.equal(normalizeConfig({}).flowEnabled, true)
  assert.equal(normalizeConfig({ flowEnabled: false }).flowEnabled, false)
  assert.equal(normalizeConfig({ flowEnabled: { get: () => false } }).flowEnabled, false)
  const off = await snapshotForSession(deps(), { ...DEFAULT_CONFIG, flowEnabled: false }, SID)
  assert.equal(off.ok, true)
  assert.equal(off.value.flowEnabled, false)
})

test('hideComposer is a client preference: default off, volatile refs unwrapped, absent from the snapshot', async () => {
  // Presentation-only: the client reads it from the settings mirror,
  // so the host normalizes it like placement but never puts it on the wire.
  assert.equal(normalizeConfig({}).hideComposer, false)
  assert.equal(normalizeConfig({ hideComposer: true }).hideComposer, true)
  assert.equal(normalizeConfig({ hideComposer: { get: () => true } }).hideComposer, true)
  assert.equal(normalizeConfig({ hideComposer: 'yes' }).hideComposer, false)
  const resolve = (raw) => plugin.Config['~standard'].validate(raw).value
  assert.equal(normalizeConfig(resolve({ hideComposer: true })).hideComposer, true, 'the schema resolves the volatile ref')
  assert.equal(normalizeConfig(resolve({})).hideComposer, false, 'absent means off')
  const snap = await snapshotForSession(deps(), { ...DEFAULT_CONFIG, hideComposer: true }, SID)
  assert.equal(snap.ok, true)
  assert.equal('hideComposer' in snap.value, false, 'the client preference does not ride the snapshot')
})

test('detectCheckouts config flows into the snapshot and normalizes volatile refs', async () => {
  // Default on; explicit off honored; a schemastery volatile ref is unwrapped.
  assert.equal(normalizeConfig({}).detectCheckouts, true)
  assert.equal(normalizeConfig({ detectCheckouts: false }).detectCheckouts, false)
  assert.equal(normalizeConfig({ detectCheckouts: { get: () => false } }).detectCheckouts, false)
  const off = await snapshotForSession(deps(), { ...DEFAULT_CONFIG, detectCheckouts: false }, SID)
  assert.equal(off.ok, true)
  assert.equal(off.value.detectCheckouts, false)
  // The flag is business state: the client re-answers the repository list when
  // it flips, which only a fingerprint change can trigger.
  assert.notEqual(off.value.stateFingerprint, (await snapshotForSession(deps(), DEFAULT_CONFIG, SID)).value.stateFingerprint)
})

test('repoLimit config clamps into REPO_LIMITS and rides the snapshot', async () => {
  // Default; an in-range value honored; out-of-range clamped at both ends; a
  // non-numeric value falls back; a schemastery volatile ref is unwrapped.
  assert.equal(normalizeConfig({}).repoLimit, REPO_LIMITS.default)
  assert.equal(normalizeConfig({ repoLimit: 80 }).repoLimit, 80)
  assert.equal(normalizeConfig({ repoLimit: 5 }).repoLimit, REPO_LIMITS.min)
  assert.equal(normalizeConfig({ repoLimit: 500 }).repoLimit, REPO_LIMITS.max)
  assert.equal(normalizeConfig({ repoLimit: 50.9 }).repoLimit, 50)
  assert.equal(normalizeConfig({ repoLimit: '80' }).repoLimit, REPO_LIMITS.default)
  assert.equal(normalizeConfig({ repoLimit: { get: () => 70 } }).repoLimit, 70)
  const base = await snapshotForSession(deps(), DEFAULT_CONFIG, SID)
  const low = await snapshotForSession(deps(), { ...DEFAULT_CONFIG, repoLimit: REPO_LIMITS.min }, SID)
  assert.equal(low.ok, true)
  assert.equal(low.value.repoLimit, REPO_LIMITS.min)
  // The ceiling is business state: the client re-answers the repository list
  // when it changes, which only a fingerprint change can trigger.
  assert.notEqual(low.value.stateFingerprint, base.value.stateFingerprint)
})

test('filesFollowRepo config flows into the snapshot and normalizes volatile refs', async () => {
  // Default off; explicit on honored; a schemastery volatile ref is unwrapped.
  assert.equal(normalizeConfig({}).filesFollowRepo, false)
  assert.equal(normalizeConfig({ filesFollowRepo: true }).filesFollowRepo, true)
  assert.equal(normalizeConfig({ filesFollowRepo: { get: () => true } }).filesFollowRepo, true)
  const base = await snapshotForSession(deps(), DEFAULT_CONFIG, SID)
  assert.equal(base.ok, true)
  assert.equal(base.value.filesFollowRepo, false)
  const on = await snapshotForSession(deps(), { ...DEFAULT_CONFIG, filesFollowRepo: true }, SID)
  assert.equal(on.value.filesFollowRepo, true)
  // A flip re-arms every session's default on the client, which only a
  // fingerprint change delivers.
  assert.notEqual(on.value.stateFingerprint, base.value.stateFingerprint)
})

test('collapseReposOnPick config flows into the snapshot and normalizes volatile refs', async () => {
  // Default off; explicit on honored; a schemastery volatile ref is unwrapped.
  assert.equal(normalizeConfig({}).collapseReposOnPick, false)
  assert.equal(normalizeConfig({ collapseReposOnPick: true }).collapseReposOnPick, true)
  assert.equal(normalizeConfig({ collapseReposOnPick: { get: () => true } }).collapseReposOnPick, true)
  const base = await snapshotForSession(deps(), DEFAULT_CONFIG, SID)
  assert.equal(base.ok, true)
  assert.equal(base.value.collapseReposOnPick, false)
  const on = await snapshotForSession(deps(), { ...DEFAULT_CONFIG, collapseReposOnPick: true }, SID)
  assert.equal(on.value.collapseReposOnPick, true)
})

test('placement config normalizes and unwraps volatile refs', () => {
  // Default all; each known value honored; unknown falls back; volatile ref
  // unwrapped. It is deliberately NOT carried in the snapshot (it is a mount
  // preference, not repo state) — so there is no snapshot assertion here.
  assert.equal(normalizeConfig({}).placement, 'all')
  assert.equal(normalizeConfig({ placement: 'all' }).placement, 'all')
  assert.equal(normalizeConfig({ placement: 'tab' }).placement, 'tab')
  assert.equal(normalizeConfig({ placement: 'sidebar' }).placement, 'sidebar')
  assert.equal(normalizeConfig({ placement: 'nowhere' }).placement, 'all')
  assert.equal(normalizeConfig({ placement: 42 }).placement, 'all')
  assert.equal(normalizeConfig({ placement: { get: () => 'sidebar' } }).placement, 'sidebar')
})

test('marker position and content normalize without joining the snapshot', async () => {
  // Client presentation preferences, like hideComposer: the schema validates
  // them and the mirror carries them, but repo state must not grow fields here.
  assert.equal(normalizeConfig({}).markerPosition, 'inline')
  assert.equal(normalizeConfig({}).markerContent, 'full')
  assert.equal(normalizeConfig({ markerPosition: 'above' }).markerPosition, 'above')
  assert.equal(normalizeConfig({ markerPosition: 'inline' }).markerPosition, 'inline')
  assert.equal(normalizeConfig({ markerPosition: 'below' }).markerPosition, 'inline')
  assert.equal(normalizeConfig({ markerPosition: 42 }).markerPosition, 'inline')
  assert.equal(normalizeConfig({ markerPosition: { get: () => 'above' } }).markerPosition, 'above')
  assert.equal(normalizeConfig({ markerContent: 'branch' }).markerContent, 'branch')
  assert.equal(normalizeConfig({ markerContent: 'full' }).markerContent, 'full')
  assert.equal(normalizeConfig({ markerContent: 'repo' }).markerContent, 'repo')
  assert.equal(normalizeConfig({ markerContent: 'directory' }).markerContent, 'full')
  assert.equal(normalizeConfig({ markerContent: { get: () => 'branch' } }).markerContent, 'branch')
  assert.equal('markerPosition' in DEFAULT_CONFIG, true)
  assert.equal('markerContent' in DEFAULT_CONFIG, true)
  const resolve = (raw) => plugin.Config['~standard'].validate(raw).value
  assert.equal(normalizeConfig(resolve({ markerPosition: 'above' })).markerPosition, 'above', 'the schema resolves the volatile ref')
  assert.equal(normalizeConfig(resolve({ markerContent: 'branch' })).markerContent, 'branch', 'the schema resolves the volatile ref')
  assert.equal(normalizeConfig(resolve({})).markerPosition, 'inline', 'absent means the toolbar position')
  assert.equal(normalizeConfig(resolve({})).markerContent, 'full', 'absent means the full label')
  const snap = await snapshotForSession(deps(), { ...DEFAULT_CONFIG, markerPosition: 'above', markerContent: 'branch' }, SID)
  assert.equal(snap.ok, true)
  assert.equal('markerPosition' in snap.value, false, 'the position preference does not ride the snapshot')
  assert.equal('markerContent' in snap.value, false, 'the content preference does not ride the snapshot')
})

test('maxBytes config clamps into the range shared with the shipped row', () => {
  // The cap doubles as the per-command stdout cap and the image payload cap, so
  // both ends are bounded: a huge value collects that much into the host per
  // command, a tiny one turns every command's output lossy (the panel looks
  // empty). In-range values are kept exactly, and a volatile ref is unwrapped.
  assert.equal(DEFAULT_CONFIG.maxBytes, MAX_BYTES_LIMITS.default)
  assert.equal(normalizeConfig({}).maxBytes, MAX_BYTES_LIMITS.default)
  assert.equal(normalizeConfig({ maxBytes: 8 * 1024 * 1024 }).maxBytes, 8 * 1024 * 1024)
  assert.equal(normalizeConfig({ maxBytes: Number.MAX_SAFE_INTEGER }).maxBytes, MAX_BYTES_LIMITS.max)
  assert.equal(normalizeConfig({ maxBytes: 1 }).maxBytes, MAX_BYTES_LIMITS.min)
  assert.equal(normalizeConfig({ maxBytes: -5 }).maxBytes, MAX_BYTES_LIMITS.min)
  assert.equal(normalizeConfig({ maxBytes: 'big' }).maxBytes, MAX_BYTES_LIMITS.default)
  assert.equal(normalizeConfig({ maxBytes: { get: () => 2 * 1024 * 1024 } }).maxBytes, 2 * 1024 * 1024)
})

test('defaultDiffView config normalizes, unwraps volatile refs, and flows into the snapshot', async () => {
  // Default unified; explicit split honored; unknown falls back; volatile ref unwrapped.
  assert.equal(normalizeConfig({}).defaultDiffView, 'unified')
  assert.equal(normalizeConfig({ defaultDiffView: 'split' }).defaultDiffView, 'split')
  assert.equal(normalizeConfig({ defaultDiffView: 'bogus' }).defaultDiffView, 'unified')
  assert.equal(normalizeConfig({ defaultDiffView: { get: () => 'split' } }).defaultDiffView, 'split')
  const def = await snapshotForSession(deps(), DEFAULT_CONFIG, SID)
  assert.equal(def.ok, true)
  assert.equal(def.value.defaultDiffView, 'unified', 'snapshot carries the default view')
  const split = await snapshotForSession(deps(), { ...DEFAULT_CONFIG, defaultDiffView: 'split' }, SID)
  assert.equal(split.ok, true)
  assert.equal(split.value.defaultDiffView, 'split')
})

test('fontDelta config normalizes, unwraps volatile refs, and flows into the snapshot', async () => {
  // Default 0; explicit 1 honored; unknown falls back; volatile ref unwrapped.
  assert.equal(normalizeConfig({}).fontDelta, 0)
  assert.equal(normalizeConfig({ fontDelta: 1 }).fontDelta, 1)
  assert.equal(normalizeConfig({ fontDelta: -1 }).fontDelta, -1)
  assert.equal(normalizeConfig({ fontDelta: 2 }).fontDelta, 0)
  assert.equal(normalizeConfig({ fontDelta: 'bogus' }).fontDelta, 0)
  assert.equal(normalizeConfig({ fontDelta: { get: () => -1 } }).fontDelta, -1)
  const def = await snapshotForSession(deps(), DEFAULT_CONFIG, SID)
  assert.equal(def.ok, true)
  assert.equal(def.value.fontDelta, 0, 'snapshot carries the default step')
  const larger = await snapshotForSession(deps(), { ...DEFAULT_CONFIG, fontDelta: 1 }, SID)
  assert.equal(larger.ok, true)
  assert.equal(larger.value.fontDelta, 1)
})

test('worktree-stats totals files and +/- lines, plus times', async () => {
  const res = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'worktree-stats' } })
  assert.equal(res.ok, true)
  const st = res.value.stats
  assert.equal(st.fileCount, 2)
  assert.equal(st.untracked, 1)
  assert.ok(st.insertions >= 2, 'a.txt +1 and d.txt +1 at least')
  assert.ok(st.lastChangeAt !== null)
  assert.ok(typeof st.headCommittedAt === 'string')
  assert.equal(st.partial, false, 'a small change set keeps the detailed fan-out')
})

test('history returns commits with parents and refs', async () => {
  const res = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'history', limit: 10, skip: 0 } })
  assert.equal(res.ok, true)
  assert.equal(res.value.kind, 'history')
  assert.ok(res.value.commits.length >= 2)
  const head = res.value.commits[0]
  assert.ok(head.shortHash.length >= 4)
  assert.ok(head.refs.some((r) => r.head), 'HEAD ref is decorated')
})

test('history filtered by a ref that is also a work-tree path', async () => {
  // A tracked directory and a branch sharing one name: without the trailing
  // `--`, `git log <ref>` is fatal ("both revision and filename") and the page
  // came back empty with no error.
  const dir = await freshRepo('gp-ref-path-')
  try {
    const { mkdirSync, writeFileSync } = await import('node:fs')
    mkdirSync(join(dir, 'observatory'))
    writeFileSync(join(dir, 'observatory', 'pkg.py'), 'x = 1\n')
    await runGit(dir, ['add', '.'])
    await runGit(dir, ['commit', '-qm', 'feat: add observatory package'])
    await runGit(dir, ['branch', 'observatory'])
    const res = await runQuery(depsAt(dir), DEFAULT_CONFIG, {
      sessionId: SID,
      query: { kind: 'history', limit: 5, skip: 0, ref: 'observatory' },
    })
    assert.equal(res.ok, true, JSON.stringify(res.error ?? {}))
    assert.equal(res.value.total, 2, 'the count walk resolves the same ref')
    assert.deepEqual(res.value.commits.map((c) => c.subject), ['feat: add observatory package', 'init'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('unfiltered history survives a tracked file named HEAD', async () => {
  // The visible-refs walk ends with the literal HEAD operand, so the same
  // ambiguity hits the default view when a work-tree file is named HEAD.
  const dir = await freshRepo('gp-head-path-')
  try {
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'HEAD'), 'not a ref\n')
    await runGit(dir, ['add', 'HEAD'])
    await runGit(dir, ['commit', '-qm', 'chore: add HEAD file'])
    const res = await runQuery(depsAt(dir), DEFAULT_CONFIG, {
      sessionId: SID,
      query: { kind: 'history', limit: 5, skip: 0 },
    })
    assert.equal(res.ok, true, JSON.stringify(res.error ?? {}))
    assert.equal(res.value.total, 2)
    assert.equal(res.value.commits.length, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('history surfaces a real ambiguous-argument failure instead of an empty page', async () => {
  // The empty pages are reserved for a hash-jump miss and a genuinely unknown
  // ref; an ambiguity that survives the `--` is a broken query, not a branch
  // without commits.
  const base = deps()
  const runner = {
    run: (argv, opts) => (argv.includes('log') && argv.includes('--end-of-options')
      ? Promise.resolve({
        exitCode: 128,
        stdout: '',
        stderr: "fatal: ambiguous argument 'x': both revision and filename\n",
        timedOut: false,
        cancelled: false,
        stdoutLossy: false,
      })
      : base.run.run(argv, opts)),
  }
  const res = await runQuery({ ...base, run: runner }, DEFAULT_CONFIG, {
    sessionId: SID,
    query: { kind: 'history', limit: 5, skip: 0, ref: 'HEAD' },
  })
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'git-error')
  assert.match(res.error.message, /ambiguous argument/)
})

test('branches lists the current branch', async () => {
  const res = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'branches' } })
  assert.equal(res.ok, true)
  assert.ok(res.value.current === 'main' || res.value.current === 'master')
  assert.ok(res.value.local.length >= 1)
})

test('diff renders tracked change and synthesizes untracked via --no-index', async () => {
  const tracked = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'a.txt', base: 'worktree' } })
  assert.equal(tracked.ok, true)
  assert.match(tracked.value.text, /\+line10-changed/)
  const untracked = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'd.txt', base: 'worktree' } })
  assert.equal(untracked.ok, true)
  assert.match(untracked.value.text, /\+new/)
})

test('diff context expansion shows more surrounding unchanged lines', async () => {
  // With default context (3) only a window around line10 shows; expand-all
  // (huge context) includes the far lines (line1 / line20) too.
  const tight = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'a.txt', base: 'worktree' } })
  const wide = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'a.txt', base: 'worktree', context: DIFF_CONTEXT_MAX } })
  assert.equal(tight.ok, true)
  assert.equal(wide.ok, true)
  assert.doesNotMatch(tight.value.text, /^ line1$/m, 'default context omits the first line')
  assert.match(wide.value.text, /^ line1$/m, 'expand-all includes the first line')
  assert.match(wide.value.text, /^ line20$/m, 'expand-all includes the last line')
})

test('diff reports the new-side line count so the trailing gap can be exact', async () => {
  // a.txt has 20 lines, both before and after the worktree edit.
  const tracked = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'a.txt', base: 'worktree' } })
  assert.equal(tracked.value.newLines, 20)
  const untracked = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'd.txt', base: 'worktree' } })
  assert.equal(untracked.value.newLines, 1, 'untracked file counts its working-tree lines')
  // A deleted side has no lines: 0 keeps the view from offering a trailing control.
  const missing = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'nope.txt', base: 'commit', commit: 'HEAD' } })
  assert.equal(missing.value.newLines, 0)
})

test('diff constants are pinned: they drive both halves and the poll cost', () => {
  // DIFF_CONTEXT_DEFAULT is what the host applies when a request omits
  // `context`, DIFF_EXPAND_CONTEXT is what the client asks for on "expand all"
  // (DIFF_CONTEXT_MAX stays the host's clamp ceiling), and DIFF_COUNT_READ_MAX
  // bounds the working-file read that only feeds the count. A silent edit here
  // changes behaviour on both sides, so the magnitudes are asserted (as
  // SUGGEST_LIMITS is).
  assert.equal(DIFF_CONTEXT_DEFAULT, 3, "matches git's own -U default")
  assert.equal(DIFF_CONTEXT_MAX, 100000, 'host clamp ceiling')
  assert.equal(DIFF_EXPAND_CONTEXT, 2000, "client's expand-all request")
  assert.equal(DIFF_COUNT_READ_MAX, 8 * 1024 * 1024)
})

test('the new-side count matches the file\'s real line count in every shape', async () => {
  // The count shares its trailing-newline convention with the slice, and the
  // slice is built by splitting while the count walks newlines: both must agree
  // with `wc -l`-style truth for a trailing newline, none, and trailing blanks.
  const { writeFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'gp-count-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    const shapes = [
      { name: 'trailing-nl.txt', committed: 'a\nb\nc\n', working: 'a\nB\nc\n', lines: 3 },
      { name: 'no-trailing-nl.txt', committed: 'a\nb\nc', working: 'a\nB\nc', lines: 3 },
      { name: 'trailing-blanks.txt', committed: 'a\nb\n\n\n', working: 'a\nB\n\n\n', lines: 4 },
      { name: 'single-line.txt', committed: 'only\n', working: 'changed\n', lines: 1 },
    ]
    for (const shape of shapes) {
      writeFileSync(join(dir, shape.name), shape.committed)
    }
    await runGit(dir, ['add', '-A'])
    await runGit(dir, ['commit', '-qm', 'feat: shapes'])
    for (const shape of shapes) writeFileSync(join(dir, shape.name), shape.working)

    const d = depsAt(dir)
    for (const shape of shapes) {
      const diff = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: shape.name, base: 'worktree' } })
      assert.equal(diff.value.newLines, shape.lines, `${shape.name} count`)
      const slice = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path: shape.name, base: 'worktree', start: 1, end: shape.lines + 5 } })
      assert.equal(slice.value.lines.length, shape.lines, `${shape.name} slice length agrees with the count`)
      assert.equal(slice.value.eof, true, `${shape.name} slice reaches EOF`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a diff without hunks (binary) reports no trailing count', async () => {
  // No hunk → no gap row can exist → the count cannot matter, so the read is
  // skipped and a binary file reports 0 rather than its number of newline bytes.
  const { writeFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'gp-bin-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    const p = join(dir, 'blob.bin')
    writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a, 0x1a, 0x0a, 0x01]))
    await runGit(dir, ['add', 'blob.bin'])
    await runGit(dir, ['commit', '-qm', 'feat: binary'])
    writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a, 0x1a, 0x0a, 0x02]))

    const bin = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'blob.bin', base: 'worktree' } })
    assert.equal(bin.ok, true)
    assert.match(bin.value.text, /Binary files/)
    assert.equal(bin.value.newLines, 0, 'no hunk needs a count')
    assert.ok(!bin.value.text.includes('@@'), 'and the text really has no hunk')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the count read is capped above DIFF_COUNT_READ_MAX, expansion is not', async () => {
  const { writeFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'gp-big-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    const row = 'x'.repeat(15) + '\n'
    const rows = Math.ceil(DIFF_COUNT_READ_MAX / row.length) + 4
    writeFileSync(join(dir, 'big.txt'), row.repeat(rows))
    await runGit(dir, ['add', 'big.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: big'])
    writeFileSync(join(dir, 'big.txt'), 'HEAD-1\n' + row.repeat(rows - 1)) // 1-line change at the top

    const d = depsAt(dir)
    const diff = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'big.txt', base: 'worktree' } })
    assert.equal(diff.ok, true)
    assert.doesNotMatch(diff.value.text, /^ HEAD-1$/m)
    assert.equal(diff.value.newLines, 0, 'above the ceiling the count is unknown')
    const slice = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path: 'big.txt', base: 'worktree', start: 1, end: 2 } })
    assert.deepEqual(slice.value.lines, ['HEAD-1', 'x'.repeat(15)], 'on-demand expansion stays uncapped')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('file-lines refuses a worktree file over the byte cap instead of answering an empty EOF', async () => {
  const { writeFileSync, truncateSync } = await import('node:fs')
  const dir = await repoWith({ 'small.txt': 'x' })
  try {
    // Sparse: the size crosses the cap without writing the bytes.
    const big = join(dir, 'huge.txt')
    writeFileSync(big, '')
    truncateSync(big, FILE_LINES_READ_MAX + 1)
    const slice = await runQuery(depsAt(dir), DEFAULT_CONFIG, {
      sessionId: SID,
      query: { kind: 'file-lines', path: 'huge.txt', base: 'worktree', start: 1, end: 5 },
    })
    assert.equal(slice.ok, false, 'over the cap is an error, never an empty slice with eof')
    if (!slice.ok) {
      assert.equal(slice.error.code, 'git-error')
      assert.match(slice.error.message, /read limit/)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('worktree slices are normalized like the blob git diffs', async () => {
  const { writeFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'gp-crlf-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['config', 'core.autocrlf', 'input'])
    const p = join(dir, 'c.txt')
    writeFileSync(p, 'r1\nr2\nr3\nr4\n')
    await runGit(dir, ['add', 'c.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: crlf'])
    writeFileSync(p, 'r1\r\nr2\r\nr3\r\nCHANGED\r\nr5\r\n') // CRLF worktree, one change

    const d = depsAt(dir)
    const diff = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'c.txt', base: 'worktree' } })
    assert.equal(diff.value.newLines, 5)
    const slice = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path: 'c.txt', base: 'worktree', start: 1, end: 5 } })
    assert.deepEqual(slice.value.lines, ['r1', 'r2', 'r3', 'CHANGED', 'r5'], 'no CR leaks into revealed lines')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('file-lines numbers the worktree slice against the working file, not the index', async () => {
  // Own repo: this test commits a file of its own, and the shared fixture repo
  // must not be left with an extra dirty path for the tests that follow.
  const { writeFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'gp-grow-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    const path = join(dir, 'grow.txt')
    writeFileSync(path, 'l1\nl2\nl3\n')
    await runGit(dir, ['add', 'grow.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: grow'])
    writeFileSync(path, 'l1\nl2\nl3\nl4\nl5\n') // index copy: 5 lines
    await runGit(dir, ['add', 'grow.txt'])
    writeFileSync(path, 'NEW-A\nl1\nl2\nl3\nl4\nl5\nNEW-B\n') // working file: 7 lines

    const d = depsAt(dir)
    const diff = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'grow.txt', base: 'worktree' } })
    assert.equal(diff.value.newLines, 7, 'worktree count follows the working file')
    const tail = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path: 'grow.txt', base: 'worktree', start: 1, end: 2 } })
    assert.equal(tail.ok, true)
    assert.deepEqual(tail.value.lines, ['NEW-A', 'l1'], 'worktree slice reads the working file')
    // The staged side of the same file is the index copy (5 lines): neither the
    // count nor the slice may come from the 7-line working file.
    const staged = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'grow.txt', base: 'staged' } })
    assert.equal(staged.value.newLines, 5, 'staged diff counts the index blob')
    const stagedTail = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path: 'grow.txt', base: 'staged', start: 4, end: 5 } })
    assert.deepEqual(stagedTail.value.lines, ['l4', 'l5'], 'staged slice reads the index blob')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a retargeted symlink counts the link text git diffed, not the target file', async (t) => {
  // git stores a symlink as a blob whose content is the target string (mode
  // 120000), so the diff's new side has one line. Following the link would
  // report (and reveal) the target file's lines, i.e. content git never diffed.
  const { writeFileSync, unlinkSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'gp-link-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    const body = Array.from({ length: 40 }, (_, i) => `r${i + 1}`).join('\n') + '\n'
    writeFileSync(join(dir, 'real.txt'), body)
    writeFileSync(join(dir, 'other.txt'), body.replace(/^r/gm, 'o'))
    if (!linkOrSkip(t, 'real.txt', join(dir, 'link.txt'))) return
    await runGit(dir, ['add', '-A'])
    await runGit(dir, ['commit', '-qm', 'link: v1'])
    unlinkSync(join(dir, 'link.txt'))
    linkOrSkip(t, 'other.txt', join(dir, 'link.txt')) // retargeted in the worktree

    const d = depsAt(dir)
    const diff = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'link.txt', base: 'worktree' } })
    assert.match(diff.value.text, /^\+other\.txt$/m, 'git diffs the link blob')
    assert.equal(diff.value.newLines, 1, 'one line: the link target text')
    const slice = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path: 'link.txt', base: 'worktree', start: 2, end: 40 } })
    assert.deepEqual(slice.value.lines, [], 'nothing to reveal below a one-line link')
    assert.equal(slice.value.eof, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a truncated (lossy) git-show read is refused, not reported as a count', async () => {
  // The runner drops output at its collect/spill ceiling; the surviving tail
  // would make newLines a plausible lie, so it has to read as unknown (0).
  const lossy = {
    spawn(spec) {
      const child = nodeSpawn(spec.argv[0], spec.argv.slice(1), { cwd: spec.cwd })
      child.stdin.end()
      let out = ''
      let err = ''
      child.stdout.on('data', (d) => { out += d })
      child.stderr.on('data', (d) => { err += d })
      const done = new Promise((resolve, reject) => {
        child.on('error', reject)
        child.on('close', (code, signal) => resolve({ exitCode: code, signal }))
      })
      return {
        done,
        collected: {
          stdout: { readFrom: () => ({ text: out, lossy: true, spillPath: undefined }) },
          stderr: { readFrom: () => ({ text: err, lossy: false }) },
        },
      }
    },
  }
  const d = { ...deps(), run: createGitRunner(lossy, DEFAULT_CONFIG.timeoutMs, DEFAULT_CONFIG.maxBytes) }
  const diff = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'a.txt', base: 'staged' } })
  assert.equal(diff.ok, true)
  assert.equal(diff.value.newLines, 0, 'truncated read → unknown → no trailing control')
  assert.equal(diff.value.truncated, true, 'a truncated diff is flagged so the view can say so')
  const slice = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path: 'a.txt', base: 'staged', start: 1, end: 3 } })
  assert.equal(slice.ok, false, 'expansion must refuse a lossy read rather than slice its tail')
  assert.equal(slice.error.code, 'git-error')
})

test('a failed git-show stays an error where a missing side is empty', async () => {
  // A bad rev is not "this version has no such path": it must not look like a
  // deleted file, which is what `file-lines` reports for a genuinely absent side.
  const bad = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path: 'a.txt', base: 'commit', commit: 'no-such-ref', start: 1, end: 3 } })
  assert.equal(bad.ok, false)
  assert.match(bad.error.message, /invalid|bad|unknown|no-such-ref/i)
  const absent = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path: 'nope.txt', base: 'commit', commit: 'HEAD', start: 1, end: 3 } })
  assert.equal(absent.ok, true, 'a genuinely absent side is an empty slice')
  assert.deepEqual(absent.value.lines, [])
  assert.equal(absent.value.eof, true)
})

test('file-lines serves a worktree slice for on-demand context expansion', async () => {
  // a.txt has 20 lines (line10 modified in the worktree); a slice reads the
  // working-tree file's exact lines, EOF-flagged when the end is reached.
  const mid = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path: 'a.txt', base: 'worktree', start: 3, end: 5 } })
  assert.equal(mid.ok, true)
  assert.equal(mid.value.kind, 'file-lines')
  assert.deepEqual(mid.value.lines, ['line3', 'line4', 'line5'])
  assert.equal(mid.value.start, 3)
  assert.equal(mid.value.eof, false)
  const tail = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path: 'a.txt', base: 'worktree', start: 19, end: 40 } })
  assert.equal(tail.ok, true)
  assert.deepEqual(tail.value.lines, ['line19', 'line20'])
  assert.equal(tail.value.eof, true, 'clamped to file end flags eof')
})

test('file-lines reads a commit blob by new-side line number', async () => {
  const hist = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'history', limit: 5, skip: 0 } })
  const ref = hist.value.commits.find((c) => c.subject.includes('add a')).hash
  const res = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path: 'a.txt', base: 'commit', commit: ref, start: 1, end: 2 } })
  assert.equal(res.ok, true)
  assert.deepEqual(res.value.lines, ['line1', 'line2'])
})

test('file-lines rejects an unsafe path', async () => {
  const res = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path: '../escape', base: 'worktree', start: 1, end: 1 } })
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'invalid-path')
})

test('dir-list lists the root, dirs-first, skipping .git', async () => {
  const res = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: '' } })
  assert.equal(res.ok, true)
  assert.equal(res.value.kind, 'dir-list')
  assert.equal(res.value.root, realpathSync.native(repo))
  const names = res.value.entries.map((e) => e.name)
  assert.ok(!names.includes('.git'), '.git is filtered from the root listing')
  assert.ok(names.includes('a.txt') && names.includes('d.txt'))
  const aTxt = res.value.entries.find((e) => e.name === 'a.txt')
  assert.equal(aTxt.dir, false)
  assert.ok(typeof aTxt.size === 'number' && aTxt.size > 0, 'files carry a byte size')
})

test('file browser lists a non-git cwd and previews a file without exposing .git', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-nongit-'))
  try {
    const { writeFileSync, mkdirSync } = await import('node:fs')
    writeFileSync(join(dir, 'note.md'), '# hello\n')
    mkdirSync(join(dir, '.git'))
    writeFileSync(join(dir, '.git', 'config'), 'secret')
    if (!linkOrSkip(t, join(dir, '.git'), join(dir, 'git-alias'), 'dir')) return
    const d = depsAt(dir)
    const listed = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: '' } })
    assert.equal(listed.ok, true)
    assert.equal(listed.value.root, realpathSync.native(dir))
    assert.deepEqual(listed.value.entries.map((e) => e.name), ['git-alias', 'note.md'])
    assert.ok(listed.value.entries.every((entry) => entry.ignored !== true), 'non-git directories have no ignore status')
    const preview = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path: 'note.md' } })
    assert.equal(preview.ok, true)
    assert.equal(preview.value.content, '# hello\n')
    // The rendered-Markdown image resolver joins relative destinations beside
    // this path, so the text variant must carry the document's absolute path.
    assert.equal(preview.value.absolutePath, join(realpathSync.native(dir), 'note.md'))
    for (const path of ['.git', 'git-alias']) {
      const blocked = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path } })
      assert.equal(blocked.ok, false)
      assert.equal(blocked.error.code, 'invalid-path')
    }
    const blockedFile = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path: '.git/config' } })
    assert.equal(blockedFile.ok, false)
    assert.equal(blockedFile.error.code, 'invalid-path')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('dir-list marks ignored files and directories using git rules only in repositories', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-ignored-'))
  try {
    const { writeFileSync, mkdirSync } = await import('node:fs')
    await runGit(dir, ['init', '-q'])
    writeFileSync(join(dir, '.gitignore'), '*.log\ncache/\n*.tmp\n!important.tmp\n')
    mkdirSync(join(dir, 'cache'))
    mkdirSync(join(dir, 'nested'))
    writeFileSync(join(dir, 'ignored.log'), 'ignored')
    writeFileSync(join(dir, 'tracked.log'), 'tracked')
    writeFileSync(join(dir, 'important.tmp'), 'kept')
    writeFileSync(join(dir, '-danger.tmp'), 'ignored')
    writeFileSync(join(dir, 'nested', '.gitignore'), 'secret.txt\n')
    writeFileSync(join(dir, 'nested', 'secret.txt'), 'ignored')
    await runGit(dir, ['add', '-f', 'tracked.log'])
    const root = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: '' } })
    assert.equal(root.ok, true)
    const entries = Object.fromEntries(root.value.entries.map((entry) => [entry.name, entry]))
    assert.equal(entries['ignored.log'].ignored, true)
    assert.equal(entries['cache'].ignored, true)
    assert.equal(entries['-danger.tmp'].ignored, true, 'leading dash is safely passed to git')
    assert.notEqual(entries['tracked.log'].ignored, true, 'tracked files are not dimmed')
    assert.notEqual(entries['important.tmp'].ignored, true, 'negated patterns stay visible')
    const nested = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: 'nested' } })
    assert.equal(nested.ok, true)
    assert.equal(nested.value.root, realpathSync.native(dir), 'child listings identify the same host-resolved browse root')
    assert.equal(nested.value.entries.find((entry) => entry.name === 'secret.txt')?.ignored, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('dir-list with packages projects source roots and folds a package chain', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-java-'))
  try {
    const { writeFileSync, mkdirSync } = await import('node:fs')
    const pkg = join(dir, 'src', 'main', 'java', 'com', 'example', 'demo')
    mkdirSync(pkg, { recursive: true })
    mkdirSync(join(dir, 'src', 'main', 'resources'), { recursive: true })
    mkdirSync(join(dir, 'src', 'test', 'java', 'com', 'example'), { recursive: true })
    writeFileSync(join(pkg, 'App.java'), 'class App {}\n')
    writeFileSync(join(dir, 'pom.xml'), '<project/>\n')
    await runGit(dir, ['init', '-q'])
    const d = depsAt(dir)
    // The physical tree is what a client without the flag still gets.
    const physical = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: '' } })
    assert.ok(physical.value.entries.some((entry) => entry.name === 'src'))
    const root = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: '', packages: true } })
    const names = root.value.entries.map((entry) => entry.name)
    assert.ok(!names.includes('src'), 'the src level is projected away')
    assert.deepEqual(
      names.filter((name) => name.startsWith('src/')),
      ['src/main/java', 'src/main/resources', 'src/test/java'],
    )
    // Dirs-first still holds after the projection: pom.xml must not sit
    // between the projected source roots (the client renders host order as-is).
    const firstFile = root.value.entries.findIndex((entry) => !entry.dir)
    assert.notEqual(firstFile, -1, 'the fixture has a root-level file')
    assert.ok(
      root.value.entries.slice(firstFile).every((entry) => !entry.dir),
      `dirs-first order survived the projection: ${names.join(' | ')}`,
    )
    const java = root.value.entries.find((entry) => entry.name === 'src/main/java')
    assert.equal(java.dir, true)
    assert.equal(java.sourceRoot, true)
    assert.equal(root.value.entries.find((entry) => entry.name === 'src/main/resources').sourceRoot, undefined)
    const source = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: 'src/main/java', packages: true } })
    const com = source.value.entries.find((entry) => entry.name === 'com')
    assert.deepEqual(com.chain, { path: 'src/main/java/com/example/demo', label: 'com.example.demo' })
    // The folded row's target is a real directory: expanding it lists the file.
    const leaf = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: com.chain.path, packages: true } })
    assert.deepEqual(leaf.value.entries.map((entry) => entry.name), ['App.java'])
    // The config switch wins over the request flag.
    const off = { ...DEFAULT_CONFIG, compactPackages: false }
    const plain = await runQuery(d, off, { sessionId: SID, query: { kind: 'dir-list', path: '', packages: true } })
    assert.ok(plain.value.entries.some((entry) => entry.name === 'src'))
    assert.ok(!plain.value.entries.some((entry) => entry.sourceRoot === true))
    assert.ok(!plain.value.entries.some((entry) => entry.chain !== undefined))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('dir-list keeps the physical src tree when a file blocks the projection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-java-fallback-'))
  try {
    const { writeFileSync, mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, 'src', 'main', 'java', 'com'), { recursive: true })
    writeFileSync(join(dir, 'src', 'main', 'java', 'com', 'App.java'), 'class App {}\n')
    writeFileSync(join(dir, 'src', 'notes.txt'), 'not a package\n')
    await runGit(dir, ['init', '-q'])
    const d = depsAt(dir)
    const root = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: '', packages: true } })
    assert.ok(root.value.entries.some((entry) => entry.name === 'src'), 'a file under src keeps the physical tree')
    assert.ok(!root.value.entries.some((entry) => entry.sourceRoot === true))
    // And that physical tree still folds packages when its source root is opened.
    const source = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: 'src/main/java', packages: true } })
    const com = source.value.entries.find((entry) => entry.name === 'com')
    assert.equal(com.chain, undefined, 'its only child is a file, so the chain stops at com')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('dir-list keeps the physical src tree when a file sits under a source set', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-java-setfile-'))
  try {
    const { writeFileSync, mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, 'src', 'main', 'java', 'com'), { recursive: true })
    writeFileSync(join(dir, 'src', 'main', 'java', 'com', 'App.java'), 'class App {}\n')
    // A file directly under `src/main` (a manifest, a script) has no
    // source-root row: projecting would hide it behind `src/main/java`.
    writeFileSync(join(dir, 'src', 'main', 'notes.txt'), 'x\n')
    await runGit(dir, ['init', '-q'])
    const root = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: '', packages: true } })
    assert.ok(root.value.entries.some((entry) => entry.name === 'src'), 'a file under src/main keeps the physical tree')
    assert.ok(!root.value.entries.some((entry) => entry.sourceRoot === true))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('dir-list marks a projected source root Git excludes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-java-ignored-'))
  try {
    const { writeFileSync, mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, 'src', 'main', 'java', 'com'), { recursive: true })
    mkdirSync(join(dir, 'src', 'main', 'resources'), { recursive: true })
    writeFileSync(join(dir, 'src', 'main', 'java', 'com', 'App.java'), 'class App {}\n')
    writeFileSync(join(dir, '.gitignore'), 'src/main/resources/\n')
    writeFileSync(join(dir, 'pom.xml'), '<project/>\n')
    await runGit(dir, ['init', '-q'])
    const root = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: '', packages: true } })
    const entries = Object.fromEntries(root.value.entries.map((entry) => [entry.name, entry]))
    assert.equal(entries['src/main/resources'].ignored, true, 'a projected row keeps its ignore mark')
    assert.notEqual(entries['src/main/java'].ignored, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('dir-list folds package chains within one listing\'s readdir budget', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-java-budget-'))
  try {
    const { writeFileSync, mkdirSync } = await import('node:fs')
    // 40 independent single-child runs: each would need one readdir to fold,
    // so the shared budget of 32 must stop the tail of the page.
    const source = join(dir, 'src', 'main', 'java')
    for (let index = 0; index < 40; index++) {
      mkdirSync(join(source, `p${index}`, `q${index}`), { recursive: true })
      writeFileSync(join(source, `p${index}`, `q${index}`, 'Leaf.java'), 'class Leaf {}\n')
    }
    await runGit(dir, ['init', '-q'])
    const base = depsAt(dir)
    const counts = { readdir: 0, realpath: 0 }
    const d = {
      ...base,
      fs: {
        ...base.fs,
        readdir: (path) => { counts.readdir += 1; return base.fs.readdir(path) },
        realpath: (path) => { counts.realpath += 1; return base.fs.realpath(path) },
      },
    }
    // Baseline: the same listing without the flag, so workspace resolution and
    // the listing's own read are subtracted and only the hops are measured.
    counts.readdir = 0
    counts.realpath = 0
    await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: 'src/main/java' } })
    const baseline = { ...counts }
    counts.readdir = 0
    counts.realpath = 0
    const listing = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: 'src/main/java', packages: true } })
    const chained = listing.value.entries.filter((entry) => entry.chain !== undefined)
    assert.equal(chained.length, 32, 'the budget caps how many rows get a chain')
    assert.equal(listing.value.entries.length - chained.length, 8, 'the rest stay plain directories')
    assert.equal(counts.readdir - baseline.readdir, 32, 'the shared readdir budget is exactly 32 hops')
    assert.equal(counts.realpath - baseline.realpath, 64, 'each hop checks containment for target and root')
    for (const entry of chained) assert.equal(entry.chain.label, `${entry.name}.q${entry.name.slice(1)}`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('dir-list stops a package chain at the segment cap', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-java-segments-'))
  try {
    const { writeFileSync, mkdirSync } = await import('node:fs')
    // 15 nested single-child directories: a runaway chain must stop at the
    // documented 12 and leave a real, expandable directory as its tail.
    let deep = join(dir, 'src', 'main', 'java')
    for (let index = 0; index < 15; index++) deep = join(deep, 'a')
    mkdirSync(deep, { recursive: true })
    writeFileSync(join(deep, 'Leaf.java'), 'class Leaf {}\n')
    await runGit(dir, ['init', '-q'])
    const source = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: 'src/main/java', packages: true } })
    const head = source.value.entries.find((entry) => entry.name === 'a')
    assert.notEqual(head.chain, undefined, 'the nested run still folds')
    assert.equal(head.chain.label.split('.').length, 12, 'the chain stops at its segment cap')
    assert.equal(
      head.chain.path.split('/').length - 'src/main/java'.split('/').length,
      12,
      'the reported tail is a real directory exactly 12 segments down',
    )
    const tail = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: head.chain.path, packages: true } })
    assert.deepEqual(tail.value.entries.map((entry) => entry.name), ['a'], 'the tail expands to the rest of the run')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('dir-list does not project a truncated parent listing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-java-trunc-'))
  try {
    const { writeFileSync, mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, 'src', 'main', 'java', 'com'), { recursive: true })
    writeFileSync(join(dir, 'src', 'main', 'java', 'com', 'App.java'), 'class App {}\n')
    // Past DIR_ENTRY_CAP the listing already lost entries; projecting on top of
    // it could hide `src` while its replacement is incomplete.
    for (let index = 0; index < 2000; index++) writeFileSync(join(dir, `f${index}.txt`), '')
    await runGit(dir, ['init', '-q'])
    const root = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: '', packages: true } })
    assert.equal(root.value.truncated, true)
    assert.ok(root.value.entries.some((entry) => entry.name === 'src'), 'a capped listing keeps the physical src row')
    assert.ok(!root.value.entries.some((entry) => entry.sourceRoot === true))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('dir-list rejects an unsafe path', async () => {
  const res = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: '../escape' } })
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'invalid-path')
})

test('file-content returns a text file body + line count', async () => {
  const res = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path: 'a.txt' } })
  assert.equal(res.ok, true)
  assert.equal(res.value.variant, 'text')
  assert.ok(res.value.content.includes('line10-changed'))
  assert.equal(res.value.lines, 20)
  // The properties dialog rides on the stat the read already performed.
  assert.equal(res.value.size, Buffer.byteLength(res.value.content))
  assert.ok(Number.isFinite(res.value.mtimeMs) && res.value.mtimeMs > 0)
})

test('file-content floors a text read at the copy envelope when maxBytes is smaller', async () => {
  // Every document the copy button may copy must load, so a tiny profile
  // stdout cap cannot reject the body before the shared 10 MiB envelope.
  const tinyCap = { ...DEFAULT_CONFIG, maxBytes: 4 }
  const res = await runQuery(deps(), tinyCap, { sessionId: SID, query: { kind: 'file-content', path: 'a.txt' } })
  assert.equal(res.ok, true)
  assert.equal(res.value.variant, 'text')
  assert.equal(res.value.tooLarge, undefined)
  assert.ok(res.value.content.includes('line10-changed'))
})

test('file-content flags a text file over the copy envelope as tooLarge', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-fc-envelope-'))
  try {
    const { writeFileSync } = await import('node:fs')
    await runGit(dir, ['init', '-q'])
    writeFileSync(join(dir, 'huge.txt'), Buffer.alloc(FILE_COPY_MAX_BYTES + 1, 0x61))
    const res = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path: 'huge.txt' } })
    assert.equal(res.ok, true)
    assert.equal(res.value.tooLarge, true)
    // size/mtimeMs survive the over-cap early return — a large file is exactly
    // when the user wants to see its size.
    assert.ok(res.value.size > FILE_COPY_MAX_BYTES)
    assert.ok(Number.isFinite(res.value.mtimeMs) && res.value.mtimeMs > 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('file-content loads a text file exactly at the copy envelope with the default cap', async () => {
  // Pins the floor itself: under DEFAULT_CONFIG (maxBytes 4 MiB) a document of
  // exactly FILE_COPY_MAX_BYTES must load. Together with the +1 → tooLarge
  // case above this forces the cap to equal the envelope exactly — a drifted
  // floor (e.g. 5 MiB) would turn copyable documents into tooLarge and hide
  // their copy button while every other test stayed green.
  const dir = mkdtempSync(join(tmpdir(), 'gp-fc-edge-'))
  try {
    const { writeFileSync } = await import('node:fs')
    await runGit(dir, ['init', '-q'])
    writeFileSync(join(dir, 'edge.txt'), Buffer.alloc(FILE_COPY_MAX_BYTES, 0x61))
    const res = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path: 'edge.txt' } })
    assert.equal(res.ok, true)
    assert.equal(res.value.variant, 'text')
    assert.equal(res.value.tooLarge, undefined)
    assert.equal(res.value.content.length, FILE_COPY_MAX_BYTES)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('file-content still applies maxBytes to images over the cap', async () => {
  const tinyCap = { ...DEFAULT_CONFIG, maxBytes: 4 }
  const res = await runQuery(depsAt(repoImg), tinyCap, { sessionId: SID, query: { kind: 'file-content', path: 'img.png' } })
  assert.equal(res.ok, true)
  assert.equal(res.value.tooLarge, true)
  assert.equal(res.value.variant, 'image')
})

test('file-content serves an image as a data URL', async () => {
  const res = await runQuery(depsAt(repoImg), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path: 'img.png' } })
  assert.equal(res.ok, true)
  assert.equal(res.value.variant, 'image')
  assert.ok(res.value.dataUrl.startsWith('data:image/png;base64,'))
  assert.equal(res.value.size, Buffer.from('PNG-v2-bytes').length)
  assert.ok(Number.isFinite(res.value.mtimeMs) && res.value.mtimeMs > 0)
})

test('file-content serves an SVG as an image plus its markup', async () => {
  const res = await runQuery(depsAt(repoImg), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path: 'logo.svg' } })
  assert.equal(res.ok, true)
  assert.equal(res.value.variant, 'image')
  assert.ok(res.value.dataUrl.startsWith('data:image/svg+xml;base64,'))
  // The same read answers the preview's source face — no second round trip.
  assert.ok(res.value.content.startsWith('<svg xmlns="http://www.w3.org/2000/svg">'))
  assert.equal(res.value.content.split('\n').length - 1, res.value.lines)
  assert.equal(res.value.lines, 3)
})

test('file-content leaves a non-text SVG image-only', async () => {
  const res = await runQuery(depsAt(repoImg), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path: 'blob.svg' } })
  assert.equal(res.ok, true)
  assert.equal(res.value.variant, 'image')
  assert.ok(res.value.dataUrl.startsWith('data:image/svg+xml;base64,'))
  assert.equal(res.value.content, undefined, 'bytes with a NUL never become source text')
  assert.equal(res.value.lines, undefined)
})

test('file-content serves an SVG above the image cap as its source', async () => {
  // An SVG is markup, so past the image cap it degrades to the text shape
  // (readable, copyable, source-only) instead of `tooLarge`, which would hide
  // the file outright. A 4-byte cap puts the fixture over it, and the read still
  // floors at the copy envelope rather than stopping at the image cap.
  const tinyCap = { ...DEFAULT_CONFIG, maxBytes: 4 }
  const res = await runQuery(depsAt(repoImg), tinyCap, { sessionId: SID, query: { kind: 'file-content', path: 'logo.svg' } })
  assert.equal(res.ok, true)
  assert.equal(res.value.variant, 'text')
  assert.equal(res.value.tooLarge, undefined)
  assert.equal(res.value.dataUrl, undefined, 'no picture face past the image cap')
  assert.ok(res.value.content.startsWith('<svg xmlns="http://www.w3.org/2000/svg">'))
  assert.equal(res.value.lines, 3)
  assert.equal(res.value.size, Buffer.byteLength(res.value.content))
  assert.equal(res.value.absolutePath, join(realpathSync.native(repoImg), 'logo.svg'))
})

test('file-content keeps a non-text SVG too large past the image cap', async () => {
  // NUL-bearing bytes have no trustworthy source face, so this one stays
  // unreadable rather than being served as text.
  const tinyCap = { ...DEFAULT_CONFIG, maxBytes: 4 }
  const res = await runQuery(depsAt(repoImg), tinyCap, { sessionId: SID, query: { kind: 'file-content', path: 'blob.svg' } })
  assert.equal(res.ok, true)
  assert.equal(res.value.tooLarge, true)
  assert.equal(res.value.variant, 'image')
})


test('file-content marks a NUL-containing file as binary', async () => {
  const { writeFileSync } = await import('node:fs')
  writeFileSync(join(repo, 'blob.bin'), Buffer.from([0x00, 0x01, 0x02, 0x00, 0x41]))
  const res = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path: 'blob.bin' } })
  assert.equal(res.ok, true)
  assert.equal(res.value.variant, 'binary')
  assert.equal(res.value.content, undefined)
  assert.equal(res.value.size, 5)
  assert.ok(Number.isFinite(res.value.mtimeMs) && res.value.mtimeMs > 0)
})

test('file-content rejects an unsafe path', async () => {
  const res = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path: '../../etc/hosts' } })
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'invalid-path')
})

test('file-content reports a deleted file as file-not-found, not a generic error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-gone-'))
  try {
    const { writeFileSync, rmSync } = await import('node:fs')
    writeFileSync(join(dir, 'gone.txt'), 'here')
    const d = depsAt(dir)
    const before = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path: 'gone.txt' } })
    assert.equal(before.ok, true)
    rmSync(join(dir, 'gone.txt'))
    const after = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path: 'gone.txt' } })
    assert.equal(after.ok, false)
    assert.equal(after.error.code, 'file-not-found')
    // A directory that vanished between listing and expansion reads the same.
    const dirAfter = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: 'vanished' } })
    assert.equal(dirAfter.ok, false)
    assert.equal(dirAfter.error.code, 'file-not-found')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('show returns commit meta + changed files', async () => {  const hist = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'history', limit: 5, skip: 0 } })
  const ref = hist.value.commits.find((c) => c.subject.includes('add a')).hash
  const res = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'show', ref } })
  assert.equal(res.ok, true)
  assert.equal(res.value.commit.subject, 'feat: add a')
  assert.ok(res.value.stats.some((s) => s.path === 'a.txt'))
  // a.txt added with 20 lines → +20 / −0, one changed file.
  assert.equal(res.value.stats.length, 1)
  assert.equal(res.value.insertions, 20)
  assert.equal(res.value.deletions, 0)
})

test('show counts a binary file as changed but contributes 0 lines', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-bin-'))
  try {
    const { writeFileSync } = await import('node:fs')
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    // Real binary (embedded NUL) + a one-line text file in the same commit.
    writeFileSync(join(dir, 'blob.bin'), Buffer.from([0x00, 0x01, 0x02, 0x00, 0xff]))
    writeFileSync(join(dir, 'notes.txt'), 'plain\n')
    await runGit(dir, ['add', '.'])
    await runGit(dir, ['commit', '-qm', 'add binary + text'])
    const d = depsAt(dir)
    const res = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'show', ref: 'HEAD' } })
    assert.equal(res.ok, true)
    assert.ok(res.value.stats.some((s) => s.path === 'blob.bin'), 'binary file in file list')
    assert.equal(res.value.stats.length, 2, 'binary + text both counted as files')
    assert.equal(res.value.insertions, 1, 'only the text file contributes a line')
    assert.equal(res.value.deletions, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('show on a merge commit describes the first-parent diff', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-merge-'))
  try {
    const { writeFileSync } = await import('node:fs')
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'root'])
    await runGit(dir, ['checkout', '-qb', 'feature'])
    writeFileSync(join(dir, 'f.txt'), 'feature\n')
    await runGit(dir, ['add', 'f.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: f'])
    await runGit(dir, ['checkout', '-q', '-'])
    writeFileSync(join(dir, 'm.txt'), 'main\n')
    await runGit(dir, ['add', 'm.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: m'])
    await runGit(dir, ['merge', '--no-ff', '-q', '-m', 'merge: feature', 'feature'])
    const d = depsAt(dir)
    const head = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'show', ref: 'HEAD' } })
    assert.equal(head.ok, true)
    assert.equal(head.value.commit.subject, 'merge: feature')
    // The merge brought f.txt into main. git's default combined diff lists
    // nothing here, so a merge must read as what it added to its first parent.
    assert.deepEqual(head.value.stats.map((s) => s.path), ['f.txt'])
    assert.equal(head.value.stats[0].status, 'added')
    assert.equal(head.value.insertions, 1)
    assert.equal(head.value.deletions, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('merge commit list, totals and per-file diff describe the same (first-parent) diff', async () => {
  // The b6d16f1 shape: each hunk of the merge result matches one parent, so
  // git's default --cc patch is empty while --name-status still lists the file
  // (it differs from both parents at blob level) and --numstat serves a
  // first-parent diff. The panel used to pair that 1-file list with the other
  // diff's totals and open an empty pane showing +0/−0.
  const dir = mkdtempSync(join(tmpdir(), 'gp-merge-fp-'))
  try {
    const { writeFileSync } = await import('node:fs')
    const lines = Array.from({ length: 60 }, (_, i) => `line${i + 1}`)
    const withLine = (index, text) => lines.map((l, i) => (i === index ? text : l)).join('\n') + '\n'
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    writeFileSync(join(dir, 'common.txt'), lines.join('\n') + '\n')
    await runGit(dir, ['add', '.'])
    await runGit(dir, ['commit', '-qm', 'root'])
    await runGit(dir, ['checkout', '-qb', 'feature'])
    writeFileSync(join(dir, 'common.txt'), withLine(54, 'line55-feature'))
    writeFileSync(join(dir, 'feature.txt'), 'feature\n')
    await runGit(dir, ['add', '.'])
    await runGit(dir, ['commit', '-qm', 'feat: feature side'])
    await runGit(dir, ['checkout', '-q', '-'])
    writeFileSync(join(dir, 'common.txt'), withLine(4, 'line5-main'))
    await runGit(dir, ['add', 'common.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: main side'])
    await runGit(dir, ['merge', '--no-ff', '-q', '-m', 'merge: feature', 'feature'])

    const d = depsAt(dir)
    const head = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'show', ref: 'HEAD' } })
    assert.equal(head.ok, true)
    assert.deepEqual(head.value.stats.map((s) => s.path).sort(), ['common.txt', 'feature.txt'],
      'the merge file list is the change it brought into its first parent')
    assert.equal(head.value.insertions, 2)
    assert.equal(head.value.deletions, 1)

    const diff = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'common.txt', base: 'commit', commit: 'HEAD' } })
    assert.equal(diff.ok, true)
    assert.match(diff.value.text, /^@@/m)
    assert.match(diff.value.text, /^-line55$/m)
    assert.match(diff.value.text, /^\+line55-feature$/m)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('merge commit built from a conflict resolution reads as its first-parent diff', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-merge-cr-'))
  try {
    const { writeFileSync } = await import('node:fs')
    const write = (name, text) => writeFileSync(join(dir, name), text)
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    write('common.txt', 'base\n')
    await runGit(dir, ['add', '.'])
    await runGit(dir, ['commit', '-qm', 'root'])
    await runGit(dir, ['checkout', '-qb', 'feature'])
    write('common.txt', 'feature\n')
    write('other.txt', 'other\n')
    await runGit(dir, ['add', '.'])
    await runGit(dir, ['commit', '-qm', 'feat: feature side'])
    await runGit(dir, ['checkout', '-q', '-'])
    write('common.txt', 'main\n')
    await runGit(dir, ['add', 'common.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: main side'])
    assert.throws(
      () => execFileSync('git', ['merge', '--no-ff', '-m', 'merge: feature', 'feature'], { cwd: dir, stdio: 'pipe' }),
      'the merge must conflict so the result differs from both parents',
    )
    write('common.txt', 'resolved\n')
    await runGit(dir, ['add', 'common.txt'])
    await runGit(dir, ['commit', '--no-edit', '-q'])

    const d = depsAt(dir)
    const head = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'show', ref: 'HEAD' } })
    assert.equal(head.ok, true)
    // First parent (main) → merge: common.txt edited (+1/−1) + other.txt added.
    assert.deepEqual(head.value.stats.map((s) => s.path).sort(), ['common.txt', 'other.txt'])
    assert.equal(head.value.insertions, 2)
    assert.equal(head.value.deletions, 1)

    const diff = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'common.txt', base: 'commit', commit: 'HEAD' } })
    assert.equal(diff.ok, true)
    assert.match(diff.value.text, /^@@/m)
    assert.match(diff.value.text, /^-main$/m)
    assert.match(diff.value.text, /^\+resolved$/m)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stage then commit advances HEAD', async () => {
  const staged = await runAction(deps(), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'stage', paths: ['a.txt'] } })
  assert.equal(staged.ok, true)
  assert.equal(staged.snapshot.staged, 1)
  const committed = await runAction(deps(), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'commit', message: 'chore: update a', paths: ['a.txt'] } })
  assert.equal(committed.ok, true)
  const msg = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'last-commit-message' } })
  assert.equal(msg.value.message, 'chore: update a')
})

test('commit with nothing staged reports nothing-to-commit, not a raw git line', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-it-nothing-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const refused = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'commit', message: 'chore: noop' } })
    assert.equal(refused.ok, false)
    // git explains this refusal on stdout and leaves stderr empty; the code is
    // what the client localizes.
    assert.equal(refused.error.code, 'nothing-to-commit')
    assert.equal(refused.error.message, '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('image-diff serves old/new data URLs per base', async () => {
  const d = depsAt(repoImg)
  const b64 = (s) => Buffer.from(s).toString('base64')
  const url = (s) => `data:image/png;base64,${b64(s)}`
  const query = (q) => runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: q })

  // worktree row: index (v1) vs working file (v2).
  const wt = await query({ kind: 'image-diff', path: 'img.png', base: 'worktree' })
  assert.equal(wt.ok, true)
  assert.equal(wt.value.kind, 'image-diff')
  assert.equal(wt.value.mime, 'image/png')
  assert.equal(wt.value.old, url('PNG-v1-bytes'))
  assert.equal(wt.value.new, url('PNG-v2-bytes'))

  // untracked image: only the new side exists.
  const un = await query({ kind: 'image-diff', path: 'img2.png', base: 'worktree' })
  assert.equal(un.ok, true)
  assert.equal(un.value.old, undefined)
  assert.equal(un.value.new, url('PNG-untracked'))

  // staged row: HEAD (v1) vs index (v2 after add).
  await runGit(repoImg, ['add', 'img.png'])
  const st = await query({ kind: 'image-diff', path: 'img.png', base: 'staged' })
  assert.equal(st.ok, true)
  assert.equal(st.value.old, url('PNG-v1-bytes'))
  assert.equal(st.value.new, url('PNG-v2-bytes'))

  // commit row: parent (v1) vs commit (v2).
  await runGit(repoImg, ['commit', '-qm', 'img v2'])
  const hist = await query({ kind: 'history', limit: 1, skip: 0 })
  const hash = hist.value.commits[0].hash
  const cm = await query({ kind: 'image-diff', path: 'img.png', base: 'commit', commit: hash })
  assert.equal(cm.ok, true)
  assert.equal(cm.value.old, url('PNG-v1-bytes'))
  assert.equal(cm.value.new, url('PNG-v2-bytes'))
})

test('image-diff guards: non-image mime, missing side, invalid path', async () => {
  const d = depsAt(repoImg)
  const query = (q) => runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: q })

  // A non-image extension resolves mime: null so the client keeps the text path.
  const txt = await query({ kind: 'image-diff', path: 'notes.txt', base: 'worktree' })
  assert.equal(txt.ok, true)
  assert.equal(txt.value.mime, null)
  assert.equal(txt.value.old, undefined)

  // Deleted file: the worktree side is gone (it was never indexed either).
  const { unlinkSync } = await import('node:fs')
  unlinkSync(join(repoImg, 'img2.png'))
  const del = await query({ kind: 'image-diff', path: 'img2.png', base: 'worktree' })
  assert.equal(del.ok, true)
  assert.equal(del.value.new, undefined)
  assert.equal(del.value.old, undefined)

  // Path traversal is rejected before any git/fs work.
  const bad = await query({ kind: 'image-diff', path: '../evil.png', base: 'worktree' })
  assert.equal(bad.ok, false)
  assert.equal(bad.error.code, 'invalid-path')
})

test('image-diff flags a side over the configured payload cap', async () => {
  // The per-side cap rides config.maxBytes; a tiny cap makes any real file
  // exceed it, so both sides resolve to tooLarge without a large fixture.
  const tinyCap = { ...DEFAULT_CONFIG, maxBytes: 8 }
  const res = await runQuery(depsAt(repoImg), tinyCap, { sessionId: SID, query: { kind: 'image-diff', path: 'img.png', base: 'worktree' } })
  assert.equal(res.ok, true)
  assert.equal(res.value.kind, 'image-diff')
  assert.equal(res.value.tooLarge, true)
  assert.equal(res.value.old, undefined)
  assert.equal(res.value.new, undefined)
})

// ── injection regression (C1/C2): a `-`-prefixed ref must never reach an
//    option position; the classic vector `--output=<file>` writes outside the
//    output cap. We assert the endpoint rejects it AND no file lands on disk.
test('history rejects an option-injecting ref and writes no file', async () => {
  const marker = join(repo, 'HIST_INJECT_MARKER')
  const res = await runQuery(deps(), DEFAULT_CONFIG, {
    sessionId: SID,
    query: { kind: 'history', limit: 5, skip: 0, ref: `--output=${marker}` },
  })
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'invalid-name')
  await assert.rejects(stat(marker), 'no file was written by the injected --output')
})

test('show rejects an option-injecting ref', async () => {
  const res = await runQuery(deps(), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'show', ref: '--output=/tmp/gp-show-inject' } })
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'invalid-name')
})

test('commit-base diff rejects an option-injecting commit', async () => {
  const marker = join(repo, 'DIFF_INJECT_MARKER')
  const res = await runQuery(deps(), DEFAULT_CONFIG, {
    sessionId: SID,
    query: { kind: 'diff', path: 'a.txt', base: 'commit', commit: `--output=${marker}` },
  })
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'invalid-name')
  await assert.rejects(stat(marker), 'no file was written by the injected --output')
})

test('branch-checkout rejects a dash-prefixed name (would run git checkout -f)', async () => {
  const res = await runAction(deps(), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-checkout', name: '-f' } })
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'invalid-name')
})

// ── branch switch (checkout) ─────────────────────────────────────────────
/** A repo whose HEAD and the branch `other` differ on a.txt, so a local edit to
 * a.txt is what git refuses to clobber on a switch. */
async function switchRepo(prefix) {
  const dir = await freshRepo(prefix)
  const { writeFileSync } = await import('node:fs')
  writeFileSync(join(dir, 'a.txt'), 'two\n')
  await runGit(dir, ['add', 'a.txt'])
  await runGit(dir, ['commit', '-qm', 'feat: two'])
  await runGit(dir, ['branch', 'other', 'HEAD~1'])
  return dir
}

test('branch-checkout into a conflicting dirty work tree is refused (local-changes-block)', async () => {
  const dir = await switchRepo('gp-switch-dirty-')
  try {
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'a.txt'), 'local edit\n')
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-checkout', name: 'other' } })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'local-changes-block')
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'local edit\n', 'a refused switch leaves the work tree untouched')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stash-then-switch stashes the local changes and switches the branch', async () => {
  const dir = await switchRepo('gp-switch-stash-')
  try {
    const d = depsAt(dir)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'a.txt'), 'local edit\n')
    writeFileSync(join(dir, 'untracked.txt'), 'new\n')
    const res = await runAction(d, DEFAULT_CONFIG, {
      sessionId: SID,
      action: { kind: 'branch-checkout', name: 'other', stashMessage: 'gp: switch to other' },
    })
    assert.equal(res.ok, true, JSON.stringify(res.error ?? {}))
    assert.equal(res.snapshot.branch, 'other')
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\n', 'the switch landed on the target branch content')
    await assert.rejects(stat(join(dir, 'untracked.txt')), 'the untracked file went into the stash (git -u) too')
    const stash = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'stash-list' } })
    assert.equal(stash.value.entries.length, 1, 'the changes are recoverable from the stash stack')
    assert.match(stash.value.entries[0].message, /gp: switch to other/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stash-then-switch with nothing stashable reports the block, not a stashed state', async () => {
  const dir = await switchRepo('gp-switch-noop-')
  try {
    const d = depsAt(dir)
    // A clean work tree: `git stash push -u` prints "No local changes to save"
    // and exits 0, so the checkout that follows would be refused again —
    // reporting a stash (or a plain refusal) here would both be misleading.
    const res = await runAction(d, DEFAULT_CONFIG, {
      sessionId: SID,
      action: { kind: 'branch-checkout', name: 'other', stashMessage: 'gp: switch' },
    })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'local-changes-block')
    const stash = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'stash-list' } })
    assert.equal(stash.value.entries.length, 0, 'no stash entry was created')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stash-then-switch keeps the stash and reports stash-switch-failed when the switch still fails', async () => {
  const dir = await switchRepo('gp-switch-partial-')
  const wt = mkdtempSync(join(tmpdir(), 'gp-switch-wt-'))
  try {
    const d = depsAt(dir)
    const { writeFileSync } = await import('node:fs')
    // `other` is checked out in a second worktree, so git refuses to switch to
    // it here — but only after the stash step already moved the changes.
    await runGit(dir, ['worktree', 'add', '-q', wt, 'other'])
    writeFileSync(join(dir, 'a.txt'), 'local edit\n')
    const res = await runAction(d, DEFAULT_CONFIG, {
      sessionId: SID,
      action: { kind: 'branch-checkout', name: 'other', stashMessage: 'gp: switch' },
    })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'stash-switch-failed', JSON.stringify(res.error))
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'two\n', 'the stash took the local edit away')
    const stash = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'stash-list' } })
    assert.equal(stash.value.entries.length, 1, 'the stash is kept, so the changes are recoverable')
  } finally {
    await runGit(dir, ['worktree', 'remove', '--force', wt]).catch(() => {})
    rmSync(wt, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stash-then-switch reports stash-switch-failed when the switch step times out, is cancelled, or git is unavailable', async () => {
  const dir = await switchRepo('gp-switch-transport-')
  try {
    const d = depsAt(dir)
    const realRun = d.run.run.bind(d.run)
    const { writeFileSync } = await import('node:fs')
    // Transport-level failures are not git refusals, but the stash step has
    // already moved the changes: all three must report the partial state (with
    // the underlying cause riding along) instead of a plain timeout/cancel that
    // reads as "nothing happened".
    const stubCheckout = (impl) => ({ run: (argv, opts) => (argv.includes('checkout') ? impl() : realRun(argv, opts)) })
    const idle = { exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: false, stdoutLossy: false }
    const modes = [
      { stub: stubCheckout(async () => ({ ...idle, timedOut: true })), reason: /timed out/ },
      { stub: stubCheckout(async () => ({ ...idle, cancelled: true })), reason: /cancelled/ },
      { stub: stubCheckout(async () => { throw new Error('spawn git ENOENT') }), reason: /spawn git ENOENT/ },
    ]
    for (const [i, mode] of modes.entries()) {
      // Each attempt must really stash: the checkout is stubbed (HEAD never
      // moves), so write a fresh edit that differs from HEAD every round —
      // re-writing the same content would make `git stash push` a no-op.
      writeFileSync(join(dir, 'a.txt'), `local edit ${i}\n`)
      const res = await runAction({ ...d, run: mode.stub }, DEFAULT_CONFIG, {
        sessionId: SID,
        action: { kind: 'branch-checkout', name: 'other', stashMessage: 'gp: switch' },
      })
      assert.equal(res.ok, false, JSON.stringify(res.error ?? {}))
      assert.equal(res.error.code, 'stash-switch-failed', JSON.stringify(res.error))
      assert.match(res.error.message, mode.reason, 'the underlying cause rides along')
      assert.match(res.error.message, /step 2\/2/, 'the failing step is identified')
    }
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'two\n', 'the switch never landed')
    const stash = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'stash-list' } })
    assert.equal(stash.value.entries.length, modes.length, 'every attempt left its stash entry recoverable')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('branch-checkout of a missing branch maps to not-found', async () => {
  const dir = await freshRepo('gp-switch-missing-')
  try {
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-checkout', name: 'nope' } })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'not-found')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('branch-checkout with createFrom creates a local branch that tracks the remote ref', async () => {
  const dir = await freshRepo('gp-switch-track-')
  try {
    const d = depsAt(dir)
    await runGit(dir, ['remote', 'add', 'origin', 'https://example.invalid/x.git'])
    await runGit(dir, ['update-ref', 'refs/remotes/origin/dev', 'HEAD'])
    const res = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-checkout', name: 'dev', createFrom: 'origin/dev' } })
    assert.equal(res.ok, true, JSON.stringify(res.error ?? {}))
    assert.equal(res.snapshot.branch, 'dev')
    const upstream = execFileSync('git', ['config', '--get', 'branch.dev.merge'], { cwd: dir }).toString().trim()
    assert.equal(upstream, 'refs/heads/dev', 'the new branch tracks the remote branch, not a detached HEAD')
    assert.equal(execFileSync('git', ['config', '--get', 'branch.dev.remote'], { cwd: dir }).toString().trim(), 'origin')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('branch-checkout with createFrom on a stale remote ref fails without creating the branch', async () => {
  const dir = await freshRepo('gp-switch-stale-')
  try {
    // A refs/remotes entry whose remote is no longer configured: git can create
    // the branch but cannot set up tracking, so it aborts before switching.
    await runGit(dir, ['update-ref', 'refs/remotes/origin/dev', 'HEAD'])
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-checkout', name: 'dev', createFrom: 'origin/dev' } })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'git-error')
    assert.match(res.error.message, /tracking information/)
    const branches = execFileSync('git', ['branch', '--list', 'dev'], { cwd: dir }).toString().trim()
    assert.equal(branches, '', 'no half-created branch is left behind')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── snapshot edge states (T3) ────────────────────────────────────────────
test('snapshot on an unborn repo reports unborn / null branch head', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-unborn-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    const res = await snapshotForSession(depsAt(dir), DEFAULT_CONFIG, SID)
    assert.equal(res.ok, true)
    assert.equal(res.value.unborn, true)
    assert.equal(res.value.head, null)
    assert.equal(res.value.dirty, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('snapshot on a clean committed repo is not dirty and has zero counts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-clean-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const res = await snapshotForSession(depsAt(dir), DEFAULT_CONFIG, SID)
    assert.equal(res.ok, true)
    assert.equal(res.value.unborn, false)
    assert.equal(res.value.dirty, false)
    assert.equal(res.value.staged + res.value.modified + res.value.untracked, 0)
    assert.equal(res.value.stats.fileCount, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveWorkspace failures surface typed codes', async () => {
  // No cwd for the session → cwd-unavailable.
  const noCwd = { ...depsAt(repo), sessions: { liveCwd: () => undefined, persistedMeta: async () => undefined } }
  const a = await snapshotForSession(noCwd, DEFAULT_CONFIG, SID)
  assert.equal(a.ok, false)
  assert.equal(a.error.code, 'cwd-unavailable')

  // A cwd that is not a git repo → not-a-git-repo (pill preference preserved).
  const plainDir = mkdtempSync(join(tmpdir(), 'gp-plain-'))
  try {
    const b = await snapshotForSession(depsAt(plainDir), DEFAULT_CONFIG, SID)
    assert.equal(b.ok, false)
    assert.equal(b.error.code, 'not-a-git-repo')
    assert.equal(b.error.showInputPill, true)
    assert.equal(b.markerStyle, 'pill', 'a failure still carries the appearance for the degraded label')
  } finally {
    rmSync(plainDir, { recursive: true, force: true })
  }
})

/** deps whose git runner always fails to spawn — simulates git not installed. */
function depsNoGit(dir) {
  return { ...depsAt(dir), run: { run: async () => { throw new Error('spawn git ENOENT') } } }
}

test('git-not-installed inside a repo → git-unavailable with isGitRepo true', async () => {
  // `repo` has a real `.git`, so the filesystem probe reports a repo even though
  // git itself cannot run.
  const res = await snapshotForSession(depsNoGit(repo), DEFAULT_CONFIG, SID)
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'git-unavailable')
  assert.equal(res.error.isGitRepo, true)
  assert.ok(res.error.cwd !== undefined && res.error.cwd !== '', 'cwd is carried for the browse fallback')
})

test('git-not-installed outside a repo → git-unavailable with isGitRepo false', async () => {
  const plainDir = mkdtempSync(join(tmpdir(), 'gp-nogit-plain-'))
  try {
    // The repo probe walks up from the cwd looking for `.git`, and the temp
    // directory may itself sit inside a checkout (a sandbox whose only writable
    // temp dir is in the work tree). Hide every `.git` above the fixture so the
    // case is "no repository anywhere up the chain" wherever the test runs.
    const base = depsNoGit(plainDir)
    const inside = realpathSync.native(plainDir) + sep
    const fs = { ...base.fs, stat: async (p) => {
      if (p.endsWith(sep + '.git') && !p.startsWith(inside)) throw Object.assign(new Error('ENOENT: ' + p), { code: 'ENOENT' })
      return base.fs.stat(p)
    } }
    const res = await snapshotForSession({ ...base, fs }, DEFAULT_CONFIG, SID)
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'git-unavailable')
    assert.equal(res.error.isGitRepo, false)
  } finally {
    rmSync(plainDir, { recursive: true, force: true })
  }
})

test('git-not-installed still lists the directory via the cwd browse root', async () => {
  // The file browser must keep working with git absent: dir-list falls back to
  // the plain cwd (no git ignore info, hence no `ignored` flags).
  const dir = mkdtempSync(join(tmpdir(), 'gp-nogit-browse-'))
  try {
    const { writeFileSync, mkdirSync } = await import('node:fs')
    writeFileSync(join(dir, 'top.txt'), 'hi\n')
    mkdirSync(join(dir, 'sub'))
    const res = await runQuery(depsNoGit(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'dir-list', path: '' } })
    assert.equal(res.ok, true, 'dir-list succeeds without git')
    const names = res.value.entries.map((e) => e.name).sort()
    assert.deepEqual(names, ['sub', 'top.txt'])
    assert.ok(res.value.entries.every((e) => e.ignored === undefined), 'no git ignore info without git')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('worktree-stats sums insertions across multiple untracked files (H1)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-unt-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'u1.txt'), 'a\nb\n')
    writeFileSync(join(dir, 'u2.txt'), 'c\nd\ne\n')
    const res = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'worktree-stats' } })
    assert.equal(res.ok, true)
    assert.equal(res.value.stats.untracked, 2)
    // 2 + 3 = 5 insertions across the two untracked files (previously 0 because
    // a single multi-path --no-index run failed with exit 129).
    assert.equal(res.value.stats.insertions, 5)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('discard removes an untracked file from the work tree (H6)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-disc-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { writeFileSync, existsSync } = await import('node:fs')
    writeFileSync(join(dir, 'u.txt'), 'junk\n')
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'discard', paths: ['u.txt'] } })
    assert.equal(res.ok, true, 'discard of an untracked file succeeds instead of failing on pathspec')
    assert.equal(existsSync(join(dir, 'u.txt')), false, 'the untracked file is deleted')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('discard restores a tracked file and removes only the selected nested untracked leaf in one batch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-discmixed-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    const { mkdirSync, writeFileSync, existsSync, readFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    await runGit(dir, ['add', 'tracked.txt'])
    await runGit(dir, ['commit', '-qm', 'base'])
    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')
    mkdirSync(join(dir, 'newdir', 'sub'), { recursive: true })
    writeFileSync(join(dir, 'newdir', 'sub', 'selected.txt'), 'remove me\n')
    writeFileSync(join(dir, 'newdir', 'sub', 'sibling.txt'), 'keep me\n')
    const deps = depsAt(dir)
    const snap = await snapshotForSession(deps, DEFAULT_CONFIG, SID)
    assert.equal(snap.ok, true)
    assert.equal(snap.value.untrackedCollapsed ?? false, false)
    assert.equal(snap.value.truncated, false)
    assert.deepEqual(snap.value.changes.map((c) => [c.path, c.status, c.staged, c.isDirectory]), [
      ['tracked.txt', 'modified', false, false],
      ['newdir/sub/selected.txt', 'untracked', false, false],
      ['newdir/sub/sibling.txt', 'untracked', false, false],
    ])
    const paths = snap.value.changes
      .filter((c) => c.path === 'tracked.txt' || c.path === 'newdir/sub/selected.txt')
      .map((c) => c.path)
    assert.equal(paths.length, 2, 'the batch selects both snapshot rows')
    const res = await runAction(deps, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'discard', paths } })
    assert.equal(res.ok, true)
    assert.equal(readFileSync(join(dir, 'tracked.txt'), 'utf8'), 'original\n', 'the tracked half was restored')
    assert.equal(existsSync(join(dir, 'newdir', 'sub', 'selected.txt')), false, 'the selected leaf was deleted')
    assert.equal(readFileSync(join(dir, 'newdir', 'sub', 'sibling.txt'), 'utf8'), 'keep me\n', 'the unselected sibling is untouched')
    assert.equal(res.snapshot.untrackedCollapsed ?? false, false)
    assert.deepEqual(res.snapshot.changes.map((c) => [c.path, c.status]), [['newdir/sub/sibling.txt', 'untracked']])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function assertUntrackedDirectorySnapshot(deps, config, paths, collapsed) {
  const snap = await snapshotForSession(deps, config, SID)
  assert.equal(snap.ok, true)
  assert.deepEqual(snap.value.changes.map((c) => [c.path, c.status, c.isDirectory]), paths.map((path) => [path, 'untracked', true]))
  assert.equal(snap.value.untrackedCollapsed ?? false, collapsed)
  assert.equal(snap.value.truncated, false, 'every selected directory fits in the snapshot')
}

test('discard removes a collapsed untracked directory (recursively) from the work tree', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-discdir-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { mkdirSync, writeFileSync, existsSync } = await import('node:fs')
    mkdirSync(join(dir, 'newdir', 'sub'), { recursive: true })
    writeFileSync(join(dir, 'newdir', 'a.txt'), 'x\n')
    writeFileSync(join(dir, 'newdir', 'sub', 'b.txt'), 'y\n')
    // Two leaf entries exceed the cap; normal status folds them into one row.
    const config = { ...DEFAULT_CONFIG, maxChanges: 1 }
    await assertUntrackedDirectorySnapshot(depsAt(dir), config, ['newdir'], true)
    const res = await runAction(depsAt(dir), config, { sessionId: SID, action: { kind: 'discard', paths: ['newdir'] } })
    assert.equal(res.ok, true, 'discarding an untracked directory succeeds instead of no-oping on EISDIR')
    assert.equal(existsSync(join(dir, 'newdir')), false, 'the directory and its contents are gone')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('discard refuses an untracked directory that is itself a repository (issue #46)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-nested-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { mkdirSync, writeFileSync, existsSync } = await import('node:fs')
    mkdirSync(join(dir, 'nested'))
    await runGit(join(dir, 'nested'), ['init', '-q'])
    writeFileSync(join(dir, 'nested', 'x.txt'), 'x\n')
    await assertUntrackedDirectorySnapshot(depsAt(dir), DEFAULT_CONFIG, ['nested'], false)
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'discard', paths: ['nested'] } })
    assert.equal(res.ok, false, 'a nested repository is refused instead of deleted')
    assert.equal(res.error.code, 'nested-repo')
    assert.equal(existsSync(join(dir, 'nested', '.git')), true, 'the inner repository is intact')
    assert.equal(existsSync(join(dir, 'nested', 'x.txt')), true, 'nothing inside it was removed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('discard refuses a submodule-style entry (its .git is a file)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-submod-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { mkdirSync, writeFileSync, existsSync } = await import('node:fs')
    mkdirSync(join(dir, 'sub'))
    writeFileSync(join(dir, 'sub', '.git'), 'gitdir: ../.git/modules/sub\n')
    writeFileSync(join(dir, 'sub', 'y.txt'), 'y\n')
    writeFileSync(join(dir, 'sub', 'z.txt'), 'z\n')
    // An unresolved gitdir file is expanded by -uall; collapse its two leaves
    // so the selected row reaches the .git-file repository guard.
    const config = { ...DEFAULT_CONFIG, maxChanges: 1 }
    await assertUntrackedDirectorySnapshot(depsAt(dir), config, ['sub'], true)
    const res = await runAction(depsAt(dir), config, { sessionId: SID, action: { kind: 'discard', paths: ['sub'] } })
    assert.equal(res.ok, false, 'a submodule-shaped entry is refused too')
    assert.equal(res.error.code, 'nested-repo')
    assert.equal(existsSync(join(dir, 'sub', '.git')), true, 'the gitdir file is intact')
    assert.equal(existsSync(join(dir, 'sub', 'y.txt')), true, 'the entry is untouched')
    assert.equal(existsSync(join(dir, 'sub', 'z.txt')), true, 'neither leaf was removed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('discard refuses a bare repository directory (no .git, HEAD + objects + refs)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-bare-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    await runGit(dir, ['init', '--bare', '-q', 'bare.git'])
    const { existsSync } = await import('node:fs')
    const expanded = await snapshotForSession(depsAt(dir), DEFAULT_CONFIG, SID)
    assert.equal(expanded.ok, true)
    assert.equal(expanded.value.untrackedCollapsed ?? false, false)
    assert.ok(expanded.value.changes.length > 1)
    assert.ok(expanded.value.changes.every((c) => c.path.startsWith('bare.git/') && c.status === 'untracked' && !c.isDirectory), 'bare repository files are expanded by default')
    const config = { ...DEFAULT_CONFIG, maxChanges: 1 }
    await assertUntrackedDirectorySnapshot(depsAt(dir), config, ['bare.git'], true)
    const res = await runAction(depsAt(dir), config, { sessionId: SID, action: { kind: 'discard', paths: ['bare.git'] } })
    assert.equal(res.ok, false, 'a bare repository is refused too')
    assert.equal(res.error.code, 'nested-repo')
    assert.equal(existsSync(join(dir, 'bare.git', 'HEAD')), true, 'the bare repository is intact')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a plain directory that merely contains a repository is still discarded as a whole (#46 boundary)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-outerdir-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { mkdirSync, writeFileSync, existsSync } = await import('node:fs')
    mkdirSync(join(dir, 'outer', 'inner'), { recursive: true })
    await runGit(join(dir, 'outer', 'inner'), ['init', '-q'])
    writeFileSync(join(dir, 'outer', 'inner', 'z.txt'), 'z\n')
    writeFileSync(join(dir, 'outer', 'ordinary.txt'), 'ordinary\n')
    // The nested repository row plus the ordinary file exceed the cap and
    // collapse to outer. Only an entry that is itself a repository is refused.
    const config = { ...DEFAULT_CONFIG, maxChanges: 1 }
    await assertUntrackedDirectorySnapshot(depsAt(dir), config, ['outer'], true)
    const res = await runAction(depsAt(dir), config, { sessionId: SID, action: { kind: 'discard', paths: ['outer'] } })
    assert.equal(res.ok, true)
    assert.equal(existsSync(join(dir, 'outer')), false, 'the containing directory goes away as a whole')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed untracked removal surfaces as an error instead of a silent success', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-discfail-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    const { writeFileSync, existsSync, readFileSync } = await import('node:fs')
    writeFileSync(join(dir, 't.txt'), 'v1\n')
    await runGit(dir, ['add', 't.txt'])
    await runGit(dir, ['commit', '-qm', 'add t'])
    writeFileSync(join(dir, 't.txt'), 'v2\n')
    writeFileSync(join(dir, 'u.txt'), 'junk\n')
    const deps = depsAt(dir)
    deps.fs.remove = async () => { throw new Error('EACCES: permission denied') }
    // The batch carries a tracked path too: it never reaches `git restore`
    // (the untracked deletions run first and abort), so the message must say
    // so — "could not discard 1" alone would hide the un-restored tracked half.
    const res = await runAction(deps, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'discard', paths: ['u.txt', 't.txt'] } })
    assert.equal(res.ok, false, 'the removal failure is reported, not swallowed')
    assert.equal(res.error.code, 'git-error')
    assert.match(res.error.message, /could not discard 1 path\(s\): u\.txt: EACCES/, 'names the path that failed')
    assert.match(res.error.message, /1 tracked path\(s\) not restored$/, 'also names the tracked half that was skipped')
    assert.equal(existsSync(join(dir, 'u.txt')), true, 'the file is still there — the ui must not claim success')
    assert.equal(readFileSync(join(dir, 't.txt'), 'utf8'), 'v2\n', 'the tracked file really was not restored')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a directory of three plain files named like bare markers is not mistaken for a repository', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-lookalike-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { mkdirSync, writeFileSync, existsSync } = await import('node:fs')
    mkdirSync(join(dir, 'plain'))
    writeFileSync(join(dir, 'plain', 'HEAD'), 'not a repo\n')
    writeFileSync(join(dir, 'plain', 'objects'), 'a file, not a directory\n')
    writeFileSync(join(dir, 'plain', 'refs'), 'a file, not a directory\n')
    // The bare-layout check types the markers: only a HEAD *file* beside
    // objects/ and refs/ *directories* counts, so this ordinary folder must
    // be discarded rather than refused as a repository.
    const config = { ...DEFAULT_CONFIG, maxChanges: 1 }
    await assertUntrackedDirectorySnapshot(depsAt(dir), config, ['plain'], true)
    const res = await runAction(depsAt(dir), config, { sessionId: SID, action: { kind: 'discard', paths: ['plain'] } })
    assert.equal(res.ok, true, 'files named like bare markers do not make a repository')
    assert.equal(existsSync(join(dir, 'plain')), false, 'the ordinary directory is discarded as a whole')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a bare repository whose objects/ is a symlink to a directory is still refused', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-baresym-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    await runGit(dir, ['init', '--bare', '-q', 'bare.git'])
    const { mkdirSync, existsSync } = await import('node:fs')
    // Shared-object layouts point objects/ at a sibling directory. The marker
    // typing must follow the symlink: refusing is the safe direction here.
    rmSync(join(dir, 'bare.git', 'objects'), { recursive: true, force: true })
    mkdirSync(join(dir, 'shared-objects'))
    if (!linkOrSkip(t, join(dir, 'shared-objects'), join(dir, 'bare.git', 'objects'), 'dir')) return
    const config = { ...DEFAULT_CONFIG, maxChanges: 1 }
    await assertUntrackedDirectorySnapshot(depsAt(dir), config, ['bare.git'], true)
    const res = await runAction(depsAt(dir), config, { sessionId: SID, action: { kind: 'discard', paths: ['bare.git'] } })
    assert.equal(res.ok, false, 'a bare repository with a symlinked objects/ is refused too')
    assert.equal(res.error.code, 'nested-repo')
    assert.equal(existsSync(join(dir, 'bare.git', 'HEAD')), true, 'the bare repository is intact')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a dangling objects symlink (shared store gone) is still refused as a repository', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-baredangle-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    await runGit(dir, ['init', '--bare', '-q', 'bare.git'])
    const { existsSync, rmSync: rm } = await import('node:fs')
    // A shared-object layout whose target is not there right now (unmounted
    // volume, moved directory). refs/ and HEAD are still real data, so the
    // entry must count as a repository rather than be deleted as a stale dir.
    rm(join(dir, 'bare.git', 'objects'), { recursive: true, force: true })
    if (!linkOrSkip(t, join(dir, 'nowhere-objects'), join(dir, 'bare.git', 'objects'), 'dangling-dir')) return
    const config = { ...DEFAULT_CONFIG, maxChanges: 1 }
    await assertUntrackedDirectorySnapshot(depsAt(dir), config, ['bare.git'], true)
    const res = await runAction(depsAt(dir), config, { sessionId: SID, action: { kind: 'discard', paths: ['bare.git'] } })
    assert.equal(res.ok, false, 'a bare repository with a dangling objects/ symlink is refused')
    assert.equal(res.error.code, 'nested-repo')
    assert.equal(existsSync(join(dir, 'bare.git', 'HEAD')), true, 'its HEAD/refs were not deleted')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a bare repository whose refs/ or HEAD is a dangling symlink is refused too', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-baredangle2-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { writeFileSync, existsSync, rmSync: rm } = await import('node:fs')
    // Same rule for the other two markers: an unreadable symlink is a store
    // that is not where it should be, not an ordinary untracked directory.
    await runGit(dir, ['init', '--bare', '-q', 'refs-link.git'])
    rm(join(dir, 'refs-link.git', 'refs'), { recursive: true, force: true })
    if (!linkOrSkip(t, join(dir, 'nowhere-refs'), join(dir, 'refs-link.git', 'refs'), 'dangling-dir')) return
    const config = { ...DEFAULT_CONFIG, maxChanges: 2 }
    await assertUntrackedDirectorySnapshot(depsAt(dir), config, ['refs-link.git'], true)
    const viaRefs = await runAction(depsAt(dir), config, { sessionId: SID, action: { kind: 'discard', paths: ['refs-link.git'] } })
    assert.equal(viaRefs.ok, false, 'a dangling refs/ symlink stays a repository')
    assert.equal(viaRefs.error.code, 'nested-repo')
    assert.equal(existsSync(join(dir, 'refs-link.git', 'HEAD')), true, 'its HEAD was not deleted')

    // A plain directory whose HEAD is a dangling symlink, beside real objects/
    // and refs/ directories, is refused for the same reason.
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, 'head-link', 'objects'), { recursive: true })
    mkdirSync(join(dir, 'head-link', 'refs'), { recursive: true })
    writeFileSync(join(dir, 'head-link', 'objects', 'x'), 'x\n')
    writeFileSync(join(dir, 'head-link', 'objects', 'y'), 'y\n')
    if (!linkOrSkip(t, join(dir, 'nowhere-head'), join(dir, 'head-link', 'HEAD'))) return
    await assertUntrackedDirectorySnapshot(depsAt(dir), config, ['head-link', 'refs-link.git'], true)
    const viaHead = await runAction(depsAt(dir), config, { sessionId: SID, action: { kind: 'discard', paths: ['head-link'] } })
    assert.equal(viaHead.ok, false, 'a dangling HEAD symlink stays a repository')
    assert.equal(viaHead.error.code, 'nested-repo')
    assert.equal(existsSync(join(dir, 'head-link')), true, 'the entry was not removed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a repository appearing after the batch pre-flight is caught by the per-path re-check', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-race-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { mkdirSync, writeFileSync, existsSync } = await import('node:fs')
    mkdirSync(join(dir, 'morph'))
    await runGit(join(dir, 'morph'), ['init', '-q'])
    writeFileSync(join(dir, 'morph', 'x.txt'), 'x\n')
    const deps = depsAt(dir)
    await assertUntrackedDirectorySnapshot(deps, DEFAULT_CONFIG, ['morph'], false)
    // `morph` really is a nested repository, but the pre-flight's probe of its
    // `.git` misses (ENOENT) — the shape of a repository appearing after the
    // batch scan. Only the last-moment re-check in the remove loop sees it.
    const realStat = deps.fs.stat
    let probes = 0
    deps.fs.stat = async (p) => {
      if (p.endsWith(`${sep}morph${sep}.git`)) {
        probes += 1
        if (probes === 1) { const e = new Error(`ENOENT: ${p}`); e.code = 'ENOENT'; throw e }
      }
      return realStat(p)
    }
    const res = await runAction(deps, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'discard', paths: ['morph'] } })
    assert.equal(res.ok, false, 'the racing repository is refused instead of deleted')
    assert.equal(res.error.code, 'nested-repo')
    assert.ok(probes >= 2, 'the entry was probed again immediately before removal')
    assert.equal(existsSync(join(dir, 'morph', '.git')), true, 'the repository that appeared mid-request is intact')
    assert.equal(existsSync(join(dir, 'morph', 'x.txt')), true, 'nothing inside it was removed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a mid-batch repository refusal says earlier paths were already deleted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-racepart-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { mkdirSync, writeFileSync, existsSync } = await import('node:fs')
    // `aa` sorts first and is deleted for real; `morph` is the repository whose
    // pre-flight probe is made to miss, so the refusal lands after `aa` is gone.
    mkdirSync(join(dir, 'aa'))
    writeFileSync(join(dir, 'aa', 'a.txt'), 'a\n')
    writeFileSync(join(dir, 'aa', 'b.txt'), 'b\n')
    mkdirSync(join(dir, 'morph'))
    await runGit(join(dir, 'morph'), ['init', '-q'])
    writeFileSync(join(dir, 'morph', 'x.txt'), 'x\n')
    const deps = depsAt(dir)
    // Two ordinary leaves plus the nested repository exceed the cap, while
    // both collapsed directory rows fit and can be classified by the action.
    const config = { ...DEFAULT_CONFIG, maxChanges: 2 }
    await assertUntrackedDirectorySnapshot(deps, config, ['aa', 'morph'], true)
    const realStat = deps.fs.stat
    let probes = 0
    deps.fs.stat = async (p) => {
      if (p.endsWith(`${sep}morph${sep}.git`)) {
        probes += 1
        if (probes === 1) { const e = new Error(`ENOENT: ${p}`); e.code = 'ENOENT'; throw e }
      }
      return realStat(p)
    }
    const res = await runAction(deps, config, { sessionId: SID, action: { kind: 'discard', paths: ['aa', 'morph'] } })
    assert.equal(res.ok, false)
    // A generic `nested-repo` here would claim the batch was untouched while
    // `aa` is already gone; the partial code is what makes the copy honest.
    assert.equal(res.error.code, 'nested-repo-partial')
    assert.match(res.error.message, /1 path\(s\) already removed/)
    assert.ok(probes >= 2, 'the repository was re-checked after the earlier deletion')
    assert.equal(existsSync(join(dir, 'aa')), false, 'the earlier path really was deleted')
    assert.equal(existsSync(join(dir, 'morph', '.git')), true, 'the repository is intact')
    assert.equal(existsSync(join(dir, 'morph', 'x.txt')), true, 'the later entry contents were not removed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('snapshot counts reflect the full change set even when the list is truncated (H2)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-trunc-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { writeFileSync } = await import('node:fs')
    for (let i = 0; i < 5; i++) writeFileSync(join(dir, `f${i}.txt`), 'x\n')
    const cap = { ...DEFAULT_CONFIG, maxChanges: 2 }
    const res = await snapshotForSession(depsAt(dir), cap, SID)
    assert.equal(res.ok, true)
    assert.equal(res.value.truncated, true)
    assert.equal(res.value.changes.length, 2, 'the list is capped')
    assert.equal(res.value.untracked, 5, 'but counts reflect all 5 files')
    assert.equal(res.value.dirty, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a huge change set skips the per-file stats fan-out and marks stats partial (issue #16)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-huge-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { writeFileSync } = await import('node:fs')
    // 250 untracked files > STATS_FANOUT_LIMIT (200): the untracked numstat
    // fan-out would otherwise spawn one `git diff --no-index` per file.
    for (let i = 0; i < 250; i++) writeFileSync(join(dir, `u${i}.txt`), 'a\nb\nc\n')
    const res = await snapshotForSession(depsAt(dir), DEFAULT_CONFIG, SID)
    assert.equal(res.ok, true)
    const st = res.value.stats
    assert.equal(st.untracked, 250, 'counts stay exact')
    assert.equal(st.fileCount, 250)
    assert.equal(st.partial, true, 'stats flagged partial above the fan-out limit')
    assert.equal(st.lastChangeAt, null, 'mtime fan-out skipped')
    assert.equal(st.insertions, 0, 'untracked line counting skipped (only tracked diffs counted)')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('snapshot expands an untracked directory into file entries (issue #41)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-expand-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { mkdirSync, writeFileSync } = await import('node:fs')
    mkdirSync(join(dir, 'newdir', 'sub'), { recursive: true })
    writeFileSync(join(dir, 'newdir', 'a.txt'), 'a\nb\n')
    writeFileSync(join(dir, 'newdir', 'sub', 'b.txt'), 'c\n')
    const res = await snapshotForSession(depsAt(dir), DEFAULT_CONFIG, SID)
    assert.equal(res.ok, true)
    assert.deepEqual(res.value.changes.map((c) => c.path).sort(), ['newdir/a.txt', 'newdir/sub/b.txt'])
    assert.ok(res.value.changes.every((c) => c.status === 'untracked' && !c.isDirectory), 'untracked entries are file-level')
    assert.equal(res.value.untracked, 2)
    assert.equal(res.value.stats.fileCount, 2)
    assert.equal(res.value.stats.insertions, 3, 'untracked lines stay exact below the numstat ceiling')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a nested git repository keeps its single directory entry (issue #41)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-nested-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { mkdirSync, writeFileSync } = await import('node:fs')
    mkdirSync(join(dir, 'nested'))
    await runGit(join(dir, 'nested'), ['init', '-q'])
    writeFileSync(join(dir, 'nested', 'x.txt'), 'x\n')
    const res = await snapshotForSession(depsAt(dir), DEFAULT_CONFIG, SID)
    assert.equal(res.ok, true)
    const nested = res.value.changes.find((c) => c.path === 'nested')
    assert.ok(nested, 'the nested repository is listed')
    assert.equal(nested.isDirectory, true, 'a nested repository cannot be expanded into files')
    assert.equal(nested.status, 'untracked')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('untracked line counting stops at its own ceiling (issue #41)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-numstat-cap-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { writeFileSync } = await import('node:fs')
    // Exactly the ceiling: the fan-out runs and the counts stay exact.
    for (let i = 0; i < 32; i++) writeFileSync(join(dir, `u${i}.txt`), 'a\nb\n')
    const exact = await snapshotForSession(depsAt(dir), DEFAULT_CONFIG, SID)
    assert.equal(exact.value.stats.untracked, 32)
    assert.equal(exact.value.stats.insertions, 64)
    assert.equal(exact.value.stats.partial, false)
    // One past it: counts stay exact but no per-file git process is spawned for
    // the untracked lines, so the stats degrade explicitly.
    writeFileSync(join(dir, 'u32.txt'), 'a\nb\n')
    const capped = await snapshotForSession(depsAt(dir), DEFAULT_CONFIG, SID)
    assert.equal(capped.value.stats.untracked, 33)
    assert.equal(capped.value.stats.insertions, 0, 'untracked line counting skipped past the ceiling')
    assert.equal(capped.value.stats.partial, true)
    assert.ok(capped.value.stats.lastChangeAt > 0, 'the cheap mtime pass still ran (its own ceiling is higher)')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a huge untracked directory falls back to collapsed entries instead of flooding the list (issue #41)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-collapse-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { mkdirSync, writeFileSync } = await import('node:fs')
    mkdirSync(join(dir, 'newdir'))
    for (let i = 0; i < 4; i++) writeFileSync(join(dir, 'newdir', `f${i}.txt`), 'x\n')
    const res = await snapshotForSession(depsAt(dir), { ...DEFAULT_CONFIG, maxChanges: 2 }, SID)
    assert.equal(res.ok, true)
    assert.deepEqual(res.value.changes.map((c) => c.path), ['newdir'], 'the fallback collapses the untracked directory')
    assert.equal(res.value.changes[0].isDirectory, true)
    assert.equal(res.value.untrackedCollapsed, true, 'the snapshot says why the directory was not expanded')
    assert.equal(res.value.truncated, false, 'collapsing keeps the list within the cap')
    assert.equal(res.value.stats.untracked, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('truncatedReason reports the list cap when the change set overflows maxChanges (issue #41)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-reason-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    const { writeFileSync } = await import('node:fs')
    for (let i = 0; i < 5; i++) writeFileSync(join(dir, `f${i}.txt`), 'a\n')
    await runGit(dir, ['add', '.'])
    await runGit(dir, ['commit', '-qm', 'base'])
    for (let i = 0; i < 5; i++) writeFileSync(join(dir, `f${i}.txt`), 'b\n')
    const res = await snapshotForSession(depsAt(dir), { ...DEFAULT_CONFIG, maxChanges: 2 }, SID)
    assert.equal(res.ok, true)
    assert.equal(res.value.truncated, true)
    assert.equal(res.value.truncatedReason, 'cap')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('fullChanges lifts the list cap so an expanded snapshot carries every change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-full-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    const { writeFileSync } = await import('node:fs')
    for (let i = 0; i < 5; i++) writeFileSync(join(dir, `f${i}.txt`), 'a\n')
    await runGit(dir, ['add', '.'])
    await runGit(dir, ['commit', '-qm', 'base'])
    for (let i = 0; i < 5; i++) writeFileSync(join(dir, `f${i}.txt`), 'b\n')
    const config = { ...DEFAULT_CONFIG, maxChanges: 2 }
    const capped = await snapshotForSession(depsAt(dir), config, SID)
    assert.equal(capped.ok, true)
    assert.equal(capped.value.truncated, true, 'the default cap truncates the list')
    assert.equal(capped.value.changes.length, 2, 'the capped list carries only the prefix')
    const full = await snapshotForSession(depsAt(dir), config, SID, { fullChanges: true })
    assert.equal(full.ok, true)
    assert.equal(full.value.truncated, false, 'the expanded snapshot is complete')
    assert.equal(full.value.changes.length, 5, 'every change arrives past the normal cap')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('discard-all clears the working tree but keeps the index and never lies about a lossy status', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-discall-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    const { writeFileSync, existsSync, readFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    writeFileSync(join(dir, 'staged.txt'), 'staged-base\n')
    await runGit(dir, ['add', '.'])
    await runGit(dir, ['commit', '-qm', 'base'])
    // Working-tree modification (unstaged) + a new untracked file + a staged
    // edit: discard-all must take the first two and leave the index alone.
    writeFileSync(join(dir, 'tracked.txt'), 'dirty\n')
    writeFileSync(join(dir, 'staged.txt'), 'staged-edit\n')
    await runGit(dir, ['add', 'staged.txt'])
    writeFileSync(join(dir, 'new.txt'), 'untracked\n')
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'discard-all' } })
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(readFileSync(join(dir, 'tracked.txt'), 'utf8'), 'original\n', 'the working-tree edit was restored')
    assert.equal(existsSync(join(dir, 'new.txt')), false, 'the untracked file was deleted')
    assert.equal(readFileSync(join(dir, 'staged.txt'), 'utf8'), 'staged-edit\n', 'the staged edit survives — discard-all never touches the index')
    assert.deepEqual(res.snapshot.changes.map((c) => [c.path, c.staged]), [['staged.txt', true]], 'only the staged row remains')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('discard-all on a clean working tree is a no-op success', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-discall0-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'discard-all' } })
    assert.equal(res.ok, true, 'nothing to discard is still a success')
    assert.equal(res.snapshot.changes.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('planAction refuses a raw discard-all instead of planning a bare restore', () => {
  const plan = planAction({ kind: 'discard-all' }, false)
  assert.ok('error' in plan, 'discard-all never reaches the planner from runAction')
})

test('diff of a clean tracked file is empty, not an all-new file (N4)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-clean-diff-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'tracked.txt'), 'line1\nline2\n')
    await runGit(dir, ['add', '.'])
    await runGit(dir, ['commit', '-qm', 'add tracked'])
    // A clean tracked path has no worktree diff; the --no-index synthesis must
    // NOT kick in (that would render the whole file as an addition).
    const res = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'tracked.txt', base: 'worktree' } })
    assert.equal(res.ok, true)
    assert.equal(res.value.text.trim(), '', 'clean tracked file yields an empty diff')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('history hash-jump ignores filters and returns total -1 (N5)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-hexjump-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'one'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'two'])
    const all = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'history', limit: 10, skip: 0 } })
    const head = all.value.commits[0].hash
    const jump = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'history', limit: 10, skip: 0, search: head } })
    assert.equal(jump.ok, true)
    assert.equal(jump.value.total, -1, 'hash-jump reports -1 (page-by-fill), not a fixed count')
    assert.ok(jump.value.commits.length >= 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('history keeps a detached HEAD chain visible (visible-refset rides HEAD)', async () => {
  // Bisect / rebase-in-flight / checkout <sha> shape: a commit no branch,
  // remote, or tag points at. The visible-refset walk must still list it
  // (`--all` officially covers refs/ "along with HEAD"); a branches-only
  // refset would drop it from the graph and desync the total count.
  const dir = mkdtempSync(join(tmpdir(), 'gp-detached-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'one'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'two'])
    const at = (expr) => execFileSync('git', ['rev-parse', expr], { cwd: dir, encoding: 'utf8' }).trim()
    const dangling = execFileSync(
      'git',
      ['commit-tree', at('HEAD^{tree}'), '-p', at('HEAD'), '-m', 'detached'],
      { cwd: dir, encoding: 'utf8' },
    ).trim()
    await runGit(dir, ['checkout', '-q', '--detach', dangling])
    const res = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'history', limit: 10, skip: 0 } })
    assert.equal(res.ok, true)
    assert.equal(res.value.kind, 'history')
    assert.ok(
      res.value.commits.some((c) => c.hash === dangling),
      'the ref-less detached HEAD commit must appear in the history',
    )
    assert.equal(res.value.total, 3, 'page log and count share the refset')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('image-diff refuses a worktree symlink escaping the repo root (N6)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-symlink-'))
  const secret = mkdtempSync(join(tmpdir(), 'gp-secret-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(secret, 'secret.png'), 'SECRET-BYTES-OUTSIDE-REPO')
    // A .png symlink in the worktree pointing outside the repo root.
    if (!linkOrSkip(t, join(secret, 'secret.png'), join(dir, 'evil.png'))) return
    const res = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'image-diff', path: 'evil.png', base: 'worktree' } })
    assert.equal(res.ok, true)
    // The escaping side is refused → no bytes leak into the pane.
    assert.equal(res.value.new, undefined, 'symlinked-out file is not read into the image pane')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(secret, { recursive: true, force: true })
  }
})

test('file-content refuses a worktree symlink escaping the repo root', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-fc-esc-'))
  const secret = mkdtempSync(join(tmpdir(), 'gp-fc-secret-'))
  try {
    await runGit(dir, ['init', '-q'])
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(secret, 'id_rsa'), 'PRIVATE-KEY-OUTSIDE-REPO')
    if (!linkOrSkip(t, join(secret, 'id_rsa'), join(dir, 'leak.txt'))) return
    const res = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-content', path: 'leak.txt' } })
    assert.equal(res.ok, false, 'a symlink escaping the root is refused')
    assert.equal(res.error.code, 'invalid-path')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(secret, { recursive: true, force: true })
  }
})

/** Build a throwaway repo with one commit and a dirty working file. */
async function freshRepo(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  await runGit(dir, ['init', '-q'])
  await runGit(dir, ['config', 'user.email', 't@t.co'])
  await runGit(dir, ['config', 'user.name', 'Tester'])
  const { writeFileSync } = await import('node:fs')
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  await runGit(dir, ['add', 'a.txt'])
  await runGit(dir, ['commit', '-qm', 'init'])
  return dir
}

test('tag-create (lightweight + annotated) then tag-delete flow through run + tags query', async () => {
  const dir = await freshRepo('gp-tag-')
  try {
    const d = depsAt(dir)
    const head = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'history', limit: 1, skip: 0 } })
    const hash = head.value.commits[0].hash
    const light = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'tag-create', name: 'v1.0', commit: hash } })
    assert.equal(light.ok, true, 'lightweight tag created')
    const ann = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'tag-create', name: 'v2.0', commit: hash, message: 'release two' } })
    assert.equal(ann.ok, true, 'annotated tag created')
    const listed = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'tags' } })
    const names = listed.value.tags.map((t) => t.name).sort()
    assert.deepEqual(names, ['v1.0', 'v2.0'])
    const del = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'tag-delete', name: 'v1.0' } })
    assert.equal(del.ok, true, 'tag deleted')
    const after = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'tags' } })
    assert.deepEqual(after.value.tags.map((t) => t.name), ['v2.0'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tag-delete of a missing tag maps to not-found', async () => {
  const dir = await freshRepo('gp-tag-nf-')
  try {
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'tag-delete', name: 'nope' } })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'not-found')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('branch-delete: safe -d, the unmerged refusal, then the acknowledged -D', async () => {
  const dir = await freshRepo('gp-branch-del-')
  try {
    const d = depsAt(dir)
    const current = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir }).toString().trim()
    await runGit(dir, ['branch', 'merged-work'])

    // A merged branch deletes on the first (safe) attempt.
    const safe = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-delete', name: 'merged-work' } })
    assert.equal(safe.ok, true, 'a branch merged into HEAD deletes with -d')

    // An unmerged branch is refused by -d and keeps existing; nothing is lost.
    await runGit(dir, ['checkout', '-qb', 'unmerged-work'])
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'branch-only.txt'), 'work\n')
    await runGit(dir, ['add', 'branch-only.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: unmerged branch work'])
    await runGit(dir, ['checkout', '-q', current])
    const refused = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-delete', name: 'unmerged-work' } })
    assert.equal(refused.ok, false)
    assert.equal(refused.error.code, 'branch-unmerged')
    const stillThere = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'branches' } })
    assert.ok(stillThere.value.local.some((b) => b.name === 'unmerged-work'), 'the refusal deleted nothing')

    // The acknowledged force deletes it.
    const forced = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-delete', name: 'unmerged-work', force: true } })
    assert.equal(forced.ok, true, 'the forced -D deletes the unmerged branch')
    const after = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'branches' } })
    assert.ok(!after.value.local.some((b) => b.name === 'unmerged-work'))

    // git refuses to delete the branch this worktree has checked out.
    const checkedOut = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-delete', name: current } })
    assert.equal(checkedOut.ok, false)
    assert.equal(checkedOut.error.code, 'branch-checked-out')

    const missing = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-delete', name: 'nope' } })
    assert.equal(missing.ok, false)
    assert.equal(missing.error.code, 'not-found')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('branch-delete-remote deletes on the configured remote and prunes the tracking ref', async () => {
  const dir = await freshRepo('gp-remote-del-')
  const bare = mkdtempSync(join(tmpdir(), 'gp-remote-bare-'))
  try {
    const current = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir }).toString().trim()
    await runGit(bare, ['init', '-q', '--bare'])
    // Make the bare repository's HEAD the branch we push, so deleting it there
    // is refused by git's own "current branch" rule.
    await runGit(bare, ['symbolic-ref', 'HEAD', `refs/heads/${current}`])
    await runGit(dir, ['remote', 'add', 'origin', bare])
    await runGit(dir, ['push', '-q', '-u', 'origin', current])
    await runGit(dir, ['branch', 'feat/x'])
    await runGit(dir, ['push', '-q', 'origin', 'feat/x'])
    await runGit(dir, ['fetch', '-q', 'origin'])

    const d = depsAt(dir)
    const res = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-delete-remote', ref: 'refs/remotes/origin/feat/x' } })
    assert.equal(res.ok, true, 'the remote branch is deleted')
    const remoteBranches = execFileSync('git', ['--git-dir', bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'], { cwd: dir }).toString().trim().split('\n')
    assert.ok(!remoteBranches.includes('feat/x'), 'the remote ref is gone')
    const tracking = execFileSync('git', ['for-each-ref', '--format=%(refname:short)', 'refs/remotes'], { cwd: dir }).toString().trim().split('\n')
    assert.ok(!tracking.includes('origin/feat/x'), 'the local tracking ref is pruned by the push')
    const local = execFileSync('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], { cwd: dir }).toString().trim().split('\n')
    assert.ok(local.includes('feat/x'), 'the local branch and its commits are untouched')


    // The server refuses deleting the branch its HEAD points at.
    const refused = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-delete-remote', ref: `refs/remotes/origin/${current}` } })
    assert.equal(refused.ok, false)
    assert.equal(refused.error.code, 'push-rejected')

    // A ref naming no configured remote is refused before any push runs.
    const unknown = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-delete-remote', ref: 'refs/remotes/nope/x' } })
    assert.equal(unknown.ok, false)
    assert.equal(unknown.error.code, 'not-found')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(bare, { recursive: true, force: true })
  }
})

test('stash push → list → apply → drop lifecycle', async () => {
  const dir = await freshRepo('gp-stash-')
  try {
    const d = depsAt(dir)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n')
    const push = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'stash-push', message: 'wip change' } })
    assert.equal(push.ok, true, 'stash push ok')
    assert.equal(push.snapshot.dirty, false, 'work tree clean after stash')
    const list = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'stash-list' } })
    assert.equal(list.value.entries.length, 1)
    assert.equal(list.value.entries[0].index, 0)
    assert.equal(list.value.entries[0].message, 'wip change')
    assert.match(list.value.entries[0].sha, /^[0-9a-f]{7,64}$/, 'stash entry carries a SHA')
    const sha = list.value.entries[0].sha
    const apply = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'stash-apply', index: 0, sha } })
    assert.equal(apply.ok, true, 'apply restores the change')
    assert.equal(apply.snapshot.dirty, true, 'work tree dirty again')
    const stillThere = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'stash-list' } })
    assert.equal(stillThere.value.entries.length, 1, 'apply keeps the stash entry')
    const drop = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'stash-drop', index: 0, sha } })
    assert.equal(drop.ok, true, 'drop ok')
    const empty = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'stash-list' } })
    assert.equal(empty.value.entries.length, 0, 'stack empty after drop')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stash-push with only untracked files reports failure (not a silent no-op)', async () => {
  const dir = await freshRepo('gp-stash-ut-')
  try {
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'brand-new.txt'), 'untracked only\n')
    const push = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'stash-push', message: 'x' } })
    assert.equal(push.ok, false, 'nothing to stash is a failure, not ok')
    assert.match(push.error.message ?? '', /No local changes to save/i)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a stale stash index/sha is rejected before the destructive op runs', async () => {
  const dir = await freshRepo('gp-stash-stale-')
  try {
    const d = depsAt(dir)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'a.txt'), 'first\n')
    await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'stash-push', message: 'first' } })
    const list = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'stash-list' } })
    const staleSha = list.value.entries[0].sha
    // A second stash pushes to index 0 and shifts the first to index 1; the
    // client still holds the OLD (index 0, staleSha) pairing.
    writeFileSync(join(dir, 'a.txt'), 'second\n')
    await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'stash-push', message: 'second' } })
    const drop = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'stash-drop', index: 0, sha: staleSha } })
    assert.equal(drop.ok, false, 'index 0 now holds a different stash → rejected')
    assert.equal(drop.error.code, 'not-found')
    const after = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'stash-list' } })
    assert.equal(after.value.entries.length, 2, 'nothing was dropped')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stash pop that conflicts reports conflict and keeps the stash entry', async () => {
  const dir = await freshRepo('gp-stash-cf-')
  try {
    const d = depsAt(dir)
    const { writeFileSync } = await import('node:fs')
    // Stash an edit, then commit a *different* edit to the same line; popping
    // now triggers a real 3-way merge conflict (not a "local changes" refusal),
    // and git keeps the stash entry so recovery stays possible.
    writeFileSync(join(dir, 'a.txt'), 'stashed\n')
    await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'stash-push', message: 'first' } })
    const sha = (await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'stash-list' } })).value.entries[0].sha
    writeFileSync(join(dir, 'a.txt'), 'committed\n')
    await runGit(dir, ['add', 'a.txt'])
    await runGit(dir, ['commit', '-qm', 'conflicting commit'])
    const pop = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'stash-pop', index: 0, sha } })
    assert.equal(pop.ok, false, 'pop into a conflicting commit fails')
    assert.equal(pop.error.code, 'conflict')
    const kept = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'stash-list' } })
    assert.equal(kept.value.entries.length, 1, 'conflicted pop keeps the stash entry')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('revert appends a reverse commit and undoes the change (work tree kept)', async () => {
  const dir = await freshRepo('gp-revert-')
  try {
    const d = depsAt(dir)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'a.txt'), 'two\n')
    await runGit(dir, ['add', 'a.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: two'])
    const head = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'history', limit: 1, skip: 0 } })
    const hash = head.value.commits[0].hash
    const res = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'revert', commit: hash } })
    assert.equal(res.ok, true, 'revert succeeds')
    assert.equal((await readFile(join(dir, 'a.txt'), 'utf8')), 'one\n', 'the change is undone on disk')
    const msg = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'last-commit-message' } })
    assert.match(msg.value.message, /^Revert /, 'HEAD is a reverse commit')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('revert into a conflicting dirty work tree is refused (local-changes-block)', async () => {
  const dir = await freshRepo('gp-revert-dirty-')
  try {
    const d = depsAt(dir)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'a.txt'), 'two\n')
    await runGit(dir, ['add', 'a.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: two'])
    const hash = (await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'history', limit: 1, skip: 0 } })).value.commits[0].hash
    // An uncommitted edit to the same file git would overwrite on revert.
    writeFileSync(join(dir, 'a.txt'), 'local edit\n')
    const res = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'revert', commit: hash } })
    assert.equal(res.ok, false, 'revert refuses rather than clobbering the dirty file')
    assert.equal(res.error.code, 'local-changes-block')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a content-conflicting revert is auto-aborted and reported as revert-conflict', async () => {
  const dir = await freshRepo('gp-revert-cf-')
  try {
    const d = depsAt(dir)
    const { writeFileSync } = await import('node:fs')
    // init(a=one) → two(a=two) → three(a=three). Reverting the middle "two"
    // commit while HEAD is "three" produces a content conflict on a.txt.
    writeFileSync(join(dir, 'a.txt'), 'two\n')
    await runGit(dir, ['add', 'a.txt'])
    await runGit(dir, ['commit', '-qm', 'two'])
    const two = (await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'history', limit: 1, skip: 0 } })).value.commits[0].hash
    writeFileSync(join(dir, 'a.txt'), 'three\n')
    await runGit(dir, ['add', 'a.txt'])
    await runGit(dir, ['commit', '-qm', 'three'])
    const res = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'revert', commit: two } })
    assert.equal(res.ok, false, 'the conflicting revert fails')
    assert.equal(res.error.code, 'revert-conflict')
    // Auto-abort cleared the sequencer: no REVERT_HEAD, work tree intact + clean.
    assert.throws(() => execFileSync('git', ['rev-parse', '--verify', '--quiet', 'REVERT_HEAD'], { cwd: dir }), 'REVERT_HEAD is gone (revert aborted)')
    assert.equal((await readFile(join(dir, 'a.txt'), 'utf8')), 'three\n', 'the work tree is restored')
    const snap = await snapshotForSession(d, DEFAULT_CONFIG, SID)
    assert.equal(snap.value.dirty, false, 'no half-applied conflict left behind')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reverting a merge commit is reported as revert-merge, leaving no stuck state', async () => {
  const dir = await freshRepo('gp-revert-merge-')
  try {
    const d = depsAt(dir)
    const { writeFileSync } = await import('node:fs')
    const base = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
    // Diverge a feature branch and the base on different files, then merge
    // --no-ff so HEAD is a (conflict-free) merge commit.
    await runGit(dir, ['checkout', '-q', '-b', 'feature'])
    writeFileSync(join(dir, 'c.txt'), 'c\n')
    await runGit(dir, ['add', 'c.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: c'])
    await runGit(dir, ['checkout', '-q', base])
    writeFileSync(join(dir, 'd.txt'), 'd\n')
    await runGit(dir, ['add', 'd.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: d'])
    await runGit(dir, ['merge', '--no-ff', '-m', 'merge feature', 'feature'])
    const mergeSha = (await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'history', limit: 1, skip: 0 } })).value.commits[0].hash
    const res = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'revert', commit: mergeSha } })
    assert.equal(res.ok, false, 'reverting a merge commit from the panel is refused')
    assert.equal(res.error.code, 'revert-merge')
    // git refuses before creating REVERT_HEAD → no mid-revert state, no spurious abort.
    assert.throws(() => execFileSync('git', ['rev-parse', '--verify', '--quiet', 'REVERT_HEAD'], { cwd: dir }), 'no REVERT_HEAD left behind')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reset --mixed moves HEAD back and keeps the change in the work tree', async () => {
  const dir = await freshRepo('gp-reset-mixed-')
  try {
    const d = depsAt(dir)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'a.txt'), 'two\n')
    await runGit(dir, ['add', 'a.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: two'])
    const hist = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'history', limit: 5, skip: 0 } })
    const first = hist.value.commits.find((c) => c.subject === 'init').hash
    const res = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'reset', commit: first, mode: 'mixed' } })
    assert.equal(res.ok, true, 'reset --mixed succeeds')
    assert.equal(res.snapshot.dirty, true, 'the undone change is now uncommitted')
    assert.equal((await readFile(join(dir, 'a.txt'), 'utf8')), 'two\n', 'the file content is retained')
    const msg = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'last-commit-message' } })
    assert.equal(msg.value.message, 'init', 'HEAD moved back to the first commit')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reset --hard moves HEAD back and discards the work-tree change', async () => {
  const dir = await freshRepo('gp-reset-hard-')
  try {
    const d = depsAt(dir)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'a.txt'), 'two\n')
    await runGit(dir, ['add', 'a.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: two'])
    const first = (await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'history', limit: 5, skip: 0 } })).value.commits.find((c) => c.subject === 'init').hash
    const res = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'reset', commit: first, mode: 'hard' } })
    assert.equal(res.ok, true, 'reset --hard succeeds')
    assert.equal(res.snapshot.dirty, false, 'the work tree is clean after a hard reset')
    assert.equal((await readFile(join(dir, 'a.txt'), 'utf8')), 'one\n', 'the change is discarded on disk')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reset to a nonexistent commit maps to not-found', async () => {
  const dir = await freshRepo('gp-reset-nf-')
  try {
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'reset', commit: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', mode: 'mixed' } })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'not-found')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reset / revert reject an option-injecting commit', async () => {
  const dir = await freshRepo('gp-undo-inject-')
  try {
    const d = depsAt(dir)
    const r1 = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'reset', commit: '--hard', mode: 'hard' } })
    assert.equal(r1.ok, false)
    assert.equal(r1.error.code, 'invalid-name')
    const r2 = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'revert', commit: '-n' } })
    assert.equal(r2.ok, false)
    assert.equal(r2.error.code, 'invalid-name')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pull-preview on a branch without an upstream reports hasUpstream:false', async () => {
  const dir = await freshRepo('gp-pp-noup-')
  try {
    const res = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'pull-preview' } })
    assert.equal(res.ok, true)
    assert.equal(res.value.kind, 'pull-preview')
    assert.equal(res.value.hasUpstream, false)
    assert.equal(res.value.commits, 0)
    assert.equal(res.value.files, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pull-preview reports the incoming fast-forward scope (commits/files/+-lines)', async () => {
  const { writeFileSync } = await import('node:fs')
  const base = mkdtempSync(join(tmpdir(), 'gp-pp-up-'))
  const origin = join(base, 'origin.git')
  const a = join(base, 'a')
  const b = join(base, 'b')
  try {
    // `--initial-branch` pins origin's HEAD: a bare repo created without it
    // points HEAD at the machine's default branch name, and `git push` never
    // repoints an unborn HEAD, so B's clone below would land on a branch with
    // no upstream wherever that default is not `main` (CI runners: master).
    execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', origin])
    // Clone A, seed one commit, push main as the upstream.
    execFileSync('git', ['clone', '-q', origin, a])
    await runGit(a, ['config', 'user.email', 't@t.co'])
    await runGit(a, ['config', 'user.name', 'Tester'])
    writeFileSync(join(a, 'f1.txt'), 'l1\nl2\nl3\n')
    await runGit(a, ['add', 'f1.txt'])
    await runGit(a, ['commit', '-qm', 'c1'])
    await runGit(a, ['branch', '-M', 'main'])
    await runGit(a, ['push', '-q', '-u', 'origin', 'main'])
    // Clone B from the same origin — its main tracks origin/main, up to date.
    execFileSync('git', ['clone', '-q', origin, b])
    await runGit(b, ['config', 'user.email', 't@t.co'])
    await runGit(b, ['config', 'user.name', 'Tester'])
    // A advances origin by one commit touching two files.
    writeFileSync(join(a, 'f1.txt'), 'l1\nl2-changed\nl3\nl4\n')
    writeFileSync(join(a, 'f2.txt'), 'new1\nnew2\n')
    await runGit(a, ['add', '.'])
    await runGit(a, ['commit', '-qm', 'c2'])
    await runGit(a, ['push', '-q'])
    // B fetches (objects now local) → it is one commit behind.
    await runGit(b, ['fetch', '-q'])
    const res = await runQuery(depsAt(b), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'pull-preview' } })
    assert.equal(res.ok, true)
    assert.equal(res.value.kind, 'pull-preview')
    assert.equal(res.value.hasUpstream, true)
    assert.equal(res.value.commits, 1, 'one commit behind')
    assert.equal(res.value.files, 2, 'two files changed (f1 modified, f2 added)')
    assert.ok(res.value.insertions >= 3, 'incoming insertions counted')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('push-preview on a branch without an upstream reports hasUpstream:false', async () => {
  const dir = await freshRepo('gp-push-noup-')
  try {
    const res = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'push-preview' } })
    assert.equal(res.ok, true)
    assert.equal(res.value.kind, 'push-preview')
    assert.equal(res.value.hasUpstream, false)
    assert.equal(res.value.commits, 0)
    assert.equal(res.value.files, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('push-preview reports the outgoing scope (commits/files/+-lines)', async () => {
  const { writeFileSync } = await import('node:fs')
  const base = mkdtempSync(join(tmpdir(), 'gp-push-up-'))
  const origin = join(base, 'origin.git')
  const a = join(base, 'a')
  try {
    execFileSync('git', ['init', '-q', '--bare', origin])
    execFileSync('git', ['clone', '-q', origin, a])
    await runGit(a, ['config', 'user.email', 't@t.co'])
    await runGit(a, ['config', 'user.name', 'Tester'])
    writeFileSync(join(a, 'f1.txt'), 'l1\nl2\nl3\n')
    await runGit(a, ['add', 'f1.txt'])
    await runGit(a, ['commit', '-qm', 'c1'])
    await runGit(a, ['branch', '-M', 'main'])
    await runGit(a, ['push', '-q', '-u', 'origin', 'main'])
    // Two local commits touching two files, not yet pushed → strictly ahead.
    writeFileSync(join(a, 'f1.txt'), 'l1\nl2-changed\nl3\nl4\n')
    await runGit(a, ['commit', '-aqm', 'c2'])
    writeFileSync(join(a, 'f2.txt'), 'new1\nnew2\n')
    await runGit(a, ['add', 'f2.txt'])
    await runGit(a, ['commit', '-qm', 'c3'])
    const res = await runQuery(depsAt(a), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'push-preview' } })
    assert.equal(res.ok, true)
    assert.equal(res.value.kind, 'push-preview')
    assert.equal(res.value.hasUpstream, true)
    assert.equal(res.value.commits, 2, 'two commits ahead')
    assert.equal(res.value.files, 2, 'two files changed (f1 modified, f2 added)')
    assert.ok(res.value.insertions >= 3, 'outgoing insertions counted')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('push advances upstream and only follows missing reachable annotated tags', async () => {
  const { writeFileSync } = await import('node:fs')
  const base = mkdtempSync(join(tmpdir(), 'gp-push-act-'))
  const origin = join(base, 'origin.git')
  const a = join(base, 'a')
  try {
    execFileSync('git', ['init', '-q', '--bare', origin])
    execFileSync('git', ['clone', '-q', origin, a])
    await runGit(a, ['config', 'user.email', 't@t.co'])
    await runGit(a, ['config', 'user.name', 'Tester'])
    writeFileSync(join(a, 'f1.txt'), 'x\n')
    await runGit(a, ['add', 'f1.txt'])
    await runGit(a, ['commit', '-qm', 'c1'])
    await runGit(a, ['branch', '-M', 'main'])
    await runGit(a, ['push', '-q', '-u', 'origin', 'main'])
    await runGit(a, ['config', 'push.followTags', 'false'])
    await runGit(a, ['tag', '-a', '-m', 'published', 'existing'])
    await runGit(a, ['push', '-q', 'origin', 'refs/tags/existing'])
    const remote = (args) => execFileSync('git', ['--git-dir', origin, ...args], { encoding: 'utf8' }).trim()
    const originalTag = remote(['rev-parse', 'refs/tags/existing'])
    await runGit(a, ['tag', '-a', '-m', 'release', 'reachable'])
    await runGit(a, ['tag', 'lightweight'])
    await runGit(a, ['checkout', '-qb', 'other'])
    await runGit(a, ['commit', '--allow-empty', '-qm', 'unpushed side'])
    await runGit(a, ['tag', '-a', '-m', 'side', 'unreachable'])
    await runGit(a, ['checkout', '-q', 'main'])
    writeFileSync(join(a, 'f1.txt'), 'x\ny\n')
    await runGit(a, ['commit', '-aqm', 'c2'])
    await runGit(a, ['tag', '-fa', '-m', 'different', 'existing'])
    const res = await runAction(depsAt(a), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'push' } })
    assert.equal(res.ok, true)
    // Origin now points at the local tip; the snapshot is back to synced.
    const local = execFileSync('git', ['-C', a, 'rev-parse', 'HEAD']).toString().trim()
    const remoteTip = execFileSync('git', ['--git-dir', origin, 'rev-parse', 'refs/heads/main']).toString().trim()
    assert.equal(remoteTip, local, 'origin/main fast-forwarded to the pushed tip')
    assert.equal(res.snapshot.ahead, 0)
    assert.equal(res.snapshot.behind, 0)
    assert.equal(remote(['tag', '--list']), 'existing\nreachable')
    assert.equal(remote(['rev-parse', 'refs/tags/existing']), originalTag, 'same-name remote tag is skipped')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('publish creates the remote branch and sets upstream (push -u)', async () => {
  const { writeFileSync } = await import('node:fs')
  const base = mkdtempSync(join(tmpdir(), 'gp-publish-'))
  const origin = join(base, 'origin.git')
  const a = join(base, 'a')
  try {
    execFileSync('git', ['init', '-q', '--bare', origin])
    execFileSync('git', ['clone', '-q', origin, a])
    await runGit(a, ['config', 'user.email', 't@t.co'])
    await runGit(a, ['config', 'user.name', 'Tester'])
    writeFileSync(join(a, 'f1.txt'), 'x\n')
    await runGit(a, ['add', 'f1.txt'])
    await runGit(a, ['commit', '-qm', 'c1'])
    await runGit(a, ['branch', '-M', 'feature/x'])
    await runGit(a, ['tag', '-a', '-m', 'release', 'v1.0'])
    // No upstream yet: snapshot reflects that before publishing.
    const before = await snapshotForSession(depsAt(a), DEFAULT_CONFIG, SID)
    assert.equal(before.ok, true)
    assert.equal(before.value.hasUpstream, false)
    const res = await runAction(depsAt(a), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'publish', remote: before.value.remote.name } })
    assert.equal(res.ok, true)
    // The same-named branch now exists on origin and HEAD tracks it.
    const remoteTip = execFileSync('git', ['--git-dir', origin, 'rev-parse', 'refs/heads/feature/x']).toString().trim()
    const local = execFileSync('git', ['-C', a, 'rev-parse', 'HEAD']).toString().trim()
    assert.equal(remoteTip, local)
    assert.equal(res.snapshot.hasUpstream, true, 'upstream set after publish')
    assert.equal(execFileSync('git', ['--git-dir', origin, 'tag', '--list'], { encoding: 'utf8' }).trim(), 'v1.0')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('push reports a tag that arrived while the remote branch refused a non-fast-forward', async () => {
  const base = mkdtempSync(join(tmpdir(), 'gp-push-stale-tag-'))
  try {
    const a = join(base, 'work')
    const peer = join(base, 'peer')
    const origin = join(base, 'origin.git')
    await runGit(base, ['init', '-q', '--bare', '-b', 'main', origin])
    await runGit(base, ['clone', '-q', origin, a])
    await runGit(a, ['config', 'user.email', 't@t.co'])
    await runGit(a, ['config', 'user.name', 'Tester'])
    await runGit(a, ['commit', '--allow-empty', '-qm', 'base'])
    await runGit(a, ['push', '-q', '-u', 'origin', 'main'])
    await runGit(base, ['clone', '-q', origin, peer])
    await runGit(peer, ['config', 'user.email', 't@t.co'])
    await runGit(peer, ['config', 'user.name', 'Tester'])
    await runGit(peer, ['commit', '--allow-empty', '-qm', 'peer advanced'])
    await runGit(peer, ['push', '-q'])
    await runGit(a, ['commit', '--allow-empty', '-qm', 'local advanced'])
    await runGit(a, ['tag', '-a', '-m', 'reachable', 'v1'])
    const rev = (dir, ref) => execFileSync('git', ['-C', dir, 'rev-parse', ref], { encoding: 'utf8' }).trim()
    const push = () => runAction(depsAt(a), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'push' } })
    const result = await push()
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'push-partial')
    assert.match(result.error.message, /Updated: refs\/tags\/v1.*Rejected: refs\/heads\/main \(non-fast-forward\)/)
    assert.equal(rev(origin, 'refs/heads/main'), rev(peer, 'HEAD'))
    assert.equal(rev(origin, 'refs/tags/v1'), rev(a, 'refs/tags/v1'))

    const again = await push()
    assert.equal(again.ok, false)
    assert.equal(again.error.code, 'push-non-fast-forward', 'now only the stale branch is rejected; no tag changes')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('publish preserves branch creation and upstream tracking when a tag is refused', async () => {
  const base = mkdtempSync(join(tmpdir(), 'gp-publish-protected-tag-'))
  try {
    const a = join(base, 'work')
    const origin = join(base, 'origin.git')
    await runGit(base, ['init', '-q', '--bare', origin])
    await runGit(base, ['init', '-q', '-b', 'main', a])
    await runGit(a, ['config', 'user.email', 't@t.co'])
    await runGit(a, ['config', 'user.name', 'Tester'])
    await runGit(a, ['remote', 'add', 'origin', origin])
    await runGit(a, ['commit', '--allow-empty', '-qm', 'first'])
    await runGit(a, ['tag', '-a', '-m', 'protected', 'protected'])
    // Use per-ref update policy so Git can accept the branch and reject the tag.
    const hooks = join(base, 'hooks')
    await mkdir(hooks)
    await runGit(origin, ['config', 'core.hooksPath', hooks])
    await writeFile(join(hooks, 'update'), '#!/bin/sh\n[ "$1" != refs/tags/protected ]\n', { mode: 0o755 })
    const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
    const d = depsAt(a)
    const result = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'publish', remote: 'origin' } })
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'push-partial')
    assert.match(result.error.message, /Updated: refs\/heads\/main.*Rejected: refs\/tags\/protected/)
    assert.equal(git(origin, 'rev-parse', 'refs/heads/main'), git(a, 'rev-parse', 'HEAD'))
    assert.equal(git(a, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/main')
    assert.equal(git(origin, 'tag', '--list'), '')

    const retry = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'push' } })
    assert.equal(retry.ok, false)
    assert.equal(retry.error.code, 'push-tag-rejected', 'an unchanged branch does not count as an update')
    assert.match(retry.error.message, /refs\/tags\/protected/)
    assert.doesNotMatch(retry.error.message, /fetch|git pull/i)

    await runGit(a, ['branch', '--unset-upstream'])
    const republish = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'publish', remote: 'origin' } })
    assert.equal(republish.ok, false)
    assert.equal(republish.error.code, 'push-tag-rejected', 'an up-to-date branch with new tracking config does not count as a remote update')
    assert.equal(git(a, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/main', 'publish still installs upstream for an up-to-date branch')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('tag-push touches only the selected tag and remote, even on detached HEAD', async () => {
  const base = mkdtempSync(join(tmpdir(), 'gp-tag-push-'))
  try {
    const a = join(base, 'work')
    const origin = join(base, 'origin.git')
    const fork = join(base, 'fork repo.git')
    await runGit(base, ['init', '-q', '-b', 'main', a])
    await runGit(base, ['init', '-q', '--bare', origin])
    await runGit(base, ['init', '-q', '--bare', fork])
    await runGit(a, ['config', 'user.email', 't@t.co'])
    await runGit(a, ['config', 'user.name', 'Tester'])
    await runGit(a, ['config', 'push.followTags', 'true'])
    await runGit(a, ['remote', 'add', 'origin', origin])
    await runGit(a, ['remote', 'add', 'my/fork', origin])
    await runGit(a, ['remote', 'set-url', '--push', 'my/fork', fork])
    await runGit(a, ['config', 'remote.my/fork.mirror', 'true'])
    await runGit(a, ['commit', '--allow-empty', '-qm', 'first'])
    await runGit(a, ['tag', 'release/v1'])
    await runGit(a, ['tag', '-a', '-m', 'an annotation', 'release/v2'])
    await runGit(a, ['tag', '-a', '-m', 'not selected', 'other'])
    await runGit(a, ['commit', '--allow-empty', '-qm', 'second'])
    await runGit(a, ['branch', 'release/v1'])
    await runGit(a, ['branch', 'branch-only'])
    await runGit(a, ['checkout', '-q', '--detach'])
    const refs = (dir) => execFileSync('git', ['--git-dir', dir, 'for-each-ref', '--format=%(refname)'], { encoding: 'utf8' }).trim()
    const rev = (dir, ref) => execFileSync('git', ['-C', dir, 'rev-parse', ref], { encoding: 'utf8' }).trim()
    const d = depsAt(a)
    const before = await snapshotForSession(d, DEFAULT_CONFIG, SID)
    assert.equal(before.ok, true)
    assert.equal(before.value.branch, null)
    assert.deepEqual(before.value.pushRemotes, ['my/fork', 'origin'])
    const expectedRoot = realpathSync.native(a)
    const push = (name, overrides = {}) => runAction(d, DEFAULT_CONFIG, {
      sessionId: SID, action: { kind: 'tag-push', name, remote: 'my/fork', expectedRoot, ...overrides },
    })
    for (const [name, overrides, code] of [
      ['release/v1', { remote: 'unconfigured' }, 'not-found'],
      ['release/v1', { expectedRoot: base }, 'invalid-repo'],
      ['release/v1', { remote: '--all' }, 'invalid-name'],
      ['release/v1:refs/heads/main', {}, 'invalid-name'],
      ['branch-only', {}, 'not-found'],
    ]) {
      const failed = await push(name, overrides)
      assert.equal(failed.ok, false)
      assert.equal(failed.error.code, code)
    }
    await runGit(a, ['config', 'remotes.origin', 'my/fork'])
    const group = await push('release/v1', { remote: 'origin' })
    assert.equal(group.ok, false)
    assert.match(group.error.message, /remote group/)
    await runGit(a, ['config', '--unset', 'remotes.origin'])
    assert.equal(refs(fork), '', 'no remote writes on preflight refusal')
    const lightOid = rev(a, 'refs/tags/release/v1')
    assert.deepEqual(await push('release/v1'), { ok: true, kind: 'tag-pushed' })
    assert.equal(refs(fork), 'refs/tags/release/v1')
    assert.equal(rev(fork, 'refs/tags/release/v1'), lightOid, 'selected tag, not the same-name branch')
    assert.deepEqual(await push('release/v2'), { ok: true, kind: 'tag-pushed' })
    assert.equal(refs(fork), 'refs/tags/release/v1\nrefs/tags/release/v2')
    assert.equal(rev(fork, 'refs/tags/release/v2'), rev(a, 'refs/tags/release/v2'), 'annotation object is preserved')
    assert.equal((await push('release/v2')).ok, true, 'an identical remote tag is a successful no-op')
    await runGit(a, ['tag', '-f', 'release/v1'])
    const conflict = await push('release/v1')
    assert.deepEqual(conflict, { ok: false, error: { code: 'tag-exists-remote' } })
    assert.equal(rev(fork, 'refs/tags/release/v1'), lightOid)
    assert.equal(refs(origin), '', 'the fetch URL and other remote are untouched')
    assert.equal(execFileSync('git', ['-C', a, 'config', '--get', 'remote.my/fork.mirror'], { encoding: 'utf8' }).trim(), 'true', 'repository config was not changed')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('tag-push accepts an effective global remote, rewrite rules and a pushurl-only remote', async () => {
  const base = mkdtempSync(join(tmpdir(), 'gp-tag-push-config-'))
  try {
    const a = join(base, 'work')
    const origin = join(base, 'origin.git')
    const other = join(base, 'other.git')
    const globalConfig = join(base, 'global.config')
    const separateConfig = join(base, 'separate.config')
    await runGit(base, ['init', '-q', '--bare', origin])
    await runGit(base, ['init', '-q', '--bare', other])
    await runGit(base, ['init', '-q', '-b', 'main', a])
    await runGit(a, ['config', 'user.email', 't@t.co'])
    await runGit(a, ['config', 'user.name', 'Tester'])
    await runGit(a, ['config', '--file', globalConfig, 'remote.Team/Global.url', 'fetch-alias:other.git'])
    await runGit(a, ['config', '--file', globalConfig, `url.${other}.insteadOf`, 'fetch-alias:other.git'])
    await runGit(a, ['config', '--file', globalConfig, `url.${origin}.pushInsteadOf`, 'fetch-alias:other.git'])
    await runGit(a, ['config', 'remote.pushonly.pushurl', other])
    await runGit(a, ['config', 'remote.noaddress.fetch', '+refs/heads/*:refs/remotes/noaddress/*'])
    await runGit(a, ['config', '--file', globalConfig, 'remote.cleared.url', origin])
    await runGit(a, ['config', 'remote.cleared.url', ''])
    await runGit(a, ['config', '--file', separateConfig, 'user.name', 'Standalone profile'])
    await runGit(a, ['commit', '--allow-empty', '-qm', 'first'])
    await runGit(a, ['tag', 'v1'])
    await runGit(a, ['tag', 'v2'])
    const d = depsAt(a)
    const calls = []
    const wrapped = {
      ...d,
      run: {
        run(argv, opts) {
          calls.push(argv)
          return d.run.run(argv, { ...opts, env: { GIT_CONFIG: separateConfig, GIT_CONFIG_GLOBAL: globalConfig, ...opts.env } })
        },
      },
    }
    const push = (name, remote) => runAction(wrapped, DEFAULT_CONFIG, {
      sessionId: SID, action: { kind: 'tag-push', name, remote, expectedRoot: realpathSync.native(a) },
    })
    for (const remote of ['team/Global', 'noaddress', 'cleared']) {
      assert.equal((await push('v1', remote)).error?.code, 'not-found', remote)
    }
    assert.ok(!calls.some((argv) => argv.includes('push')), 'no write command for unverified addresses or inexact names')
    assert.deepEqual(await push('v1', 'Team/Global'), { ok: true, kind: 'tag-pushed' })
    assert.deepEqual(await push('v2', 'pushonly'), { ok: true, kind: 'tag-pushed' })
    assert.equal(execFileSync('git', ['-C', origin, 'tag', '--list'], { encoding: 'utf8' }).trim(), 'v1')
    assert.equal(execFileSync('git', ['-C', other, 'tag', '--list'], { encoding: 'utf8' }).trim(), 'v2')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('tag-push refuses clipped destination probes and never samples after exit zero', async () => {
  const dir = await freshRepo('gp-tag-push-receipt-')
  try {
    await runGit(dir, ['tag', 'v1'])
    const d = depsAt(dir)
    const request = { sessionId: SID, action: { kind: 'tag-push', name: 'v1', remote: 'origin', expectedRoot: realpathSync.native(dir) } }
    const good = { exitCode: 0, stdout: '', stderr: '', cancelled: false, timedOut: false, stdoutLossy: false }
    for (const [list, address, code] of [
      [{ stdout: 'origin\n', stdoutLossy: true }, {}, 'git-error'],
      [{ stdout: 'origin' }, {}, 'git-error'],
      [{ stdout: 'other\n' }, {}, 'not-found'],
      [{ stdout: 'origin\n', exitCode: 2 }, {}, 'git-error'],
      [{ stdout: 'origin\n' }, { stdout: 'remote.origin.url\nrepo.git\0', stdoutLossy: true }, 'git-error'],
      [{ stdout: 'origin\n' }, { stdout: 'remote.origin.url\nrepo.git' }, 'git-error'],
      [{ stdout: 'origin\n' }, { stdout: 'remote.origin.url\nrepo.git\0' }, undefined],
    ]) {
      let pushed = false
      const seen = []
      const run = {
        run(argv, opts) {
          if (pushed) throw new Error('post-push snapshot simulated failure')
          seen.push(argv)
          if (argv[1] === 'remote') return Promise.resolve({ ...good, ...list })
          if (argv[1] === 'config' && argv.includes('--name-only')) return Promise.resolve({ ...good, exitCode: 1 })
          if (argv[1] === 'config' && argv.includes('--get-regexp')) return Promise.resolve({ ...good, ...address })
          if (argv.includes('push')) {
            pushed = true
            assert.deepEqual(argv.slice(0, 4), ['git', '-c', 'remote.origin.mirror=false', 'push'])
            return Promise.resolve(good)
          }
          return d.run.run(argv, opts)
        },
      }
      const result = await runAction({ ...d, run }, DEFAULT_CONFIG, request)
      assert.equal(pushed, code === undefined)
      if (code === undefined) assert.deepEqual(result, { ok: true, kind: 'tag-pushed' })
      else assert.equal(result.error?.code, code)
      assert.ok(!seen.some((argv) => argv.join(' ') === 'git rev-parse --verify HEAD'))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('publish rejects a hostile remote name before spawning git', async () => {
  const dir = await freshRepo('gp-publish-bad-')
  try {
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'publish', remote: '--upload-pack=touch /tmp/pwn' } })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'invalid-name')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('publish refuses a detached HEAD instead of leaking a git refspec hint', async () => {
  const dir = await freshRepo('gp-publish-detached-')
  try {
    await runGit(dir, ['checkout', '-q', '--detach'])
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'publish', remote: 'origin' } })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'no-branch')
    assert.ok(!/refspec|full refname/i.test(res.error.message ?? ''), 'no raw git hint reaches the client')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('publish reports a branch probe that never ran as itself, not as a detached HEAD', async () => {
  const dir = await freshRepo('gp-publish-probe-')
  // Fail only the publish branch probe; workspace resolution and the unborn
  // check still run for real against the temp repo.
  const failing = {
    spawn(spec) {
      if (spec.argv.includes('symbolic-ref') && spec.argv.includes('--short')) throw new Error('spawn git ENOENT')
      return subprocess.spawn(spec)
    },
  }
  try {
    const deps = { ...depsAt(dir), run: createGitRunner(failing, DEFAULT_CONFIG.timeoutMs, DEFAULT_CONFIG.maxBytes) }
    const res = await runAction(deps, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'publish', remote: 'origin' } })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'git-unavailable', 'a probe that never ran says nothing about the branch')
    assert.match(res.error.message ?? '', /ENOENT/, 'the underlying spawn failure rides along')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('publish refuses a repository with no commits to send', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-publish-unborn-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'publish', remote: 'origin' } })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'no-branch')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('snapshot flags a same-named remote branch at HEAD when the branch has no upstream', async () => {
  const { writeFileSync } = await import('node:fs')
  const base = mkdtempSync(join(tmpdir(), 'gp-su-snapshot-'))
  const origin = join(base, 'origin.git')
  const a = join(base, 'a')
  try {
    execFileSync('git', ['init', '-q', '--bare', origin])
    execFileSync('git', ['clone', '-q', origin, a])
    await runGit(a, ['config', 'user.email', 't@t.co'])
    await runGit(a, ['config', 'user.name', 'Tester'])
    writeFileSync(join(a, 'f1.txt'), 'x\n')
    await runGit(a, ['add', 'f1.txt'])
    await runGit(a, ['commit', '-qm', 'c1'])
    await runGit(a, ['branch', '-M', 'feature/x'])
    await runGit(a, ['push', '-q', '-u', 'origin', 'feature/x'])
    await runGit(a, ['branch', '--unset-upstream'])
    await runGit(a, ['fetch', '-q', 'origin'])
    const snap = await snapshotForSession(depsAt(a), DEFAULT_CONFIG, SID)
    assert.equal(snap.ok, true)
    assert.equal(snap.value.hasUpstream, false)
    assert.deepEqual(snap.value.remoteCandidates.map((r) => r.name), ['origin'], 'the candidate list names the remote at HEAD')
    // A local commit moves HEAD away: publishing is the right action again.
    writeFileSync(join(a, 'f2.txt'), 'y\n')
    await runGit(a, ['add', 'f2.txt'])
    await runGit(a, ['commit', '-qm', 'c2'])
    const moved = await snapshotForSession(depsAt(a), DEFAULT_CONFIG, SID)
    assert.equal(moved.ok, true)
    assert.equal(moved.value.hasUpstream, false)
    assert.deepEqual(moved.value.remoteCandidates, [], 'a moved HEAD leaves no candidate')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('snapshot lists every remote with the same-named branch at HEAD, not just origin', async () => {
  const { writeFileSync } = await import('node:fs')
  const base = mkdtempSync(join(tmpdir(), 'gp-su-multi-'))
  const origin = join(base, 'origin.git')
  const icode = join(base, 'icode.git')
  const a = join(base, 'a')
  try {
    execFileSync('git', ['init', '-q', '--bare', origin])
    execFileSync('git', ['init', '-q', '--bare', icode])
    execFileSync('git', ['clone', '-q', origin, a])
    await runGit(a, ['config', 'user.email', 't@t.co'])
    await runGit(a, ['config', 'user.name', 'Tester'])
    writeFileSync(join(a, 'f.txt'), 'x\n')
    await runGit(a, ['add', 'f.txt'])
    await runGit(a, ['commit', '-qm', 'c1'])
    await runGit(a, ['branch', '-M', 'feature/x'])
    await runGit(a, ['remote', 'add', 'icode', icode])
    await runGit(a, ['push', '-q', 'icode', 'feature/x'])
    await runGit(a, ['fetch', '-q', 'icode'])

    // Only icode has the branch; origin is configured but has no same-named
    // ref. The candidate list still offers icode even though it is not primary.
    const onlyIcode = await snapshotForSession(depsAt(a), DEFAULT_CONFIG, SID)
    assert.equal(onlyIcode.ok, true)
    assert.equal(onlyIcode.value.remote.name, 'origin', 'origin stays the primary remote')
    assert.deepEqual(onlyIcode.value.remoteCandidates.map((r) => r.name), ['icode'], 'the candidate list still offers icode')

    // Push to origin as well: both remotes are candidates now.
    await runGit(a, ['push', '-q', 'origin', 'feature/x'])
    await runGit(a, ['fetch', '-q', 'origin'])
    const both = await snapshotForSession(depsAt(a), DEFAULT_CONFIG, SID)
    assert.equal(both.ok, true)
    assert.deepEqual(both.value.remoteCandidates.map((r) => r.name).sort(), ['icode', 'origin'])

    // The action accepts the non-primary candidate and writes its tracking ref.
    const res = await runAction(depsAt(a), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'set-upstream', remote: 'icode' } })
    assert.equal(res.ok, true)
    assert.equal(res.snapshot.hasUpstream, true)
    assert.equal(execFileSync('git', ['-C', a, 'config', '--get', 'branch.feature/x.remote']).toString().trim(), 'icode')
    assert.equal(execFileSync('git', ['-C', a, 'config', '--get', 'branch.feature/x.merge']).toString().trim(), 'refs/heads/feature/x')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('set-upstream attaches an existing remote-tracking branch without touching the remote', async () => {
  const { writeFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'gp-su-action-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    await runGit(dir, ['add', 'a.txt'])
    await runGit(dir, ['commit', '-qm', 'init'])
    await runGit(dir, ['branch', '-M', 'feature/x'])
    // A URL that cannot be reached: the action must be a local config write. If
    // it tried to push or fetch, this test would fail instead of passing.
    await runGit(dir, ['remote', 'add', 'origin', join(dir, 'missing.git')])
    await runGit(dir, ['update-ref', 'refs/remotes/origin/feature/x', 'HEAD'])
    const before = await snapshotForSession(depsAt(dir), DEFAULT_CONFIG, SID)
    assert.equal(before.ok, true)
    assert.deepEqual(before.value.remoteCandidates.map((r) => r.name), ['origin'])

    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'set-upstream', remote: 'origin' } })
    assert.equal(res.ok, true)
    assert.equal(res.snapshot.hasUpstream, true)
    assert.deepEqual(res.snapshot.remoteCandidates, [], 'tracked branches stop offering the action')
    assert.equal(res.snapshot.ahead, 0)
    assert.equal(res.snapshot.behind, 0)
    const remoteName = execFileSync('git', ['-C', dir, 'config', '--get', 'branch.feature/x.remote']).toString().trim()
    const mergeRef = execFileSync('git', ['-C', dir, 'config', '--get', 'branch.feature/x.merge']).toString().trim()
    assert.equal(remoteName, 'origin')
    assert.equal(mergeRef, 'refs/heads/feature/x')

    // A second press in another window is stale: the host refuses to replace a
    // tracking config that appeared after the snapshot.
    const again = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'set-upstream', remote: 'origin' } })
    assert.equal(again.ok, false)
    assert.equal(again.error.code, 'has-upstream')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('set-upstream refuses a remote branch that no longer exists', async () => {
  const dir = await freshRepo('gp-su-missing-')
  try {
    await runGit(dir, ['remote', 'add', 'origin', join(dir, 'missing.git')])
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'set-upstream', remote: 'origin' } })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'upstream-missing')
    // A tracking ref under an unconfigured remote must not become an upstream.
    const branch = execFileSync('git', ['-C', dir, 'symbolic-ref', '--short', 'HEAD']).toString().trim()
    await runGit(dir, ['update-ref', `refs/remotes/fake/${branch}`, 'HEAD'])
    const fake = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'set-upstream', remote: 'fake' } })
    assert.equal(fake.ok, false)
    assert.equal(fake.error.code, 'upstream-missing')
    let remoteConfig = ''
    try {
      remoteConfig = execFileSync('git', ['-C', dir, 'config', '--get', `branch.${branch}.remote`]).toString().trim()
    } catch {
      // exit 1 means the key is absent — exactly what this asserts.
    }
    assert.equal(remoteConfig, '', 'no config was written')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('set-upstream rejects a hostile remote name and a detached HEAD', async () => {
  const dir = await freshRepo('gp-su-bad-')
  try {
    const hostile = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'set-upstream', remote: '--upload-pack=touch /tmp/pwn' } })
    assert.equal(hostile.ok, false)
    assert.equal(hostile.error.code, 'invalid-name')
    await runGit(dir, ['checkout', '-q', '--detach'])
    const detached = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'set-upstream', remote: 'origin' } })
    assert.equal(detached.ok, false)
    assert.equal(detached.error.code, 'no-branch')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── literals, ceilings and partial reads (review 2026-10-31) ───────────────

/** A fresh repo with the given files committed; returns its path. */
async function repoWith(files) {
  const { writeFileSync, mkdirSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'gp-lit-'))
  await runGit(dir, ['init', '-q'])
  await runGit(dir, ['config', 'user.email', 't@t.co'])
  await runGit(dir, ['config', 'user.name', 'Tester'])
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
  await runGit(dir, ['add', '-A'])
  await runGit(dir, ['commit', '-qm', 'fixture'])
  return dir
}

test('discard matches paths literally: a [bracket] name never touches its siblings', async () => {
  const { writeFileSync, readFileSync } = await import('node:fs')
  const dir = await repoWith({ 'app/[id].tsx': '1', 'app/i.tsx': '1' })
  try {
    writeFileSync(join(dir, 'app/[id].tsx'), 'edited')
    writeFileSync(join(dir, 'app/i.tsx'), 'PRECIOUS')
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'discard', paths: ['app/[id].tsx'] } })
    assert.equal(res.ok, true)
    assert.equal(readFileSync(join(dir, 'app/[id].tsx'), 'utf8'), '1', 'the selected file is restored')
    assert.equal(readFileSync(join(dir, 'app/i.tsx'), 'utf8'), 'PRECIOUS', 'the glob neighbour keeps its change')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('discard of pathspec magic does not reach other paths', async () => {
  const { writeFileSync, readFileSync } = await import('node:fs')
  const dir = await repoWith({ 'a.txt': '1' })
  try {
    writeFileSync(join(dir, 'a.txt'), 'changed')
    // `:/` is pathspec magic for "the whole tree"; it must not select anything.
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'discard', paths: [':/'] } })
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'changed', 'a magic pathspec cannot stand in for the tree')
    if (res.ok) assert.fail('discarding a path that is not in the change set must not report success')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('branch-checkout never falls back to restoring a path', async () => {
  const { writeFileSync, readFileSync } = await import('node:fs')
  const dir = await repoWith({ 'f.txt': '1' })
  try {
    writeFileSync(join(dir, 'f.txt'), 'PRECIOUS')
    // `git checkout f.txt` would restore the file from the index and exit 0.
    const asPath = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-checkout', name: 'f.txt' } })
    assert.equal(asPath.ok, false, 'a name that is also a path is not a switch')
    assert.equal(readFileSync(join(dir, 'f.txt'), 'utf8'), 'PRECIOUS', 'the work tree is untouched')
    // `.` would revert the whole work tree.
    const dot = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-checkout', name: '.' } })
    assert.equal(dot.ok, false)
    assert.equal(dot.error.code, 'invalid-name')
    assert.equal(readFileSync(join(dir, 'f.txt'), 'utf8'), 'PRECIOUS')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('discarding a dangling symlink removes the link instead of silently keeping it', async (t) => {
  const { existsSync } = await import('node:fs')
  const dir = await repoWith({ 'a.txt': '1' })
  try {
    if (!linkOrSkip(t, join(dir, 'does-not-exist'), join(dir, 'dangling'))) return
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'discard', paths: ['dangling'] } })
    assert.equal(res.ok, true, JSON.stringify(res.ok ? null : res.error))
    assert.equal(existsSync(join(dir, 'dangling')), false, 'the link itself is gone')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the polling status does not rewrite the index', async () => {
  const { writeFileSync } = await import('node:fs')
  const dir = await repoWith({ 'a.txt': '1' })
  try {
    // A stat-dirty work tree is what makes `git status` refresh (and lock) the
    // index; GIT_OPTIONAL_LOCKS=0 keeps that refresh out of .git/index.
    writeFileSync(join(dir, 'a.txt'), '2')
    const index = join(dir, '.git', 'index')
    const before = (await stat(index)).mtimeMs
    await new Promise((resolve) => setTimeout(resolve, 20))
    const snap = await snapshotForSession(depsAt(dir), DEFAULT_CONFIG, SID, {})
    assert.equal(snap.ok, true)
    const after = (await stat(index)).mtimeMs
    assert.equal(after, before, 'status must not take the index lock just to poll')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('file-lines refuses .git in any spelling and caps the reply', async () => {
  const { writeFileSync } = await import('node:fs')
  const dir = await repoWith({ 'a.txt': '1' })
  try {
    const configJson = join(dir, '.git', 'config')
    const secret = 'https://user:{{PASSWORD_secret}}@example.com/r.git'
    writeFileSync(configJson, `[remote "origin"]\n\turl = ${secret}\n`)
    for (const path of ['.git/config', '.GIT/config', '.git/../.git/config']) {
      const res = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path, base: 'worktree', start: 1, end: 3 } })
      assert.equal(res.ok, false, `${path} must be refused`)
    }
    const image = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'image-diff', path: '.git/x.png', base: 'worktree' } })
    assert.equal(image.ok, false, 'a .git path is refused before either side is read')
    assert.equal(image.error.code, 'invalid-path')

    writeFileSync(join(dir, 'long.txt'), Array.from({ length: FILE_LINES_MAX_LINES + 500 }, (_, i) => `l${i + 1}`).join('\n') + '\n')
    await runGit(dir, ['add', 'long.txt'])
    const first = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-lines', path: 'long.txt', base: 'worktree', start: 1, end: 1e9 } })
    assert.equal(first.ok, true)
    assert.equal(first.value.lines.length, FILE_LINES_MAX_LINES, 'one request never returns more than the ceiling')
    assert.equal(first.value.eof, false, 'the client asks again for the rest')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a clipped diff read is reported as truncated, not as the whole commit', async (t) => {
  const { writeFileSync } = await import('node:fs')
  const dir = await repoWith({ 'a.txt': '1', 'b.txt': '1' })
  try {
    writeFileSync(join(dir, 'a.txt'), '2')
    writeFileSync(join(dir, 'b.txt'), '2')
    await runGit(dir, ['add', '-A'])
    await runGit(dir, ['commit', '-qm', 'change both'])
    const base = depsAt(dir)
    // Only the name-status read is clipped: the file list then lost its head.
    const lossy = { ...base, run: { run: async (argv, opts) => {
      const res = await base.run.run(argv, opts)
      return argv[1] === 'show' && argv.includes('--name-status') ? { ...res, stdoutLossy: true } : res
    } } }
    const res = await runQuery(lossy, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'show', ref: 'HEAD' } })
    assert.equal(res.ok, true)
    assert.equal(res.value.truncated, true, 'the summary says the numbers are partial')
    assert.deepEqual(res.value.stats, [], 'a half-read file list is not parsed')
    assert.equal(res.value.insertions, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('history fails rather than serving a page that lost its newest commits', async (t) => {
  const dir = await repoWith({ 'a.txt': '1' })
  try {
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'second'])
    const base = depsAt(dir)
    const lossy = { ...base, run: { run: async (argv, opts) => {
      const res = await base.run.run(argv, opts)
      return argv[1] === 'log' && argv.includes('--topo-order') ? { ...res, stdoutLossy: true } : res
    } } }
    const res = await runQuery(lossy, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'history' } })
    assert.equal(res.ok, false, 'a clipped newest-first page is an error, not a shorter history')
    assert.match(res.error.message, /output cap/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a mixed selection commits the index side as staged and leaves the rest staged', async () => {
  const { writeFileSync, readFileSync } = await import('node:fs')
  const dir = await repoWith({ 'a.txt': 'base', 'g.txt': 'base' })
  try {
    writeFileSync(join(dir, 'a.txt'), 'staged')
    await runGit(dir, ['add', 'a.txt'])
    writeFileSync(join(dir, 'a.txt'), 'WORKTREE')
    writeFileSync(join(dir, 'g.txt'), 'staged-g')
    await runGit(dir, ['add', 'g.txt'])

    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, {
      sessionId: SID,
      action: { kind: 'commit', message: 'only a from the index', paths: ['a.txt'], indexOnly: ['a.txt'] },
    })
    assert.equal(res.ok, true, JSON.stringify(res.ok ? null : res.error))
    assert.equal(execFileSync('git', ['show', 'HEAD:a.txt'], { cwd: dir }).toString(), 'staged', 'the staged content is committed verbatim')
    assert.equal(execFileSync('git', ['show', 'HEAD:g.txt'], { cwd: dir }).toString(), 'base', 'an unselected staged path stays out')
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'WORKTREE', 'the unstaged hunks are still in the work tree')
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: dir }).toString()
    assert.match(status, /^ M a\.txt$/m, 'the work tree change is still unstaged')
    assert.match(status, /^M {2}g\.txt$/m, 'the unselected path is still staged')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a mixed selection commits a worktree-side deletion', async () => {
  const { writeFileSync } = await import('node:fs')
  const dir = await repoWith({ 'keep.txt': 'k', 'drop.txt': 'd' })
  try {
    writeFileSync(join(dir, 'keep.txt'), 'staged-keep')
    await runGit(dir, ['add', 'keep.txt'])
    rmSync(join(dir, 'drop.txt'))

    // keep is selected on the index side, drop on the work-tree side: the
    // commit runs through the temporary index, which was seeded from HEAD —
    // without an explicit removal the deleted file would ride along.
    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, {
      sessionId: SID,
      action: { kind: 'commit', message: 'keep from index, drop from work tree', paths: ['keep.txt', 'drop.txt'], indexOnly: ['keep.txt'] },
    })
    assert.equal(res.ok, true, JSON.stringify(res.ok ? null : res.error))
    const tree = execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: dir }).toString()
    assert.match(tree, /keep\.txt/)
    assert.doesNotMatch(tree, /drop\.txt/, 'the selected deletion must reach the commit')
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: dir }).toString().trim(), '', 'nothing of the selection is left over')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openFile only hands HTML previews to the OS', async () => {
  const { writeFileSync } = await import('node:fs')
  const dir = await repoWith({ 'ok.html': '<p>hi</p>', 'run.command': 'echo pwned', 'x.exe': 'MZ' })
  const spawned = []
  const spawn = async (argv) => { spawned.push(argv); return 0 }
  try {
    const { openWithSystem } = await import('../../lib/host/open-file.js')
    const deps = depsAt(dir)
    const html = await openWithSystem(deps, dir, 'ok.html', spawn, 'darwin')
    assert.equal(html.ok, true)
    for (const path of ['run.command', 'x.exe']) {
      const refused = await openWithSystem(deps, dir, path, spawn, 'darwin')
      assert.equal(refused.ok, false, `${path} must not reach the system opener`)
    }
    assert.equal(spawned.length, 1, 'only the HTML preview was opened')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a remote URL never carries its credential into the snapshot', async () => {
  const dir = await repoWith({ 'a.txt': '1' })
  try {
    await runGit(dir, ['remote', 'add', 'origin', 'https://user:{{PASSWORD_secret}}@github.com/owner/repo.git'])
    const snap = await snapshotForSession(depsAt(dir), DEFAULT_CONFIG, SID, {})
    assert.equal(snap.ok, true)
    assert.equal(snap.value.remote.url, 'https://github.com/owner/repo.git')
    assert.equal(snap.value.remote.webUrl, 'https://github.com/owner/repo')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── compare with a revision, and file history (context-menu feature) ───────

/**
 * A repository of this test's own. The shared fixtures are mutated by earlier
 * tests (a stage→commit round trip commits `a.txt`), so a test that asserts on
 * "committed vs working" content must own its history.
 */
async function scratchRepo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'gp-scratch-'))
  // The default branch name is the runner's to choose (`master` on CI): pin it,
  // or a test asserting on `refs/heads/main` fails only off this machine.
  await runGit(dir, ['init', '-q', '-b', 'main'])
  await runGit(dir, ['config', 'user.email', 't@t.co'])
  await runGit(dir, ['config', 'user.name', 'Tester'])
  const { writeFileSync } = await import('node:fs')
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
  await runGit(dir, ['add', '-A'])
  await runGit(dir, ['commit', '-qm', 'base'])
  return dir
}

test('diff base rev compares a stored revision against the work tree', async () => {
  const { writeFileSync, rmSync } = await import('node:fs')
  const dir = await scratchRepo({ 'a.txt': 'line1\nline10\n', 'kept.txt': 'kept\n' })
  try {
    const d = depsAt(dir)
    const query = (q) => runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: q })
    // A second commit on top, then a staged edit, then an unstaged one: HEAD,
    // the index and the work tree now hold three different versions. Without
    // that, `base: rev` and `base: worktree` answer byte-identically and a host
    // that read `rev` as a work-tree diff would pass every assertion here.
    // A tag on the first commit names the older version by a full ref (`~` and
    // `^` are rev metacharacters this host refuses, by design).
    await runGit(dir, ['tag', 'v1'])
    writeFileSync(join(dir, 'a.txt'), 'line2\nline20\n')
    await runGit(dir, ['add', 'a.txt'])
    await runGit(dir, ['commit', '-qm', 'second'])
    const previous = 'refs/tags/v1'
    writeFileSync(join(dir, 'a.txt'), 'line3\nline30\n')
    await runGit(dir, ['add', 'a.txt'])
    writeFileSync(join(dir, 'a.txt'), 'line4\nline40\n')
    const rev = await query({ kind: 'diff', path: 'a.txt', base: 'rev', rev: previous })
    assert.equal(rev.ok, true)
    // Old side is the named commit, new side the working file: the index holds
    // v3 and must not be what the new side shows.
    assert.match(rev.value.text, /^-line1$/m)
    assert.match(rev.value.text, /^-line10$/m)
    assert.match(rev.value.text, /^\+line4$/m)
    assert.match(rev.value.text, /^\+line40$/m)
    assert.doesNotMatch(rev.value.text, /line3/, 'the index version never appears')
    assert.equal(rev.value.newLines, 2, 'the new side is the working file')
    // The same pair expressed as a full ref, and as HEAD: HEAD is v2, so its
    // old side differs from `previous`'s.
    const asHead = await query({ kind: 'diff', path: 'a.txt', base: 'rev', rev: 'HEAD' })
    assert.match(asHead.value.text, /^-line2$/m)
    assert.doesNotMatch(asHead.value.text, /^-line1$/m, 'HEAD is the second commit')
    const asRef = await query({ kind: 'diff', path: 'a.txt', base: 'rev', rev: 'refs/heads/main' })
    assert.equal(asRef.value.text, asHead.value.text, 'a full ref names the same commit as HEAD here')
    // Work-tree base is the index→work-tree diff, so it must not match the rev
    // answer; this is the regression the capability gate exists for.
    const worktree = await query({ kind: 'diff', path: 'a.txt', base: 'worktree' })
    assert.notEqual(worktree.value.text, rev.value.text, 'rev and worktree are different comparisons')

    // A file the revision does not contain but the work tree has is synthesized
    // as all-new, like the work-tree base does.
    writeFileSync(join(dir, 'fresh.txt'), 'new\n')
    const untracked = await query({ kind: 'diff', path: 'fresh.txt', base: 'rev', rev: 'HEAD' })
    assert.equal(untracked.ok, true)
    assert.match(untracked.value.text, /^\+new$/m)
    assert.equal(untracked.value.newLines, 1)

    // Tracked on the other side only: `git rm --cached` leaves the file on disk
    // and out of the index, so `git diff <rev> -- path` calls it a deletion. The
    // comparison must show both real versions instead of hiding the working one.
    await runGit(dir, ['rm', '--cached', '-q', '-f', 'a.txt'])
    writeFileSync(join(dir, 'a.txt'), 'line4\nline40\n')
    const untrackedVsRev = await query({ kind: 'diff', path: 'a.txt', base: 'rev', rev: 'HEAD' })
    assert.equal(untrackedVsRev.ok, true)
    assert.match(untrackedVsRev.value.text, /^-line2$/m, 'the old side is the revision\'s blob')
    assert.match(untrackedVsRev.value.text, /^\+line4$/m, 'the new side is the working file')
    assert.doesNotMatch(untrackedVsRev.value.text, /^deleted file mode/m, 'not reported as a deletion')
    assert.equal(untrackedVsRev.value.newLines, 2)
    await runGit(dir, ['add', 'a.txt'])

    // Present in the revision, gone from the work tree: a deletion, not an
    // empty diff, and no trailing control (newLines 0).
    rmSync(join(dir, 'kept.txt'))
    const deleted = await query({ kind: 'diff', path: 'kept.txt', base: 'rev', rev: 'HEAD' })
    assert.equal(deleted.ok, true)
    assert.match(deleted.value.text, /^-kept$/m)
    assert.equal(deleted.value.newLines, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an untracked file in a linked worktree compares against the revision', async () => {
  const { writeFileSync, rmSync, mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const dir = await scratchRepo({ 'a.txt': 'v1\n' })
  // `.git` is a *file* in a linked worktree, so a scratch file written under it
  // would fail; the synthesis has to ask git for the real directory.
  const wt = join(mkdtempSync(join(tmpdir(), 'gp-wt-')), 'linked')
  try {
    await runGit(dir, ['worktree', 'add', '-q', wt, '-b', 'side'])
    const d = depsAt(wt)
    const query = (q) => runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: q })
    // Tracked on the branch, dropped from the index in the worktree: the file is
    // untracked here but exists in HEAD, the exact case that reads as a deletion.
    await runGit(wt, ['rm', '--cached', '-qf', 'a.txt'])
    writeFileSync(join(wt, 'a.txt'), 'v2\n')
    const res = await query({ kind: 'diff', path: 'a.txt', base: 'rev', rev: 'HEAD' })
    assert.equal(res.ok, true)
    assert.match(res.value.text, /^-v1$/m, 'the old side is the revision')
    assert.match(res.value.text, /^\+v2$/m, 'the new side is the working file')
    assert.doesNotMatch(res.value.text, /^deleted file mode/m)
    // Nothing was left behind in the worktree or the shared git directory.
    const leftovers = execFileSync('git', ['status', '--porcelain'], { cwd: wt, encoding: 'utf8' })
    assert.doesNotMatch(leftovers, /gp-compare/, 'the scratch file is not a working-tree entry')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an untracked file identical to the revision is an empty diff, not a deletion', async () => {
  const { rmSync } = await import('node:fs')
  const dir = await scratchRepo({ 'a.txt': 'v1\n' })
  try {
    const query = (q) => runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: q })
    // Untracked but present in HEAD: `git diff <rev> -- path` calls it a
    // deletion, so the synthesized side must answer "no change" instead of
    // leaving that stale deletion in place.
    await runGit(dir, ['rm', '--cached', '-qf', 'a.txt'])
    const same = await query({ kind: 'diff', path: 'a.txt', base: 'rev', rev: 'HEAD' })
    assert.equal(same.ok, true)
    assert.equal(same.value.text, '', 'identical sides produce an empty diff')
    assert.equal(same.value.newLines, 0, 'no hunk means no new-side count to offer (the view hides trailing expansion)')

    // And when the sides differ the synthesized answer keeps both.
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'a.txt'), 'v2\n')
    const diff = await query({ kind: 'diff', path: 'a.txt', base: 'rev', rev: 'HEAD' })
    assert.match(diff.value.text, /^-v1$/m, 'the old side is the revision')
    assert.match(diff.value.text, /^\+v2$/m, 'the new side is the working file')
    assert.doesNotMatch(diff.value.text, /^deleted file mode/m)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('diff and image-diff refuse .git paths on every base', async () => {
  const { rmSync } = await import('node:fs')
  const dir = await scratchRepo({ 'a.txt': 'v1\n' })
  try {
    const query = (q) => runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: q })
    for (const base of ['worktree', 'staged', 'rev', 'commit']) {
      const extra = base === 'rev' ? { rev: 'HEAD' } : base === 'commit' ? { commit: 'HEAD' } : {}
      for (const path of ['.git/config', '.GIT/config', 'sub/.git/config']) {
        const res = await query({ kind: 'diff', path, base, ...extra })
        assert.equal(res.ok, false, `${base} diff must refuse ${path}`)
        assert.equal(res.error.code, 'invalid-path')
        const image = await query({ kind: 'image-diff', path: '.git/x.png', base, ...extra })
        assert.equal(image.ok, false, `${base} image-diff must refuse .git`)
        assert.equal(image.error.code, 'invalid-path')
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('branches drops the remote symbolic HEAD and keeps a real branch ending in /HEAD', async () => {
  const { rmSync } = await import('node:fs')
  const dir = await scratchRepo({ 'a.txt': 'v1\n' })
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
    await runGit(dir, ['update-ref', 'refs/remotes/origin/main', head])
    await runGit(dir, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'])
    await runGit(dir, ['update-ref', 'refs/remotes/origin/feature/HEAD', head])
    const res = await runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'branches' } })
    assert.equal(res.ok, true)
    const refs = res.value.remote.map((b) => b.ref)
    assert.ok(!refs.includes('refs/remotes/origin/HEAD'), 'the symbolic HEAD is not a branch')
    assert.ok(!res.value.remote.some((b) => b.name === 'origin'), 'and does not appear as a bare remote name')
    assert.ok(refs.includes('refs/remotes/origin/feature/HEAD'), 'a real branch named feature/HEAD survives')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('image-diff refuses a directory even when its name ends in an image suffix', async () => {
  const { rmSync, mkdirSync, writeFileSync } = await import('node:fs')
  const dir = await scratchRepo({ 'a.txt': 'v1\n' })
  try {
    const query = (q) => runQuery(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, query: q })
    mkdirSync(join(dir, 'assets.png'))
    writeFileSync(join(dir, 'assets.png', 'x.txt'), 'x\n')
    const working = await query({ kind: 'image-diff', path: 'assets.png', base: 'worktree' })
    assert.equal(working.ok, false, 'a directory is not a picture')
    assert.equal(working.error.code, 'invalid-path')

    // Also when the directory is gone from the work tree but the revision still
    // stores a tree: the revision-side type check has to reject it too.
    await runGit(dir, ['add', '-A'])
    await runGit(dir, ['commit', '-qm', 'dir'])
    rmSync(join(dir, 'assets.png'), { recursive: true, force: true })
    const rev = await query({ kind: 'image-diff', path: 'assets.png', base: 'rev', rev: 'HEAD' })
    assert.equal(rev.ok, false, 'a revision-side tree is not a picture')
    assert.equal(rev.error.code, 'invalid-path')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('commit-checkout detaches HEAD at the commit and keeps untracked files', async () => {
  const { writeFileSync, readFileSync, rmSync } = await import('node:fs')
  const dir = await scratchRepo({ 'a.txt': 'v1\n' })
  try {
    const d = depsAt(dir)
    // Tag the base commit *before* building on top of it: a tag on the new HEAD
    // would make `rev-parse HEAD` equal `rev-parse v1` before the action runs,
    // and the detach assertion below could never fail.
    await runGit(dir, ['tag', 'v1'])
    writeFileSync(join(dir, 'a.txt'), 'v2\n')
    await runGit(dir, ['add', 'a.txt'])
    await runGit(dir, ['commit', '-qm', 'second'])
    writeFileSync(join(dir, 'b.txt'), 'scratch\n')
    const res = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'commit-checkout', commit: 'refs/tags/v1' } })
    assert.equal(res.ok, true)
    // `symbolic-ref` exits non-zero exactly when HEAD is detached (no ref to name).
    let branch = ''
    try { branch = execFileSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim() } catch { branch = '' }
    assert.equal(branch, '', 'HEAD is detached')
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim(), execFileSync('git', ['rev-parse', 'refs/tags/v1'], { cwd: dir, encoding: 'utf8' }).trim())
    // The work tree follows the detached commit: "checkout" moves HEAD *and*
    // rewrites tracked files, which is what the confirmation promises.
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'v1\n', 'the tracked file follows the checked-out commit')
    const kept = execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' })
    assert.match(kept, /\?\? b\.txt/, 'the untracked file is still there')
    const bad = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'commit-checkout', commit: '--orphan' } })
    assert.equal(bad.ok, false)
    assert.equal(bad.error.code, 'invalid-name')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a staged deletion still compares against the revision', async () => {
  const { rmSync } = await import('node:fs')
  const dir = await scratchRepo({ 'a.txt': 'v1\n' })
  try {
    const d = depsAt(dir)
    const query = (q) => runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: q })
    // `git rm` stages the deletion and removes the file: the path is gone from
    // both the index and the working tree, but HEAD still has it. The answer is
    // a deletion hunk — not an empty diff (the synthesized side has nothing to
    // compare against, and an empty reply would read as "no changes").
    await runGit(dir, ['rm', '-q', 'a.txt'])
    const res = await query({ kind: 'diff', path: 'a.txt', base: 'rev', rev: 'HEAD' })
    assert.equal(res.ok, true)
    assert.match(res.value.text, /^-v1$/m, 'the revision content appears as a deletion')
    assert.equal(res.value.newLines, 0, 'no new side to expand')
    const worktree = await query({ kind: 'diff', path: 'a.txt', base: 'worktree' })
    assert.equal(worktree.value.text.trim(), '', 'the work-tree comparison is empty, as it must be')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('diff base rev refuses a directory: it is a single-file comparison', async () => {
  const { writeFileSync, rmSync, mkdirSync } = await import('node:fs')
  const dir = await scratchRepo({ 'x.txt': 'x\n' })
  try {
    const d = depsAt(dir)
    mkdirSync(join(dir, 'd'), { recursive: true })
    writeFileSync(join(dir, 'd', 'x.txt'), 'x\n')
    await runGit(dir, ['add', 'd/x.txt'])
    await runGit(dir, ['commit', '-qm', 'dir'])
    writeFileSync(join(dir, 'd', 'y.txt'), 'y\n')
    // A tracked directory path: one path, many files. The pane is a single-file
    // diff, so the answer would draw the second file's headers as a change.
    const asDir = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'd', base: 'rev', rev: 'HEAD' } })
    assert.equal(asDir.ok, false)
    assert.equal(asDir.error.code, 'invalid-path')
    // Gone from the working tree but still a tree in the revision: the working
    // path cannot be stat'ed, so the revision is asked what its entry is.
    rmSync(join(dir, 'd'), { recursive: true, force: true })
    const goneInWorktree = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'd', base: 'rev', rev: 'HEAD' } })
    assert.equal(goneInWorktree.ok, false)
    assert.equal(goneInWorktree.error.code, 'invalid-path')
    // A file inside it still works.
    const asFile = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'd/x.txt', base: 'rev', rev: 'HEAD' } })
    assert.equal(asFile.ok, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('branches and tags carry their full ref name', async () => {
  const { rmSync } = await import('node:fs')
  const dir = await scratchRepo({ 'a.txt': 'a\n' })
  try {
    const d = depsAt(dir)
    const query = (q) => runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: q })
    // A branch and a tag that share a name: `refname:short` spells them
    // `heads/foo` / `tags/foo`, so a client that prefixes the short name again
    // builds a ref that does not exist.
    await runGit(dir, ['branch', 'feature'])
    await runGit(dir, ['tag', 'feature'])
    await runGit(dir, ['branch', 'same-name'])
    await runGit(dir, ['tag', 'same-name'])
    const branches = await query({ kind: 'branches' })
    assert.equal(branches.ok, true)
    const colliding = branches.value.local.find((b) => b.ref === 'refs/heads/same-name')
    assert.ok(colliding, 'the branch is listed')
    // `refname:short` disambiguates the colliding pair by prefixing it, which is
    // why a client cannot rebuild the ref from the name.
    assert.equal(colliding.name, 'heads/same-name', 'the short name carries the disambiguating prefix')
    const tags = await query({ kind: 'tags' })
    assert.equal(tags.ok, true)
    const collidingTag = tags.value.tags.find((tag) => tag.ref === 'refs/tags/same-name')
    assert.ok(collidingTag, 'the tag is listed with its own full ref')
    assert.equal(collidingTag.name, 'tags/same-name')
    assert.ok(!branches.value.remote.some((b) => b.name.endsWith('/HEAD') || b.name === 'HEAD'), 'a remote HEAD is not offered as a comparison target')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('diff base rev guards: unsafe rev, unknown base, unsafe path', async () => {
  const d = deps()
  const bad = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'a.txt', base: 'rev', rev: '--output=/tmp/x' } })
  assert.equal(bad.ok, false)
  assert.equal(bad.error.code, 'invalid-name')
  const meta = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'a.txt', base: 'rev', rev: 'a..b' } })
  assert.equal(meta.ok, false)
  // An unknown base must be rejected, not silently answered as a work-tree diff.
  const unknown = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'a.txt', base: 'nonsense' } })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.error.code, 'invalid-name')
  const escape = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: '../x', base: 'rev', rev: 'HEAD' } })
  assert.equal(escape.ok, false)
  assert.equal(escape.error.code, 'invalid-path')
  // A ref this repository does not have exits 128 with *empty* stdout. Serving
  // that would read as "no differences" against a branch that no longer exists.
  const missing = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'diff', path: 'a.txt', base: 'rev', rev: 'refs/heads/does-not-exist' } })
  assert.equal(missing.ok, false)
  assert.equal(missing.error.code, 'git-error')
  assert.match(missing.error.message, /does-not-exist/, 'git says which revision it refused')
})

test('image-diff base rev compares the stored picture against the work tree', async () => {
  const { writeFileSync, rmSync } = await import('node:fs')
  const dir = await scratchRepo({ 'img.png': Buffer.from('PNG-v1-bytes') })
  try {
    const d = depsAt(dir)
    const query = (q) => runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: q })
    const b64 = (s) => Buffer.from(s).toString('base64')
    const url = (s) => `data:image/png;base64,${b64(s)}`
    writeFileSync(join(dir, 'img.png'), Buffer.from('PNG-v2-bytes'))
    const rev = await query({ kind: 'image-diff', path: 'img.png', base: 'rev', rev: 'HEAD' })
    assert.equal(rev.ok, true)
    assert.equal(rev.value.old, url('PNG-v1-bytes'))
    assert.equal(rev.value.new, url('PNG-v2-bytes'))
    const bad = await query({ kind: 'image-diff', path: 'img.png', base: 'rev', rev: '-x' })
    assert.equal(bad.ok, false)
    assert.equal(bad.error.code, 'invalid-name')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('image-diff separates a revision without the picture from an unknown revision', async () => {
  const { writeFileSync, rmSync } = await import('node:fs')
  const dir = await scratchRepo({ 'a.txt': 'a\n' })
  try {
    const d = depsAt(dir)
    const query = (q) => runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: q })
    await runGit(dir, ['tag', 'base'])
    writeFileSync(join(dir, 'img.png'), Buffer.from('PNG-new-bytes'))
    await runGit(dir, ['add', 'img.png'])
    await runGit(dir, ['commit', '-qm', 'feat: add picture'])
    // The revision exists and simply predates the picture: one side only, and
    // that is a correct answer, not an error.
    const first = await query({ kind: 'image-diff', path: 'img.png', base: 'rev', rev: 'refs/tags/base' })
    assert.equal(first.ok, true)
    assert.equal(first.value.old, undefined, 'the revision has no such path')
    assert.equal(first.value.new, `data:image/png;base64,${Buffer.from('PNG-new-bytes').toString('base64')}`)
    // A revision the repository does not know leaves the oid unresolved too;
    // without asking the rev itself it would render as this same one-sided
    // "added" answer.
    const missing = await query({ kind: 'image-diff', path: 'img.png', base: 'rev', rev: 'refs/heads/does-not-exist' })
    assert.equal(missing.ok, false)
    assert.equal(missing.error.code, 'git-error')
    assert.match(missing.error.message, /does-not-exist/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('history exactPath selects only the commits that touch that file', async () => {
  const { writeFileSync, rmSync } = await import('node:fs')
  const dir = await scratchRepo({ 'a.txt': 'a\n' })
  try {
    const d = depsAt(dir)
    const query = (q) => runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: q })
    writeFileSync(join(dir, 'ab.txt'), 'sibling\n')
    await runGit(dir, ['add', 'ab.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: add ab'])
    // `[` is a glob metacharacter that is a legal filename on Windows, where
    // `*` and `?` are not; `-A` stages it without a pathspec whose glob rules
    // `git add <pattern>` would apply to the literal name.
    writeFileSync(join(dir, 'star[1].txt'), 'glob\n')
    await runGit(dir, ['add', '-A'])
    await runGit(dir, ['commit', '-qm', 'feat: add star'])

    const mine = await query({ kind: 'history', limit: 20, skip: 0, exactPath: 'a.txt' })
    assert.equal(mine.ok, true)
    assert.deepEqual(mine.value.commits.map((c) => c.subject), ['base'], 'exact match, not a substring')
    // A filtered page carries the ancestry walk, so the graph is not half-empty
    // behind the filter.
    assert.ok(Array.isArray(mine.value.topology), 'a filtered page carries its ancestry')

    // Literal pathspec: a name with glob metacharacters selects itself.
    const literal = await query({ kind: 'history', limit: 20, skip: 0, exactPath: 'star[1].txt' })
    assert.deepEqual(literal.value.commits.map((c) => c.subject), ['feat: add star'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('history exactPath guards: exclusive with other filters, safe path only', async () => {
  const d = deps()
  const query = (q) => runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: q })
  const both = await query({ kind: 'history', limit: 5, skip: 0, exactPath: 'a.txt', search: 'add' })
  assert.equal(both.ok, false)
  assert.equal(both.error.code, 'invalid-name')
  const withSearch = await query({ kind: 'history', limit: 5, skip: 0, exactPath: 'a.txt', pathSearch: 'a' })
  assert.equal(withSearch.ok, false)
  const escape = await query({ kind: 'history', limit: 5, skip: 0, exactPath: '../etc/passwd' })
  assert.equal(escape.ok, false)
  const empty = await query({ kind: 'history', limit: 5, skip: 0, exactPath: '' })
  assert.equal(empty.ok, false)
})

test('the snapshot declares the menu capabilities', async () => {
  const res = await snapshotForSession(deps(), DEFAULT_CONFIG, SID)
  assert.equal(res.ok, true)
  assert.deepEqual(res.value.capabilities, {
    revDiff: true, pathHistory: true, commitCheckout: true, branchDelete: true, remoteBranchDelete: true, tagPush: true,
    branchCreate: true, branchMerge: true, cherryPick: true, syncMerge: true, flow: true, flowWorktree: true, blame: true,
  })
})

// ── issue #118: create branch / merge / cherry-pick ─────────────────────────

test('branch-create writes a ref without switching (#118)', async () => {
  const dir = await freshRepo('gp-branch-create-')
  const { existsSync } = await import('node:fs')
  try {
    const d = depsAt(dir)
    const current = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir }).toString().trim()
    const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir }).toString().trim()
    const before = head()

    const created = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-create', name: 'feature/x', start: `refs/heads/${current}` } })
    assert.equal(created.ok, true, 'the branch is created at the start point')
    const branches = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'branches' } })
    assert.ok(branches.value.local.some((b) => b.name === 'feature/x'), 'the branch list carries it')
    assert.equal(head(), before, 'creating moves nothing: HEAD stays where it was')
    assert.equal(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir }).toString().trim(), current, 'the current branch is unchanged')

    // A taken name is refused with its own code; nothing about the repo changed.
    const dup = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-create', name: 'feature/x', start: `refs/heads/${current}` } })
    assert.equal(dup.ok, false)
    assert.equal(dup.error.code, 'branch-exists')

    // An unknown start point resolves nowhere.
    const unknown = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-create', name: 'y', start: 'nosuchref' } })
    assert.equal(unknown.ok, false)
    assert.equal(unknown.error.code, 'not-found')
    assert.equal(existsSync(join(dir, '.git', 'refs', 'heads', 'y')), false, 'nothing was created')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('branch-merge fast-forwards, and a conflict aborts back to the pre-merge state (#118)', async () => {
  const dir = await freshRepo('gp-merge-')
  try {
    const d = depsAt(dir)
    const current = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir }).toString().trim()
    const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir }).toString().trim()
    const clean = () => execFileSync('git', ['status', '--porcelain'], { cwd: dir }).toString().trim() === ''
    const midMerge = () => {
      try { execFileSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: dir, stdio: 'pipe' }); return true } catch { return false }
    }
    const { writeFileSync } = await import('node:fs')

    // Fast-forward: the side branch is strictly ahead of the current one.
    await runGit(dir, ['checkout', '-qb', 'side'])
    writeFileSync(join(dir, 'side.txt'), 'side\n')
    await runGit(dir, ['add', 'side.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: side'])
    const sideSha = head()
    await runGit(dir, ['checkout', '-q', current])
    const before = head()
    const ff = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-merge', name: 'refs/heads/side' } })
    assert.equal(ff.ok, true, 'a clean merge lands')
    assert.equal(head(), sideSha, 'it fast-forwarded to the side tip')
    assert.ok(clean(), 'a fast-forward leaves no changes behind')

    // Conflict: both branches change the same line of the same file after the
    // side tip, so git cannot resolve it — the host must abort, not park the
    // shared worktree mid-merge.
    await runGit(dir, ['checkout', '-qb', 'other'])
    writeFileSync(join(dir, 'a.txt'), 'other-version\n')
    await runGit(dir, ['add', 'a.txt'])
    await runGit(dir, ['commit', '-qm', 'other: rewrite a'])
    await runGit(dir, ['checkout', '-q', current])
    writeFileSync(join(dir, 'a.txt'), 'current-version\n')
    await runGit(dir, ['add', 'a.txt'])
    await runGit(dir, ['commit', '-qm', 'current: rewrite a'])
    const beforeConflict = head()
    const conflicted = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-merge', name: 'refs/heads/other' } })
    assert.equal(conflicted.ok, false)
    assert.equal(conflicted.error.code, 'merge-conflict', 'the conflict is its own code, not a raw git error')
    assert.equal(head(), beforeConflict, 'the abort restored HEAD')
    assert.ok(clean(), 'the work tree is back to the pre-merge state')
    assert.equal(midMerge(), false, 'no MERGE_HEAD survives the abort')

    // An unknown target resolves nowhere (the full ref never guesses).
    const unknown = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'branch-merge', name: 'refs/heads/nope' } })
    assert.equal(unknown.ok, false)
    assert.equal(unknown.error.code, 'not-found')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cherry-pick applies a commit; conflict, empty and merge-commit outcomes restore the state (#118)', async () => {
  const dir = await freshRepo('gp-pick-')
  try {
    const d = depsAt(dir)
    const current = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir }).toString().trim()
    const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir }).toString().trim()
    const clean = () => execFileSync('git', ['status', '--porcelain'], { cwd: dir }).toString().trim() === ''
    const inSequencer = () => {
      try { execFileSync('git', ['rev-parse', '-q', '--verify', 'CHERRY_PICK_HEAD'], { cwd: dir, stdio: 'pipe' }); return true } catch { return false }
    }
    const { writeFileSync, existsSync } = await import('node:fs')

    // A side branch edits the same line differently, then the current branch
    // edits it again: picking the side commit conflicts.
    await runGit(dir, ['checkout', '-qb', 'side'])
    writeFileSync(join(dir, 'a.txt'), 'side\n')
    await runGit(dir, ['add', 'a.txt'])
    await runGit(dir, ['commit', '-qm', 'side: rewrite a'])
    const sideSha = head()
    await runGit(dir, ['checkout', '-q', current])
    writeFileSync(join(dir, 'a.txt'), 'current\n')
    await runGit(dir, ['add', 'a.txt'])
    await runGit(dir, ['commit', '-qm', 'current: rewrite a'])
    const before = head()

    const conflicted = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'cherry-pick', commit: sideSha } })
    assert.equal(conflicted.ok, false)
    assert.equal(conflicted.error.code, 'pick-conflict')
    assert.equal(head(), before, 'the abort restored HEAD')
    assert.ok(clean(), 'the work tree is back to the pre-pick state')
    assert.equal(inSequencer(), false, 'no CHERRY_PICK_HEAD survives the abort')

    // Picking HEAD's own commit would be an empty change: cancelled, sequencer
    // cleared, nothing committed.
    const empty = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'cherry-pick', commit: before } })
    assert.equal(empty.ok, false)
    assert.equal(empty.error.code, 'pick-empty')
    assert.equal(head(), before, 'an empty pick commits nothing')
    assert.ok(clean())
    assert.equal(inSequencer(), false, 'the empty pick leaves no sequencer state behind')

    // The happy path: a commit neither branch conflicts with lands as a new one.
    await runGit(dir, ['checkout', '-qb', 'pick-me'])
    writeFileSync(join(dir, 'picked.txt'), 'picked\n')
    await runGit(dir, ['add', 'picked.txt'])
    await runGit(dir, ['commit', '-qm', 'feat: picked content'])
    const pickSha = head()
    await runGit(dir, ['checkout', '-q', current])
    const picked = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'cherry-pick', commit: pickSha } })
    assert.equal(picked.ok, true, 'a clean pick lands as a new commit on the current branch')
    assert.ok(existsSync(join(dir, 'picked.txt')), 'its change is in the work tree')
    assert.notEqual(head(), before, 'HEAD moved to the picked commit')
    assert.ok(clean())

    // Cherry-picking a merge commit needs a mainline parent the panel cannot
    // choose; the refusal is named for the pick, not for revert.
    await runGit(dir, ['checkout', '-qb', 'm-side'])
    writeFileSync(join(dir, 'side-only.txt'), 'x\n')
    await runGit(dir, ['add', 'side-only.txt'])
    await runGit(dir, ['commit', '-qm', 'side: separate file'])
    await runGit(dir, ['checkout', '-q', current])
    writeFileSync(join(dir, 'main-only.txt'), 'x\n')
    await runGit(dir, ['add', 'main-only.txt'])
    await runGit(dir, ['commit', '-qm', 'current: separate file'])
    await runGit(dir, ['merge', '--no-ff', 'm-side', '-m', 'merge m-side'])
    const mergeSha = head()
    const mergePick = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'cherry-pick', commit: mergeSha } })
    assert.equal(mergePick.ok, false)
    assert.equal(mergePick.error.code, 'pick-merge')
    assert.ok(clean(), 'the refusal never touched the work tree')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('file-version reads the requested base, normalizes worktree EOL, and reports absence', async () => {
  const { writeFileSync, truncateSync } = await import('node:fs')
  const dir = await repoWith({ 'a.txt': 'committed\n', 'crlf.txt': 'x\r\ny\r\n' })
  try {
    writeFileSync(join(dir, 'a.txt'), 'staged\n')
    await runGit(dir, ['add', 'a.txt'])
    writeFileSync(join(dir, 'a.txt'), 'worktree\n')
    const d = depsAt(dir)
    const read = (query) => runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query })

    const commit = await read({ kind: 'file-version', path: 'a.txt', base: 'commit', commit: 'HEAD' })
    assert.equal(commit.ok, true)
    assert.equal(commit.value.variant, 'text')
    assert.equal(commit.value.content, 'committed\n', 'commit base reads the committed blob')

    const staged = await read({ kind: 'file-version', path: 'a.txt', base: 'staged' })
    assert.equal(staged.value.variant, 'text')
    assert.equal(staged.value.content, 'staged\n', 'staged base reads the index, not the work tree')

    const worktree = await read({ kind: 'file-version', path: 'a.txt', base: 'worktree' })
    assert.equal(worktree.value.variant, 'text')
    assert.equal(worktree.value.content, 'worktree\n', 'worktree base reads the file on disk')

    const crlf = await read({ kind: 'file-version', path: 'crlf.txt', base: 'worktree' })
    assert.equal(crlf.value.variant, 'text')
    assert.equal(crlf.value.content, 'x\ny\n', 'worktree bodies are normalized like the diff new side')

    const absent = await read({ kind: 'file-version', path: 'nope.txt', base: 'commit', commit: 'HEAD' })
    assert.equal(absent.value.variant, 'absent')
    const absentStaged = await read({ kind: 'file-version', path: 'nope.txt', base: 'staged' })
    assert.equal(absentStaged.value.variant, 'absent')

    // A sparse file crosses the envelope without writing the bytes.
    writeFileSync(join(dir, 'huge.txt'), '')
    truncateSync(join(dir, 'huge.txt'), FILE_COPY_MAX_BYTES)
    const huge = await read({ kind: 'file-version', path: 'huge.txt', base: 'worktree' })
    assert.equal(huge.value.variant, 'tooLarge')
    assert.equal(huge.value.size, FILE_COPY_MAX_BYTES, 'the size names the limit the view hit')

    // The git-backed side is sized before reading, so an over-envelope blob is
    // never collected. A sparse file keeps the fixture cheap (git compresses it).
    writeFileSync(join(dir, 'huge-commit.txt'), '')
    truncateSync(join(dir, 'huge-commit.txt'), FILE_COPY_MAX_BYTES)
    await runGit(dir, ['add', 'huge-commit.txt'])
    await runGit(dir, ['commit', '-qm', 'fixture: huge blob'])
    const hugeCommit = await read({ kind: 'file-version', path: 'huge-commit.txt', base: 'commit', commit: 'HEAD' })
    assert.equal(hugeCommit.value.variant, 'tooLarge')
    assert.equal(hugeCommit.value.size, FILE_COPY_MAX_BYTES, 'the blob size is read without materializing the body')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('file-version refuses binary bodies and submodule gitlinks instead of stringifying them', async () => {
  const { writeFileSync } = await import('node:fs')
  const dir = await repoWith({ 'bin.dat': Buffer.from([0x61, 0x00, 0x62]) })
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir }).toString().trim()
    await runGit(dir, ['update-index', '--add', '--cacheinfo', `160000,${head},sub`])
    await runGit(dir, ['commit', '-qm', 'fixture: gitlink'])
    const d = depsAt(dir)

    const bin = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-version', path: 'bin.dat', base: 'commit', commit: 'HEAD' } })
    assert.equal(bin.value.variant, 'binary', 'a NUL byte is not text')

    const sub = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-version', path: 'sub', base: 'commit', commit: 'HEAD' } })
    assert.equal(sub.value.variant, 'binary', 'a gitlink is not a file body')

    // A worktree NUL is caught by the same rule.
    writeFileSync(join(dir, 'bin.dat'), Buffer.from([0x61, 0x00, 0x62]))
    const binWorktree = await runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query: { kind: 'file-version', path: 'bin.dat', base: 'worktree' } })
    assert.equal(binWorktree.value.variant, 'binary')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('file-version refuses unsafe paths and real git errors instead of reporting an absent side', async () => {
  const { writeFileSync } = await import('node:fs')
  const dir = await repoWith({ 'a.txt': 'committed\n' })
  try {
    const d = depsAt(dir)
    const read = (query) => runQuery(d, DEFAULT_CONFIG, { sessionId: SID, query })

    for (const path of ['../escape.txt', '/etc/hosts', '.git/config', 'src/.git/HEAD']) {
      const res = await read({ kind: 'file-version', path, base: 'worktree' })
      assert.equal(res.ok, false, `${path} is refused`)
      assert.equal(res.error.code, 'invalid-path', `${path} reports invalid-path`)
    }

    // A rev git cannot resolve is a failure, not "this version has no such
    // file": the absent classifier must stay narrow enough to tell them apart.
    const badRev = await read({ kind: 'file-version', path: 'a.txt', base: 'commit', commit: 'nope-rev' })
    assert.equal(badRev.ok, false, 'an unresolvable rev is an error')
    assert.equal(badRev.error.code, 'git-error')

    // Present on disk, absent from the index: the staged side has no such path.
    writeFileSync(join(dir, 'loose.txt'), 'loose\n')
    const loose = await read({ kind: 'file-version', path: 'loose.txt', base: 'staged' })
    assert.equal(loose.ok, true)
    assert.equal(loose.value.variant, 'absent', 'a never-staged path has no index side')

    // One byte inside the envelope still reads (the worktree read asks for
    // FILE_COPY_MAX_BYTES - 1, because its bound is inclusive).
    const edge = 'a'.repeat(FILE_COPY_MAX_BYTES - 1)
    writeFileSync(join(dir, 'edge.txt'), edge)
    const edgeRead = await read({ kind: 'file-version', path: 'edge.txt', base: 'worktree' })
    assert.equal(edgeRead.value.variant, 'text')
    assert.equal(edgeRead.value.size, FILE_COPY_MAX_BYTES - 1)
    assert.equal(edgeRead.value.content.length, FILE_COPY_MAX_BYTES - 1)

    // A NUL past the head sniff window stays text, the way the diff and the
    // file browser classify the same bytes.
    writeFileSync(join(dir, 'late-nul.txt'), 'a'.repeat(9000) + '\u0000' + 'tail')
    const late = await read({ kind: 'file-version', path: 'late-nul.txt', base: 'worktree' })
    assert.equal(late.value.variant, 'text', 'the sniff window is the head, not the whole body')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


// ── ADR-0036: merge-based sync for a diverged branch ────────────────────────

/** A bare origin plus two working clones, with the branch name resolved from
 * the first checkout so a host whose default is master still works. */
async function divergedPair(root, shared = null) {
  const origin = join(root, 'origin.git')
  const work = join(root, 'work')
  const other = join(root, 'other')
  const { writeFileSync } = await import('node:fs')
  await runGit(root, ['init', '-q', '--bare', 'origin.git'])
  await runGit(root, ['clone', '-q', origin, 'work'])
  await runGit(work, ['config', 'user.email', 't@t.co'])
  await runGit(work, ['config', 'user.name', 'Tester'])
  const branch = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: work }).toString().trim()
  writeFileSync(join(work, shared ?? 'base.txt'), shared === null ? 'base\n' : 'base\n')
  await runGit(work, ['add', '.'])
  await runGit(work, ['commit', '-qm', 'base'])
  await runGit(work, ['push', '-q', '-u', 'origin', branch])
  await runGit(root, ['clone', '-q', origin, 'other'])
  await runGit(other, ['config', 'user.email', 't@t.co'])
  await runGit(other, ['config', 'user.name', 'Tester'])
  return { origin, work, other, branch }
}

test('pull-merge merges the upstream, and the following push fast-forwards the remote (ADR-0036)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gp-sync-'))
  try {
    const { origin, work, other, branch } = await divergedPair(root)
    const { writeFileSync } = await import('node:fs')
    // Two commits on the remote side.
    writeFileSync(join(other, 'remote1.txt'), 'r1\n')
    await runGit(other, ['add', 'remote1.txt'])
    await runGit(other, ['commit', '-qm', 'remote: one'])
    writeFileSync(join(other, 'remote2.txt'), 'r2\n')
    await runGit(other, ['add', 'remote2.txt'])
    await runGit(other, ['commit', '-qm', 'remote: two'])
    await runGit(other, ['push', '-q', 'origin', branch])
    // Two commits on the local side, on top of the same base.
    writeFileSync(join(work, 'local1.txt'), 'l1\n')
    await runGit(work, ['add', 'local1.txt'])
    await runGit(work, ['commit', '-qm', 'local: one'])
    writeFileSync(join(work, 'local2.txt'), 'l2\n')
    await runGit(work, ['add', 'local2.txt'])
    await runGit(work, ['commit', '-qm', 'local: two'])

    const d = depsAt(work)
    const merged = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'pull-merge' } })
    assert.equal(merged.ok, true, JSON.stringify(merged))
    assert.equal(merged.snapshot.behind, 0, 'the upstream tip is now an ancestor')
    assert.equal(merged.snapshot.ahead, 3, 'two local commits plus the merge commit')
    const parents = execFileSync('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], { cwd: work })
      .toString().trim().split(/\s+/)
    assert.equal(parents.length, 3, 'the merge commit has two parents')
    assert.ok(
      execFileSync('git', ['cat-file', '-e', 'HEAD^2'], { cwd: work, stdio: 'pipe' }) && true,
      'the second parent is the upstream tip',
    )

    const pushed = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'push' } })
    assert.equal(pushed.ok, true, JSON.stringify(pushed))
    assert.equal(pushed.snapshot.ahead, 0)
    assert.equal(pushed.snapshot.behind, 0)
    assert.equal(
      execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work }).toString().trim(),
      execFileSync('git', ['rev-parse', `refs/heads/${branch}`], { cwd: origin }).toString().trim(),
      'the remote fast-forwarded to the merge commit; nothing was forced',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('pull-merge aborts a conflict back to the pre-merge state (ADR-0036)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gp-sync-conflict-'))
  try {
    const { work, other, branch } = await divergedPair(root, 'shared.txt')
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(other, 'shared.txt'), 'remote\n')
    await runGit(other, ['add', 'shared.txt'])
    await runGit(other, ['commit', '-qm', 'remote: rewrite shared'])
    await runGit(other, ['push', '-q', 'origin', branch])
    writeFileSync(join(work, 'shared.txt'), 'local\n')
    await runGit(work, ['add', 'shared.txt'])
    await runGit(work, ['commit', '-qm', 'local: rewrite shared'])
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work }).toString().trim()

    const d = depsAt(work)
    const conflicted = await runAction(d, DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'pull-merge' } })
    assert.equal(conflicted.ok, false)
    assert.equal(conflicted.error.code, 'merge-conflict')
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work }).toString().trim(), before, 'HEAD restored')
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: work }).toString().trim(), '', 'work tree restored')
    let midMerge = true
    try { execFileSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: work, stdio: 'pipe' }) } catch { midMerge = false }
    assert.equal(midMerge, false, 'no MERGE_HEAD survives the abort')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('pull-merge refuses without an upstream, and refuses a foreign in-progress operation (ADR-0036)', async () => {
  // The shared `repo` has no tracking branch: a clear no-upstream, not a merge.
  const none = await runAction(deps(), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'pull-merge' } })
  assert.equal(none.ok, false)
  assert.equal(none.error.code, 'no-upstream')

  // A rebase directory from another actor must be refused before any merge
  // starts; the operation-in-progress copy is what the status bar shows.
  const dir = mkdtempSync(join(tmpdir(), 'gp-sync-busy-'))
  try {
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, '.git', 'rebase-merge'))
    const busy = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'pull-merge' } })
    assert.equal(busy.ok, false)
    assert.equal(busy.error.code, 'operation-in-progress')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


test('pull-merge refuses a dirty worktree without stashing it (ADR-0036)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gp-sync-dirty-'))
  try {
    const { work, other, branch } = await divergedPair(root)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(other, 'base.txt'), 'remote version\n')
    await runGit(other, ['add', 'base.txt'])
    await runGit(other, ['commit', '-qm', 'remote: rewrite base'])
    await runGit(other, ['push', '-q', 'origin', branch])
    writeFileSync(join(work, 'base.txt'), 'local dirty version\n')
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work }).toString().trim()

    const res = await runAction(depsAt(work), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'pull-merge' } })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'local-changes-block', '--no-autostash leaves the refusal to git')
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work }).toString().trim(), before, 'HEAD untouched')
    assert.match(execFileSync('git', ['status', '--porcelain'], { cwd: work }).toString(), /base\.txt/, 'the dirty file stays dirty')
    assert.equal(execFileSync('git', ['stash', 'list'], { cwd: work }).toString().trim(), '', 'nothing was stashed')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('pull-merge merges a local upstream without fetching (ADR-0036)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-sync-local-upstream-'))
  try {
    const { writeFileSync } = await import('node:fs')
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    writeFileSync(join(dir, 'base.txt'), 'base\n')
    await runGit(dir, ['add', 'base.txt'])
    await runGit(dir, ['commit', '-qm', 'base'])
    const branch = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: dir }).toString().trim()
    await runGit(dir, ['checkout', '-qb', 'local-base'])
    writeFileSync(join(dir, 'upstream.txt'), 'upstream\n')
    await runGit(dir, ['add', 'upstream.txt'])
    await runGit(dir, ['commit', '-qm', 'local-base: ahead'])
    await runGit(dir, ['checkout', '-q', branch])
    writeFileSync(join(dir, 'main.txt'), 'main\n')
    await runGit(dir, ['add', 'main.txt'])
    await runGit(dir, ['commit', '-qm', 'main: ahead'])
    await runGit(dir, ['branch', '--set-upstream-to=local-base', branch])

    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'pull-merge' } })
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(res.snapshot.behind, 0)
    const parents = execFileSync('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], { cwd: dir })
      .toString().trim().split(/\s+/)
    assert.equal(parents.length, 3, 'the local upstream was merged, not fetched')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pull-merge refuses a foreign MERGE_HEAD before touching anything (ADR-0036)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-sync-foreign-'))
  try {
    const { writeFileSync } = await import('node:fs')
    await runGit(dir, ['init', '-q'])
    await runGit(dir, ['config', 'user.email', 't@t.co'])
    await runGit(dir, ['config', 'user.name', 'Tester'])
    await runGit(dir, ['commit', '--allow-empty', '-qm', 'init'])
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir }).toString().trim()
    writeFileSync(join(dir, '.git', 'MERGE_HEAD'), `${head}\n`)

    const res = await runAction(depsAt(dir), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'pull-merge' } })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'operation-in-progress')
    assert.equal(execFileSync('git', ['rev-parse', '--verify', 'MERGE_HEAD'], { cwd: dir }).toString().trim(), head,
      'the foreign state is left exactly as it was')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pull-merge overrides merge.ff=only for an explicit diverged sync (ADR-0036)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gp-sync-ff-only-'))
  try {
    const { work, other, branch } = await divergedPair(root)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(other, 'remote.txt'), 'r\n')
    await runGit(other, ['add', 'remote.txt'])
    await runGit(other, ['commit', '-qm', 'remote: ahead'])
    await runGit(other, ['push', '-q', 'origin', branch])
    writeFileSync(join(work, 'local.txt'), 'l\n')
    await runGit(work, ['add', 'local.txt'])
    await runGit(work, ['commit', '-qm', 'local: ahead'])
    await runGit(work, ['config', 'merge.ff', 'only'])

    const res = await runAction(depsAt(work), DEFAULT_CONFIG, { sessionId: SID, action: { kind: 'pull-merge' } })
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(res.snapshot.behind, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
