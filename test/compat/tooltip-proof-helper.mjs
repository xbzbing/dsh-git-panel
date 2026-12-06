/** Fixture-only causal evidence, shared by release scenarios and fault probes. */
import assert from 'node:assert/strict'

export const PROOF_POLL_MS = 600_000

export async function installPublishedProofObservers(page) {
  await page.evaluate((pollMs) => {
    const proof = window.refreshProof = { clicks: [], requests: [], event: null, pollTimers: new Set() }
    const set = window.setTimeout
    const clear = window.clearTimeout
    window.setTimeout = function (callback, delay, ...args) {
      const id = set.call(window, delay === pollMs && typeof callback === 'function' ? (...values) => {
        proof.pollTimers.delete(id)
        callback(...values)
      } : callback, delay, ...args)
      if (delay === pollMs) proof.pollTimers.add(id)
      return id
    }
    window.clearTimeout = function (id) {
      proof.pollTimers.delete(id)
      return clear.call(window, id)
    }
    const onClick = (event) => {
      if (!(event.target instanceof Element) || !event.target.closest('#panel .gp-changes__refresh')) return
      proof.event = event
      proof.clicks.push({ id: proof.clicks.length + 1, trusted: event.isTrusted, pointerType: event.pointerType })
    }
    document.addEventListener('click', onClick, true)
    window.observeRefreshRequest = (request) => {
      // eventPhase is nonzero only during this click dispatch. A later poll,
      // resync or unrelated sample cannot borrow the last touch's identity.
      if (proof.event?.eventPhase) proof.requests.push({ click: proof.clicks.at(-1).id, request })
    }
    proof.dispose = () => {
      document.removeEventListener('click', onClick, true)
      window.setTimeout = set
      window.clearTimeout = clear
    }
  }, PROOF_POLL_MS)
}

export async function verifyTouchRefreshAction(page, tap, refresh) {
  await page.waitForFunction(() => window.fixture.snapshotCalls === window.fixture.snapshotReplies && window.refreshProof.pollTimers.size > 0 && document.querySelector('#panel .gp-changes__refresh')?.getAttribute('aria-busy') === 'false')
  assert.equal(await page.evaluate(() => window.fixture.snapshot.refreshIntervalMs), PROOF_POLL_MS, 'touch fixture serves a long positive poll interval, never the zero/default fallback')
  const before = await page.evaluate(() => ({ clicks: window.refreshProof.clicks.length, snapshots: window.fixture.snapshotCalls }))
  await tap(refresh)
  const evidence = await page.evaluate((before) => ({
    clicks: window.refreshProof.clicks.slice(before.clicks),
    requests: window.refreshProof.requests.filter((request) => request.click > before.clicks),
    snapshots: window.fixture.snapshotCalls - before.snapshots,
  }), before)
  assert.equal(evidence.clicks.length, 1, 'native touch dispatches exactly one refresh click')
  assert.deepEqual(evidence.clicks[0], { id: before.clicks + 1, trusted: true, pointerType: 'touch' }, 'refresh originates in a trusted native touch click')
  assert.equal(evidence.requests.length, 1, 'touch refresh must start one snapshot RPC inside its own click dispatch; a poll cannot satisfy this assertion')
  assert.equal(evidence.requests[0].request.sessionId, 'release-fixture')
  assert.equal(evidence.snapshots, 1, 'one touch causes exactly one snapshot request')
  await page.waitForFunction(() => window.fixture.snapshotCalls === window.fixture.snapshotReplies && window.refreshProof.pollTimers.size > 0 && document.querySelector('#panel .gp-changes__refresh')?.getAttribute('aria-busy') === 'false')
}

/** A no-action/no-disable anchor isolates the public capability contract from
 * the plugin's action/reset guards. Native entries are observed, never forged. */
