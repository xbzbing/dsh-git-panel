import { useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import { renderConfirmModal, type OpT } from './ops-modals.js'
import type { ActionReply } from './op-runner.js'
import { canPublish, withFollowTagsHint } from './push-policy.js'
import type { GitAction, GitSnapshot } from './types.js'

export interface PublishModalProps {
  readonly snapshot: GitSnapshot
  readonly onAction: (action: GitAction) => Promise<ActionReply>
  readonly onClose: () => void
  /** A write can retire the publish control; keep its refusal outside the dialog. */
  readonly onReport: (message: string) => void
  readonly t: OpT
  /** Keep the opener's control disabled while the request is in flight. */
  readonly onBusyChange?: (busy: boolean) => void
}

/**
 * Confirm publishing a branch that exists only locally: `git push -u <remote>
 * HEAD` creates the same-named branch on the remote and sets it as upstream.
 * Shared by the overview status bar and the changes page toolbar so both entry
 * points carry one dialog (copy, scope guard, busy lock) instead of two.
 *
 * Mount only while open. A changed repository / branch / HEAD invalidates the
 * confirmation: the branch it would publish is no longer the one the user saw.
 */
export function PublishModal({ snapshot, onAction, onClose, onReport, t, onBusyChange }: PublishModalProps): JSX.Element | null {
  // The remote name is part of the scope: publish is the one action that sends
  // it on the wire (`push` uses the configured upstream). A repo whose primary
  // remote changes under an open dialog must re-confirm rather than create the
  // branch somewhere the user never saw.
  const scope = JSON.stringify([snapshot.root, snapshot.branch, snapshot.head, snapshot.remote?.name ?? null])
  const openedScope = useRef(scope)
  const current = useRef({ scope, snapshot })
  current.current = { scope, snapshot }
  const mounted = useRef(false)
  const inFlight = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const sameScope = scope === openedScope.current
  const remote = snapshot.remote

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // The branch lost the precondition (an upstream appeared, HEAD moved out of
  // the branch) or the scope changed: drop the stale confirmation rather than
  // publishing something the user never approved.
  useEffect(() => {
    if (inFlight.current || (sameScope && canPublish(snapshot))) return
    // `push -u` can set tracking for an unchanged branch even when all new
    // refs were rejected. Preserve a refusal when that refresh retires Publish.
    if (sameScope && error !== null) onReport(error)
    onClose()
  }, [sameScope, snapshot, busy, error, onReport, onClose])

  const runPublish = async (): Promise<void> => {
    // The ref closes the double-click window before React paints the busy state.
    if (inFlight.current || current.current.scope !== openedScope.current) return
    const target = current.current.snapshot
    if (target.remote === null || !canPublish(target)) return
    inFlight.current = true
    setError(null)
    setBusy(true)
    onBusyChange?.(true)
    try {
      const res = await onAction({ kind: 'publish', remote: target.remote.name })
      if (!mounted.current) return
      if (res.ok) onClose()
      else if (res.errorCode === 'push-partial') {
        if (current.current.scope === openedScope.current) onReport(res.error ?? t('error.generic'))
        onClose()
      } else if (current.current.scope === openedScope.current) setError(res.error ?? t('error.generic'))
    } catch (e) {
      if (mounted.current && current.current.scope === openedScope.current) setError(e instanceof Error ? e.message : t('error.generic'))
    } finally {
      inFlight.current = false
      if (mounted.current) setBusy(false)
      onBusyChange?.(false)
    }
  }

  if (!sameScope) return null
  return renderConfirmModal({
    title: t('status.publishConfirmTitle'),
    body: withFollowTagsHint(snapshot, t('status.publishConfirmBody', { branch: snapshot.branch ?? 'HEAD', remote: remote?.name ?? 'origin' }), t),
    confirmLabel: t('status.publishConfirm'),
    danger: false,
    error,
    confirmBusy: busy,
    busyLabel: t('status.publishing'),
    onConfirm: () => void runPublish(),
    onClose: () => { if (!inFlight.current) onClose() },
    t,
  })
}
