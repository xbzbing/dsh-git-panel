/**
 * Runs every e2e runner and reports all failures at once.
 *
 * The npm script used to chain the runners with `&&`, so the first red runner
 * silently skipped every runner after it: one pre-existing failure (the two
 * filtered-graph runners, whose fixtures predated the `remote === null` guard)
 * hid nine later runners, including the ones covering the batch discard. Each
 * runner is still a standalone script — run one directly while iterating (the
 * imported scenario modules are the exception, described below); this only
 * aggregates them and makes the whole set always execute.
 *
 * Runners are independent processes over file:// fixtures, so a small pool runs
 * them at once: each launches its own Chromium, and the wall clock was dominated
 * by starting them one after another. `E2E_CONCURRENCY` overrides the pool size
 * (default 3, capped by the available CPUs) — raise it only on a machine with
 * cores to spare. `E2E_TIMEOUT_MS` caps one runner (default 240 s) so a hang
 * cannot swallow the whole job silently.
 *
 * The scenario modules next to the runners (clean-states-scenario,
 * phone-modals-scenario) are imported by run / run3 and are NOT runners: they
 * are deliberately absent from the list and refuse to run on their own.
 */
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'

// Historical `test:e2e` order. The helpers next to these (assert-panel-results,
// mock-rpc, *-helper, setup, harness.html) are imported by them, not run.
// The screenshot / measurement probes (overview-toolbar-review,
// version-bar-review, discard-tip-review) are deliberately NOT runners: they
// carry no assertions, so they could never fail — run them by hand for visual
// review instead of spending gate time on an always-green exit.
const RUNNERS = [
  'react-runtime',
  'image-load',
  // Public-contract fixture interactions and real React preview effect replay.
  'tooltip-primitives',
  // run2 / run4 are scenario modules now, merged into run and run3.
  'run', 'run3', 'run5',
  // A branch/tag row filters the history: a tag pick must stay applied after
  // the ref prune sees a tag, in the wide tree and the compact sheet. The
  // cross-checkout prune predicate itself is covered by history-filter tests.
  'tag-filter',
  'branch-tree-review', 'filtered-graph', 'graph-filter-transition',
  // The split commit button (issue #152): the caret menu, the session-scoped
  // choice, the accelerator and the commit/push chain's skip-and-report paths.
  'commit-split',
  // Search scopes, capability negotiation, deferred responses and responsive geometry.
  'history-path-search',
  'history-pagination',
  // A branch-heavy later page must not let the graph column take the whole row:
  // the commit message stays visible after the graph opens dozens of lanes.
  'history-graph-width',
  // The date track follows the locale's labels: Chinese must lose the fixed
  // 96px band, German must widen without clipping, and the font zoom must not
  // re-break either.
  'history-time-column',
  'branch-status-review', 'files-tree-review', 'files-refresh',
  // File rows and folders decorated from the shared snapshot: status letters in
  // the theme's hues, folder dots, ignored rows left alone, the partial-list
  // notice, and the refresh button as the only thing that re-samples here.
  'files-git-status',
  // File-browser blame: the hover card after a dwell on a line and its ways on
  // (the commit's file change, the overview), the standing column and its pin,
  // files that cannot be blamed, the plugin setting and an older host — with
  // every query counted.
  'files-blame',
  // The status bar's compact sync state (issue #131): steady states are glyphs
  // with counts, the sentence is the accessible name, and the two width-driven
  // degradations follow the bar's measured width rather than the layout tier.
  'statusbar-compact',
  // Rendered Markdown: the reader's floating outline (read off the document,
  // floating over it, current-section tracking, put-away / bring-back) and the
  // reader card's viewport-relative size.
  'files-markdown-toc',
  // File browser package mode: projected source roots and folded package
  // chains, and the `packages` flag the client sends with each listing.
  'files-package-tree',
  // Files preview toolbar at five widths: review screenshots plus the wrap
  // contract (the trailing cluster moves as one item, never split).
  'files-bar-review',
  // The hover tip over a browse root longer than its width cap: every laid-out
  // line must stay inside the bubble (the max-content clamp used to paint the
  // tail past the rounded edge).
  'tip-overflow',
  // Edit mode against the real CodeMirror chunk: save / conflict / guards /
  // reader keys / chunk retry.
  'files-edit',
  // In-diff / in-preview Find keeps the virtual window on the viewport while
  // scrolling (issue #201); the snap is one-shot only for match navigation.
  'find-scroll',
  // The HTML preview's async lifecycle: a file-content route the runner can
  // park, so a stale or in-flight pack is a real race rather than a sleep.
  'html-preview-lifecycle',
  'overview-detail-scroll',
  // The read-only commit preview: side/height fitting against its panel, the
  // click a covered row must not receive, the bounded body, a failed read, and
  // the dwell/show/refresh lifetimes.
  'commit-preview',
  'context-menu',
  // The comparison flows: ref / revision pickers, the revision diff overlay and
  // its Escape layering, the file-history chip against the other filters, and
  // the capability gate that hides all three on an older host.
  'compare-history',
  'changes-discard', 'changes-toolbar', 'changes-diff-modal', 'commit-fold-review', 'publish-branch',
  // The Git Flow dialogs: the capability gate, start / finish forms emitting the
  // exact wire action, the squash forced-delete acknowledgement, and a refusal
  // (or an in-flight submit) staying inside the open dialog.
  'flow-dialogs',
  // Diff line comments into the composer (issue #123, ADR-0039): picking, the
  // quote text and numbering, refusal and Escape, and the "Local changes"
  // review-tab entry with its gates.
  'diff-review',
  // The change list's flat / tree views (issue #99): directory rows and counts,
  // folding, directory-level stage and discard, the path filter, remembered view.
  'changes-tree',
  'sidebar-tab',
  // The plugin detail page's config form: section / field hierarchy and the
  // collapse contract.
  'config-sections',
  // The Git tab's composer switch (issue #171): the settings-mirror
  // marker, the hidden seat on a conversation mount, the blocking-composer
  // guards, the live form write and the sidebar mount that must not hide it.
  'composer-hide',
  // The tab bar's repository switcher: a workspace with nested checkouts must
  // route every request through the picked one (issue #83).
  'repo-switcher',
  // Live checkout follow must work with only the composer pill mounted.
  'pill-follow',
  // The composer marker under a checkout name longer than its 280px cap: the
  // long half must ellipsize instead of painting past the rounded border, and
  // the branch must never collapse to a bare pair of parentheses.
  'pill-overflow',
  // The input marker's four appearances (issue #165): the text styles drop the
  // capsule chrome, keep or drop the status hues as chosen, follow the panel's
  // page with their leading glyph, and collapse to that glyph when narrow.
  'marker-style',
  // The marker's position and content (issue #222): a quiet row above the
  // composer card instead of the capsule row, and a branch-only label; both
  // stay one button and one mounted marker across live preference changes.
  'marker-position',
  // The pick survives a reload of the page (and so a hot reload of the bundle):
  // the first sample is already tagged, and only a definitive refusal deletes
  // the tab's record (ADR-0038).
  'repo-pick-persist',
  // The workspace-file offer (issue #125): the hint row in the switcher, the
  // browser notice that carries it when no Git pane exists, and the one-click
  // enable whose write is followed by a fresh repo-list.
  'code-workspace-hint',
  'stacked-detail-sticky',
  // Tight stacked (≤ STACKED_TIGHT_BP): the top-band branch column as a drawer
  // over the history — collapsed by default; toggle / blank band / Escape close.
  'stacked-branch-drawer',
  // Stacked tiers (desktop sidebar seat): the repository list in the top band
  // under its 34% cap, and inside the tight drawer — which must stay open
  // across a switch made from within it.
  'stacked-repos',
  // The travelling fill behind an active row: every list that hosts it must
  // position it against its own scroller — a missing `position: relative`
  // walks the fill up to the panel — so each host is driven and measured here.
  'row-slider',
  // The real mermaid chunk (not the harness stub) under the shell's page
  // geometry with real scrollbars: a draw must never overflow the document.
  'mermaid-layout',
  // Served over http://127.0.0.1 so the loopback (local instance) branch of the
  // heavy-preview dialog is exercised; the file:// runners only see the remote one.
  'local-open',
]

