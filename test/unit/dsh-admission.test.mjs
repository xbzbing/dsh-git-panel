import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import semver from 'semver'

const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
const range = manifest.engines.dsh

test('DSH admission keeps the old minimum and covers 0.3.x, but not 0.4 prereleases', () => {
  // DSH app-boot includes prereleases when evaluating engines.dsh.
  const admits = version => semver.satisfies(version, range, { includePrerelease: true })
  for (const version of ['0.1.7-rc.2', '0.2.2-rc.5', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0', '0.3.1-rc.1', '0.3.1']) {
    assert.ok(admits(version), `${version} must be admitted by ${range}`)
  }
  for (const version of ['0.1.7-rc.1', '0.4.0-0', '0.4.0-alpha.1', '0.4.0-rc.1', '0.4.0']) {
    assert.ok(!admits(version), `${version} must be rejected by ${range}`)
  }
})

test('the catalog and host declare the same DSH admission range', () => {
  assert.equal(manifest.dsh.compatibility.dsh, range)
})
