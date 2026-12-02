/** Dependency advisories must stop the read-only gate before packaging or
 * publishing, including development dependencies that contribute to bundles. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'

const workflow = parse(readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'))

test('release audits the full dependency tree before tests and packaging, without ignoring failures', () => {
  const gate = workflow.jobs.gate
  const step = gate.steps.find((entry) => entry.name === 'Gate')
  assert.ok(step, 'the release has a gate step')
  const commands = step.run.split('\n').map((line) => line.trim())
  const audit = commands.indexOf('npm audit --audit-level=moderate')
  assert.ok(audit >= 0, 'moderate or worse advisories block release, including dev dependencies')
  const install = commands.indexOf('npm ci')
  assert.ok(install >= 0 && install < audit, 'audit reads the installed frozen dependency tree')
  for (const command of ['npm run check', 'node build.mjs', 'npm pack']) {
    assert.ok(commands.indexOf(command) > audit, `${command} cannot precede audit`)
  }
  assert.match(step.run, /^set -euo pipefail$/m, 'a refused audit must stop the shell')
  assert.doesNotMatch(step.run, /npm audit[^\n]*(?:--omit|--production|\|\||--force)/)
  assert.equal(step['continue-on-error'] ?? false, false)
  assert.equal(gate['continue-on-error'] ?? false, false)
})

test('dependency audit stays in the read-only gate required by the publishing job', () => {
  assert.equal(workflow.permissions.contents, 'read')
  assert.notEqual(workflow.permissions['id-token'], 'write')
  const gate = workflow.jobs.gate
  assert.notEqual(gate.permissions?.contents, 'write')
  assert.notEqual(gate.permissions?.['id-token'], 'write')
  const needs = workflow.jobs.release.needs
  assert.ok((Array.isArray(needs) ? needs : [needs]).includes('gate'))
  assert.equal(workflow.jobs.release.permissions['id-token'], 'write')
  assert.ok(!workflow.jobs.release.steps.some((step) => /npm (?:ci|install|audit)\b/.test(step.run ?? '')),
    'the privileged job does not install or audit dependencies')
})