const requested = Number.parseInt(process.env.E2E_CONCURRENCY ?? '', 10) || 3
const CONCURRENCY = Math.max(1, Math.min(requested, RUNNERS.length, availableParallelism()))
const TIMEOUT_MS = Number.parseInt(process.env.E2E_TIMEOUT_MS ?? '', 10) || 240_000

/** Run one runner and resolve with its exit status; logs stay buffered. */
function run(runner) {
  const file = fileURLToPath(new URL(`./${runner}.mjs`, import.meta.url))
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, TIMEOUT_MS)
    const finish = (result) => {
      clearTimeout(timer)
      resolve(result)
    }
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { out += chunk })
    child.on('error', (error) => { finish({ code: null, signal: null, out: out + String(error) }) })
    child.on('close', (code, signal) => { finish({ code, signal, out, timedOut }) })
  })
}

// A focused iteration still goes through this aggregator; unknown names fail.
const selected = process.env.E2E_RUNNERS?.split(',') ?? RUNNERS
if (selected.some((runner) => !RUNNERS.includes(runner))) throw new Error('unknown E2E_RUNNERS selection')
const queue = [...selected]
const failed = []
const worker = async () => {
  while (queue.length > 0) {
    const runner = queue.shift()
    process.stdout.write(`… ${runner}\n`)
    const { code, signal, out, timedOut } = await run(runner)
    // Emit one runner's log as one block, after it settles: concurrent runners
    // would otherwise interleave characters and hide which one failed.
    process.stdout.write(`\n── ${runner}${timedOut ? ` (killed after ${TIMEOUT_MS} ms)` : ''} ──\n${out}`)
    if (code !== 0) {
      const reason = timedOut ? `timeout after ${TIMEOUT_MS} ms`
        : code === null ? `signal ${signal ?? 'unknown'}` : `exit ${code}`
      failed.push(`${runner} (${reason})`)
    }
  }
}

console.log(`e2e: ${selected.length} runners, ${CONCURRENCY} at a time` + (requested !== CONCURRENCY ? ` (requested ${requested})` : ''))
await Promise.all(Array.from({ length: Math.min(CONCURRENCY, selected.length) }, worker))

if (failed.length > 0) {
  console.error(`\ne2e: ${failed.length}/${selected.length} runners FAILED:\n  - ${failed.join('\n  - ')}`)
  process.exit(1)
}
console.log(`\ne2e: all ${selected.length} runners PASS`)
