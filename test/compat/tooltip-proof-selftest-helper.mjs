/** Execute the same terminal scenario with genuine input/bundle faults. */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

export async function verifyTooltipProofSelfTests(runner) {
  const invoke = (fault) => exec(process.execPath, [runner, '--tooltip-proof-only', ...(fault ? [`--tooltip-proof-fault=${fault}`] : [])], { timeout: 20_000, maxBuffer: 1024 * 1024 })
  const normal = await invoke()
  assert.match(normal.stdout, /Published touch tooltips: .* PASS/)
  for (const [fault, failure] of [
    ['block-refresh', 'touch refresh must start one snapshot RPC inside its own click dispatch'],
    ['omit-public-gate', 'native mouse entry on the touch-only device: public any-hover gate must reject entry before resolving its label'],
  ]) {
    let error
    try { await invoke(fault) } catch (failure) { error = failure }
    assert.ok(error, `${fault} must fail the real release scenario`)
    assert.equal(error.code, 1, `${fault} must fail an assertion, not a timeout/signal/launch failure`)
    assert.equal(error.killed, false)
    assert.equal(error.signal, null)
    assert.ok(error.stderr.includes(failure), `${fault} must fail the shared causal assertion: ${error.stderr}`)
    assert.match(error.stderr, /tooltip-proof-helper\.mjs:/)
    if (fault === 'omit-public-gate') assert.match(error.stdout, /PUBLIC_GATE_MUTATION_COUNT=3/)
  }
  console.log('Published tooltip proof self-tests: normal exit 0; blocked refresh and three missing public gates exit 1 at shared causal assertions PASS')
}