export async function createPublishedHoverGateProof(page) {
  await page.evaluate(() => {
    const seat = document.createElement('div')
    seat.id = 'published-hover-gate-seat'
    seat.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2000'
    document.body.append(seat)
    const proof = window.hoverGateProof = { entries: [], labels: 0, mounts: 0, capabilities: [], root: window.ReactDOM.createRoot(seat) }
    proof.observer = new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue
        const tips = [...(node.matches('[role="tooltip"]') ? [node] : []), ...node.querySelectorAll('[role="tooltip"]')]
        proof.mounts += tips.filter((tip) => tip.textContent === 'Published capability proof').length
      }
    })
    proof.observer.observe(document.body, { subtree: true, childList: true })
    proof.root.render(window.React.createElement(window.primitives.Tooltip, {
      label: () => { proof.labels++; return 'Published capability proof' },
      portal: true, delayMs: 0, focusDelayMs: 0,
    }, window.React.createElement('button', {
      id: 'published-hover-gate-anchor', type: 'button',
      onPointerEnter: (event) => { proof.capabilities.push(matchMedia('(any-hover: hover)').matches); proof.entries.push({ pointerType: event.pointerType, trusted: event.nativeEvent.isTrusted }) },
    }, 'Capability proof')))
  })
  const anchor = page.locator('#published-hover-gate-anchor')
  await anchor.waitFor()
  // Two rendering frames, not a dwell sleep: the dedicated Tooltip has zero
  // delay. Positive controls below use this identical commit boundary.
  const flush = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const read = () => page.evaluate(() => ({ entries: window.hoverGateProof.entries, labels: window.hoverGateProof.labels, mounts: window.hoverGateProof.mounts, capabilities: window.hoverGateProof.capabilities }))
  const reset = async () => {
    await page.mouse.move(1380, 990)
    await anchor.evaluate((node) => node.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: document.body })))
    await flush()
    assert.equal(await page.getByRole('tooltip').filter({ hasText: 'Published capability proof' }).count(), 0, 'leaving the dedicated anchor withdraws the positive control')
    await page.evaluate(() => { window.hoverGateProof.entries = []; window.hoverGateProof.capabilities = []; window.hoverGateProof.labels = 0; window.hoverGateProof.mounts = 0 })
  }
  const requireEntry = (evidence, trusted, capability, name) => {
    assert.deepEqual(evidence.entries, [{ pointerType: 'mouse', trusted }], `${name} reaches the actual Tooltip child entry`)
    assert.deepEqual(evidence.capabilities, [capability], `${name} observes capability at event time, not just before the gesture`)
  }
  const requireShown = (evidence, name) => {
    assert.ok(evidence.labels > 0, `${name} resolves the real public Tooltip label`)
    assert.ok(evidence.mounts > 0, `${name} mounts the real public tooltip`)
  }
  const requireHidden = (evidence, name) => {
    assert.equal(evidence.labels, 0, `${name}: public any-hover gate must reject entry before resolving its label`)
    assert.equal(evidence.mounts, 0, `${name}: no transient tooltip mount may escape the public gate`)
  }
  const dispose = () => page.evaluate(() => { window.hoverGateProof.root.unmount(); window.hoverGateProof.observer.disconnect(); document.getElementById('published-hover-gate-seat').remove() })
  try {
    assert.equal(await page.evaluate(() => matchMedia('(any-hover: hover)').matches), true)
    await anchor.hover()
    await flush()
    const positive = await read()
    requireEntry(positive, true, true, 'native hover-capable positive control')
    requireShown(positive, 'native hover-capable positive control')
    await reset()
  } catch (error) {
    await dispose()
    throw error
  }
  return {
    async verifyNoHover() {
      assert.equal(await page.evaluate(() => matchMedia('(any-hover: hover)').matches), false)
      // Earlier keyboard recovery may Tab through this otherwise inert anchor;
      // isolate the entry under test from that independent focus positive case.
      await reset()
      await anchor.hover()
      await flush()
      const native = await read()
      console.log('NATIVE_GATE_EVIDENCE', JSON.stringify(native))
      requireEntry(native, true, false, 'native mouse entry on the touch-only device')
      requireHidden(native, 'native mouse entry on the touch-only device')
      await reset()
      // A separate public event-contract subscenario. Synthetic events are not
      // evidence of native hardware: the trusted native check above is distinct.
      await anchor.evaluate((node) => node.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', relatedTarget: document.body })))
      await flush()
      const contract = await read()
      requireEntry(contract, false, false, 'synthetic mouse public-contract entry')
      requireHidden(contract, 'synthetic mouse public-contract entry')
      await reset()
      // Pen is not the mouse/no-hover case. This reachable positive control on
      // the same no-hover fixture proves neither rendering nor observation died.
      await anchor.evaluate((node) => node.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'pen', relatedTarget: document.body })))
      await flush()
      requireShown(await read(), 'synthetic pen public-contract positive control')
      await reset()
    },
    dispose,
  }
}
