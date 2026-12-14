/**
 * Remote-URL parsing + primary-remote selection, plus the pull-ff plan and
 * not-ff failure classification.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRemote, classifyHost, parsePrimaryRemote, parseFetchRemotes, planAction, classifyActionFailure, isSafeRemoteName } from '../../lib/testkit.mjs'
import { classifyPushFailure } from '../../lib/host/push-result.js'

test('parseRemote collapses every URL shape to one https page link', () => {
  const cases = [
    ['git@github.com:owner/repo.git', 'https://github.com/owner/repo', 'github.com', 'github'],
    ['https://github.com/owner/repo.git', 'https://github.com/owner/repo', 'github.com', 'github'],
    ['ssh://git@github.com/owner/repo.git', 'https://github.com/owner/repo', 'github.com', 'github'],
    ['git://github.com/owner/repo', 'https://github.com/owner/repo', 'github.com', 'github'],
    ['https://gitlab.com/group/sub/repo.git', 'https://gitlab.com/group/sub/repo', 'gitlab.com', 'gitlab'],
    ['git@gitee.com:owner/repo.git', 'https://gitee.com/owner/repo', 'gitee.com', 'gitee'],
    ['https://bitbucket.org/owner/repo.git', 'https://bitbucket.org/owner/repo', 'bitbucket.org', 'bitbucket'],
    ['git@git.example.com:team/repo.git', 'https://git.example.com/team/repo', 'git.example.com', 'other'],
  ]
  for (const [url, webUrl, host, hostKind] of cases) {
    const r = parseRemote('origin', url)
    assert.equal(r.webUrl, webUrl, url)
    assert.equal(r.host, host, url)
    assert.equal(r.hostKind, hostKind, url)
    // `url` is the same URL minus any embedded credential (see the test below);
    // none of these carry one, so it round-trips.
    assert.equal(r.url, url)
    assert.equal(r.name, 'origin')
  }
})

test('parseRemote strips embedded credentials from the page link and the URL', () => {
  const r = parseRemote('origin', 'https://user:ghp_secrettoken@github.com/owner/repo.git')
  assert.equal(r.webUrl, 'https://github.com/owner/repo')
  assert.ok(!r.webUrl.includes('ghp_secrettoken'), 'token must not leak into the href')
  // The raw URL ships in every snapshot, so the token must not ride along either.
  assert.equal(r.url, 'https://github.com/owner/repo.git')
  assert.ok(!r.url.includes('ghp_secrettoken'), 'token must not leak into the snapshot')

  // A user with no password is a token in the userinfo slot.
  assert.equal(parseRemote('origin', 'https://ghp_secrettoken@git.example.com/t/r.git').url, 'https://git.example.com/t/r.git')
  // ssh keeps its account name: that is identity, not a secret.
  assert.equal(parseRemote('origin', 'ssh://git@github.com/o/r.git').url, 'ssh://git@github.com/o/r.git')
})

test('parseRemote returns a null webUrl for a bare local path', () => {
  const r = parseRemote('origin', '/srv/git/repo.git')
  assert.equal(r.webUrl, null)
  assert.equal(r.host, null)
  assert.equal(r.hostKind, 'other')
})

test('classifyHost matches apex and subdomains, else other', () => {
  assert.equal(classifyHost('github.com'), 'github')
  assert.equal(classifyHost('GitHub.com'), 'github')
  assert.equal(classifyHost('ssh.github.com'), 'github')
  assert.equal(classifyHost('gitlab.example.com'), 'other')
})

test('parsePrimaryRemote prefers origin, else the first fetch remote', () => {
  const withOrigin = [
    'upstream\thttps://github.com/up/repo.git (fetch)',
    'upstream\thttps://github.com/up/repo.git (push)',
    'origin\tgit@github.com:me/repo.git (fetch)',
    'origin\tgit@github.com:me/repo.git (push)',
  ].join('\n')
  const r = parsePrimaryRemote(withOrigin)
  assert.equal(r.name, 'origin')
  assert.equal(r.webUrl, 'https://github.com/me/repo')

  const noOrigin = [
    'fork\thttps://gitee.com/me/repo.git (fetch)',
    'fork\thttps://gitee.com/me/repo.git (push)',
  ].join('\n')
  const f = parsePrimaryRemote(noOrigin)
  assert.equal(f.name, 'fork')
  assert.equal(f.hostKind, 'gitee')

  assert.equal(parsePrimaryRemote(''), null)
})

test('parseFetchRemotes keeps every fetch remote in output order', () => {
  const output = [
    'icode\tssh://xubingzhen@icode.baidu.com:8235/baidu/personal-code/repo (fetch)',
    'icode\tssh://xubingzhen@icode.baidu.com:8235/baidu/personal-code/repo (push)',
    'origin\tgit@github.com:me/repo.git (fetch)',
    'origin\tgit@github.com:me/repo.git (push)',
    'fork\thttps://gitee.com/me/repo.git (fetch)',
  ].join('\n')
  const remotes = parseFetchRemotes(output)
  assert.deepEqual(remotes.map((r) => r.name), ['icode', 'origin', 'fork'])
  assert.equal(remotes[0].host, 'icode.baidu.com')
  assert.equal(remotes[1].hostKind, 'github')
  assert.deepEqual(parseFetchRemotes(''), [])
})

test('pull-ff plans a fast-forward-only pull', () => {
  const plan = planAction({ kind: 'pull-ff' }, false)
  assert.deepEqual(plan, { argv: [['git', 'pull', '--ff-only']] })
})

test('classifyActionFailure maps a diverged fast-forward refusal to not-ff', () => {
  const out = classifyActionFailure('', 'fatal: Not possible to fast-forward, aborting.', 128)
  assert.equal(out.code, 'not-ff')
})

test('push follows reachable annotated tags without forcing', () => {
  const plan = planAction({ kind: 'push' }, false)
  assert.deepEqual(plan, { argv: [['git', 'push', '--porcelain', '--follow-tags']] })
  assert.ok(!JSON.stringify(plan).includes('force'))
})

test('publish sets upstream, follows annotated tags and revalidates the remote name', () => {
  assert.deepEqual(planAction({ kind: 'publish', remote: 'origin' }, false), { argv: [['git', 'push', '--porcelain', '--follow-tags', '-u', 'origin', 'HEAD']] })
  // A hostile remote name never reaches the option position.
  assert.equal(planAction({ kind: 'publish', remote: '--upload-pack=evil' }, false).error, 'invalid-name')
})

test('isSafeRemoteName accepts git remote names and rejects option injection', () => {
  assert.equal(isSafeRemoteName('origin'), true)
  assert.equal(isSafeRemoteName('fork-2'), true)
  assert.equal(isSafeRemoteName('team/upstream'), true)
  assert.equal(isSafeRemoteName('-f'), false)
  assert.equal(isSafeRemoteName('--upload-pack=x'), false)
  assert.equal(isSafeRemoteName(''), false)
  assert.equal(isSafeRemoteName('a b'), false)
  assert.equal(isSafeRemoteName('origin\n'), false)
  assert.equal(isSafeRemoteName(null), false)
})

test('push receipts distinguish changes from up-to-date rows and remote failure reasons', () => {
  const receipt = (rows, options = {}) => classifyPushFailure({
    exitCode: 1, stdoutLossy: false,
    stdout: `To https://tester:secret@example.invalid/repo\n${rows.join('\n')}\n`,
    stderr: 'error: failed to push some refs\nhint: use git pull before pushing again\n', ...options,
  })
  const unchanged = '=\trefs/heads/main:refs/heads/main\t[up to date]'
  const tag = '!\trefs/tags/v1:refs/tags/v1\t[remote rejected] (hook declined)'
  const branch = '!\trefs/heads/main:refs/heads/main\t[rejected] (fetch first)'
  const nonBranch = '!\trefs/notes/test:refs/notes/test\t[rejected] (fetch first)'
  const updated = ' \trefs/heads/main:refs/heads/main\t1c89ab..6dadb0'
  const custom = '!\trefs/heads/other:refs/heads/other\t[remote rejected] (https://tester:secret@example.invalid)'
  assert.deepEqual(receipt([unchanged, tag]), { code: 'push-tag-rejected', message: 'Rejected: refs/tags/v1 (remote hook declined)' })
  assert.equal(receipt([branch]).code, 'push-non-fast-forward')
  assert.equal(receipt([nonBranch]).code, 'git-error')
  assert.equal(receipt([updated, custom]).code, 'push-partial')
  assert.match(receipt([updated, custom]).message, /Updated: refs\/heads\/main.*Rejected: refs\/heads\/other/)
  assert.doesNotMatch(receipt([updated, custom]).message, /secret|example\.invalid|git pull/)
  assert.equal(receipt([updated, tag], { stdoutLossy: true }).code, 'git-error')
  assert.equal(receipt([updated, tag], { stdout: `To remote\n${updated}\n${tag}` }).code, 'git-error')
  assert.equal(receipt([updated, tag], { stdout: `${updated}\n${tag}\n` }).code, 'git-error')
  assert.equal(receipt([tag, 'X\trefs/tags/v2:refs/tags/v2\t[unknown]']).code, 'git-error')
  assert.equal(receipt([updated, tag, 'X\trefs/tags/v2:refs/tags/v2\t[unknown]']).code, 'git-error')
  const auth = receipt([], { stderr: "fatal: Authentication failed for 'https://user:toy@credential@example.invalid/repo'" })
  assert.equal(auth.code, 'auth-failed')
  assert.match(auth.message, /https:\/\/example\.invalid/)
  assert.doesNotMatch(auth.message, /toy|credential/)
})

test('classifyActionFailure maps a rejected push to push-rejected', () => {
  const out = classifyActionFailure('', 'error: failed to push some refs to \'github.com:o/r.git\'\nhint: Updates were rejected because the tip of your current branch is behind', 1)
  assert.equal(out.code, 'push-rejected')
})

test('classifyActionFailure maps a credential failure (GIT_TERMINAL_PROMPT=0) to auth-failed', () => {
  assert.equal(classifyActionFailure('', "fatal: could not read Username for 'https://github.com': terminal prompts disabled", 128).code, 'auth-failed')
  assert.equal(classifyActionFailure('', 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.', 128).code, 'auth-failed')
})

test('classifyActionFailure scrubs an embedded credential from the message', () => {
  const out = classifyActionFailure('', "error: failed to push some refs to 'https://x-access-token:ghp_SECRET123@github.com/o/r.git'\nUpdates were rejected", 1)
  assert.equal(out.code, 'push-rejected')
  assert.ok(!out.message.includes('ghp_SECRET123'), 'token stripped from the message')
  assert.ok(!out.message.includes('x-access-token'), 'userinfo stripped from the message')
  assert.ok(out.message.includes('https://github.com/o/r.git'), 'host/path preserved')
})

test('an unencoded @ inside the password leaves no userinfo tail behind', () => {
  const r = parseRemote('origin', 'https://user:p@ss@github.com/owner/repo.git')
  assert.equal(r.url, 'https://github.com/owner/repo.git', 'the whole authority userinfo is gone')
  assert.equal(r.webUrl, 'https://github.com/owner/repo')
  assert.equal(r.host, 'github.com')
  // ssh keeps its account name: an identity, not a secret.
  const ssh = parseRemote('origin', 'ssh://git@github.com/owner/repo.git')
  assert.equal(ssh.url, 'ssh://git@github.com/owner/repo.git')
})
