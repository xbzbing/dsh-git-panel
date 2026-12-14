import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { GitPanelRemote } from './rpc.js'
import type { GitSnapshot } from './types.js'
import type { OverviewMenuCommands } from './overview-menu.js'
import { opErrorText, type OpT } from './ops-modals.js'
import { tagPushRemotes } from './push-policy.js'
import { selectedRepo } from './repo-select.js'
import { menuOpenerOf } from './menu-bindings.js'

/** The write receipt is independent of sampling. Regular pushes of one tag do
 * not change the work tree; native tracking mappings still follow normal refresh. */
export function useTagPush(remote: GitPanelRemote, sessionId: string, root: string, currentSnapshot: () => GitSnapshot | null, t: OpT) {
  const scope = useMemo(() => ({ remote, sessionId, root }), [remote, sessionId, root])
  const scopeRef = useRef<typeof scope | null>(null)
  useLayoutEffect(() => {
    scopeRef.current = scope
    return () => { scopeRef.current = null }
  }, [scope])

  const [dialog, setDialog] = useState<{
    scope: typeof scope; repo: string; name: string; remotes: readonly string[]
    opener: HTMLElement | null
    notify: (text: string, success: boolean) => void
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busyScope, setBusyScope] = useState<typeof scope | null>(null)
  const inFlight = useRef<typeof scope | null>(null)
  const restoreOnClose = useRef<typeof dialog>(null)
  const busy = busyScope === scope
  const currentDialog = dialog?.scope === scope ? dialog : null

  const checkout = (repo: string): GitSnapshot | null => {
    if (scopeRef.current !== scope || selectedRepo(sessionId) !== repo) return null
    const snapshot = currentSnapshot()
    return snapshot?.root === root ? snapshot : null
  }
  const close = (target: NonNullable<typeof dialog>): void => {
    restoreOnClose.current = target
    setDialog(null)
  }
  const run = async (target: NonNullable<typeof dialog>, destination: string, inDialog: boolean): Promise<void> => {
    if (inFlight.current === scope || !target.remotes.includes(destination) || !tagPushRemotes(checkout(target.repo))?.includes(destination)) return
    inFlight.current = scope
    setBusyScope(scope)
    setError(null)
    const reportError = (message: string): void => {
      if (checkout(target.repo) === null) return
      if (inDialog) setError(message)
      else target.notify(message, false)
    }
    try {
      const result = await remote.run({ sessionId, action: { kind: 'tag-push', name: target.name, remote: destination, expectedRoot: root } })
      if (checkout(target.repo) === null) return
      if (!result.ok) reportError(opErrorText(result.error.code, result.error.message, t))
      else {
        // Both tag-pushed and the legacy snapshot-bearing success are done;
        // neither should replace the controller's snapshot.
        if (inDialog) close(target)
        target.notify(t('tag.pushDone', { name: target.name, remote: destination }), true)
      }
    } catch (cause) {
      reportError(cause instanceof Error ? cause.message : t('error.generic'))
    } finally {
      if (inFlight.current === scope) inFlight.current = null
      if (scopeRef.current === scope) setBusyScope(null)
    }
  }
  const pushTag: OverviewMenuCommands['pushTag'] = (row, name, remotes, notify) => {
    if (inFlight.current === scope || currentDialog !== null || row.checkoutRoot !== root
      || row.sessionId !== sessionId || checkout(row.repo) === null) return
    const target = { scope, repo: row.repo, name, remotes, notify, opener: menuOpenerOf(row) }
    if (remotes.length === 1) void run(target, remotes[0]!, false)
    else { setError(null); setDialog(target) }
  }
  return {
    busy,
    pushTag,
    dialog: currentDialog === null ? null : {
      name: currentDialog.name,
      remotes: currentDialog.remotes,
      available: tagPushRemotes(checkout(currentDialog.repo)) ?? [],
      busy,
      error,
      onConfirm: (destination: string): void => { void run(currentDialog, destination, true) },
      onClose: (): void => { if (inFlight.current !== scope) close(currentDialog) },
      restoreFocus: (): void => {
        // Unmounting due to a checkout/session switch is not a dialog dismissal.
        if (restoreOnClose.current !== currentDialog) return
        restoreOnClose.current = null
        const { opener, repo } = currentDialog
        if (opener?.isConnected === true && opener.getClientRects().length > 0 && checkout(repo) !== null) {
          opener.focus({ preventScroll: true })
        }
      },
    },
  }
}
