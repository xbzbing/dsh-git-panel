/**
 * Path spelling for sessions whose work tree lives behind DSH's ssh:// bridge.
 *
 * `ssh://<alias>/<remote-path>` is a virtual spelling: Git runs on the remote
 * host and prints that host's own POSIX paths, while the bridged filesystem
 * accepts only the canonical ssh:// spelling. Path helpers must therefore keep
 * the alias when they translate Git's answer and apply POSIX containment and
 * case rules even when the DSH host itself runs on Windows.
 */
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'

const REMOTE_SSH = /^ssh:\/\/([^/]+)(\/.*)$/

interface RemotePath {
  readonly alias: string
  readonly path: string
}

function normalizeRemotePath(path: string): string {
  let normalized = posix.normalize(path.startsWith('/') ? path : '/' + path)
  if (!normalized.startsWith('/')) normalized = '/' + normalized
  if (normalized.length > 1) normalized = normalized.replace(/\/+$/, '')
  return normalized === '' ? '/' : normalized
}

function remoteParts(path: string): RemotePath | null {
  const match = REMOTE_SSH.exec(path)
  if (match === null) return null
  return { alias: match[1]!, path: normalizeRemotePath(match[2]!) }
}

function formatRemote(alias: string, path: string): string {
  const normalized = normalizeRemotePath(path)
  return normalized === '/' ? `ssh://${alias}/` : `ssh://${alias}${normalized}`
}

export function isRemoteWorkspacePath(path: string): boolean {
  return remoteParts(path) !== null
}

/** The canonical ssh:// spelling of a path Git (or a gitdir record) printed
 * inside a remote work tree. Local repositories keep Git's spelling. */
export function gitReportedPath(base: string, reported: string): string {
  const remote = remoteParts(base)
  if (remote !== null) {
    const reportedRemote = remoteParts(reported)
    if (reportedRemote !== null) return formatRemote(reportedRemote.alias, reportedRemote.path)
    if (reported.startsWith('/')) return formatRemote(remote.alias, reported)
    return formatRemote(remote.alias, posix.resolve(remote.path, reported))
  }
  const reportedRemote = remoteParts(reported)
  if (reportedRemote !== null) return formatRemote(reportedRemote.alias, reportedRemote.path)
  return isAbsolute(reported) ? reported : resolve(base, reported)
}

export function joinWorkspacePath(base: string, ...parts: readonly string[]): string {
  const remote = remoteParts(base)
  if (remote === null) return join(base, ...parts)
  const tail = parts.filter((part) => part !== '')
  return formatRemote(remote.alias, tail.length === 0 ? remote.path : posix.join(remote.path, ...tail))
}

export function resolveWorkspacePath(base: string, ...parts: readonly string[]): string {
  const remote = remoteParts(base)
  if (remote === null) return resolve(base, ...parts)
  let alias = remote.alias
  let path = remote.path
  for (const part of parts) {
    if (part === '') continue
    const partRemote = remoteParts(part)
    if (partRemote !== null) {
      alias = partRemote.alias
      path = partRemote.path
    } else if (part.startsWith('/')) {
      path = normalizeRemotePath(part)
    } else {
      path = posix.resolve(path, part)
    }
  }
  return formatRemote(alias, path)
}

export function relativeWorkspacePath(from: string, to: string): string {
  const fromRemote = remoteParts(from)
  const toRemote = remoteParts(to)
  if (fromRemote !== null && toRemote !== null) {
    return fromRemote.alias === toRemote.alias ? posix.relative(fromRemote.path, toRemote.path) : to
  }
  if (fromRemote !== null && to.startsWith('/')) return posix.relative(fromRemote.path, normalizeRemotePath(to))
  if (fromRemote !== null || toRemote !== null) return to
  return relative(from, to)
}

export function dirnameWorkspacePath(path: string): string {
  const remote = remoteParts(path)
  return remote === null ? dirname(path) : formatRemote(remote.alias, posix.dirname(remote.path))
}

export function basenameWorkspacePath(path: string): string {
  const remote = remoteParts(path)
  return remote === null ? basename(path) : posix.basename(remote.path)
}

export function isAbsoluteWorkspacePath(path: string): boolean {
  return remoteParts(path) !== null || isAbsolute(path)
}

/** Remote checkouts use their remote host's POSIX case rules even when DSH runs
 * on Windows, so they must not pass through the host's case-folding compare. */
export function sameWorkspacePath(a: string, b: string): boolean {
  const left = remoteParts(a)
  const right = remoteParts(b)
  if (left !== null || right !== null) {
    return left !== null && right !== null && left.alias === right.alias && left.path === right.path
  }
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

export function isWithinWorkspacePath(root: string, target: string): boolean {
  const left = remoteParts(root)
  const right = remoteParts(target)
  if (left !== null || right !== null) {
    if (left === null || right === null || left.alias !== right.alias) return false
    if (left.path === right.path) return true
    const prefix = left.path === '/' ? '/' : left.path + '/'
    return right.path.startsWith(prefix)
  }
  if (sameWorkspacePath(root, target)) return true
  const prefix = root.endsWith(sep) ? root : root + sep
  return process.platform === 'win32'
    ? target.toLowerCase().startsWith(prefix.toLowerCase())
    : target.startsWith(prefix)
}

export function workspacePathKey(path: string): string {
  const remote = remoteParts(path)
  if (remote !== null) return formatRemote(remote.alias, remote.path)
  return process.platform === 'win32' ? path.toLowerCase() : path
}
