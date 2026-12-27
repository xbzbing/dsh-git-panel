/**
 * Pure SemVer parsing and comparison shared by the host update check and the
 * client layout gate. Keep this module free of Node and host imports: both
 * halves include it at their own layer.
 */

export interface Semver {
  readonly core: readonly [bigint, bigint, bigint]
  readonly prerelease: readonly string[] | undefined
}

const CORE = '0|[1-9]\\d*'
const PRERELEASE_ID = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)'
const BUILD_ID = '[0-9A-Za-z-]+'
const VERSION = new RegExp(
  `^[vV]?(${CORE})\\.(${CORE})\\.(${CORE})(?:-(${PRERELEASE_ID}(?:\\.${PRERELEASE_ID})*))?(?:\\+(${BUILD_ID}(?:\\.${BUILD_ID})*))?$`,
)

/**
 * Parse an optional-`v` SemVer. Surrounding whitespace and a leading `v`/`V`
 * are accepted for release tags; numeric identifiers are strict (no leading
 * zeros) and build metadata must be dot-separated non-empty identifiers.
 */
export function parseSemver(value: string): Semver | undefined {
  const match = VERSION.exec(value.trim())
  if (match === null) return undefined
  const [, major, minor, patch, prerelease] = match
  return {
    core: [BigInt(major), BigInt(minor), BigInt(patch)],
    prerelease: prerelease === undefined ? undefined : prerelease.split('.'),
  }
}

function comparePrerelease(left: readonly string[], right: readonly string[]): number {
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index++) {
    const a = left[index]
    const b = right[index]
    if (a === undefined) return -1
    if (b === undefined) return 1
    if (a === b) continue
    const aNumeric = /^\d+$/.test(a)
    const bNumeric = /^\d+$/.test(b)
    if (aNumeric && bNumeric) {
      // Strict numeric identifiers have no leading zeros, so length then
      // lexical order matches numeric order without precision loss.
      if (a.length !== b.length) return a.length < b.length ? -1 : 1
      return a < b ? -1 : 1
    }
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1
    return a < b ? -1 : 1
  }
  return 0
}

/** Compare parsed SemVer values; a release outranks its prereleases. */
export function compareSemver(left: Semver, right: Semver): number {
  for (let index = 0; index < 3; index++) {
    if (left.core[index] !== right.core[index]) return left.core[index] < right.core[index] ? -1 : 1
  }
  if (left.prerelease === undefined && right.prerelease === undefined) return 0
  if (left.prerelease === undefined) return 1
  if (right.prerelease === undefined) return -1
  return comparePrerelease(left.prerelease, right.prerelease)
}

/** Loose ordering for historical release tags that are not full SemVer. */
function compareLooseVersions(a: string, b: string): number {
  const split = (value: string): { core: number[]; pre: string[] } => {
    const trimmed = value.trim().replace(/^v/i, '')
    const [core, ...rest] = trimmed.split('-')
    const preRaw = rest.join('-')
    return {
      core: core!
        .split('.')
        .map((part) => Number.parseInt(part, 10))
        .filter((part) => Number.isFinite(part)),
      pre: preRaw === '' ? [] : preRaw.split('.'),
    }
  }
  const left = split(a)
  const right = split(b)
  const length = Math.max(left.core.length, right.core.length)
  for (let index = 0; index < length; index += 1) {
    const l = left.core[index] ?? 0
    const r = right.core[index] ?? 0
    if (l > r) return 1
    if (l < r) return -1
  }
  // Equal core: a version with no prerelease outranks one that has it.
  if (left.pre.length === 0 && right.pre.length === 0) return 0
  if (left.pre.length === 0) return 1
  if (right.pre.length === 0) return -1
  const preLen = Math.max(left.pre.length, right.pre.length)
  for (let i = 0; i < preLen; i += 1) {
    const lp = left.pre[i]
    const rp = right.pre[i]
    if (lp === undefined) return -1
    if (rp === undefined) return 1
    const ln = Number.parseInt(lp, 10)
    const rn = Number.parseInt(rp, 10)
    const lNum = Number.isFinite(ln) && String(ln) === lp
    const rNum = Number.isFinite(rn) && String(rn) === rp
    if (lNum && rNum) { if (ln !== rn) return ln > rn ? 1 : -1 }
    else if (lp !== rp) return lp > rp ? 1 : -1
  }
  return 0
}

/**
 * Compare dotted versions for the update check. Valid SemVer uses the strict
 * parser; loose legacy tags fall back to the historical dotted comparison.
 */
export function compareVersions(a: string, b: string): number {
  const left = parseSemver(a)
  const right = parseSemver(b)
  if (left !== undefined && right !== undefined) return compareSemver(left, right)
  return compareLooseVersions(a, b)
}
