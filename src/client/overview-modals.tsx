/**
 * Portaled write-op dialogs for the Git overview commit-action area:
 *  - TagCreateModal — name a tag (optionally annotated) at a commit.
 *  - ResetModal     — choose a reset mode (soft/mixed/hard); hard reveals the
 *                     tracked-change loss list and gates confirm behind an ack.
 * Both render through the shared `renderModalShell` primitive (backdrop /
 * Escape / portal / bar), supplying only their body + footer.
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import type { GitKey } from './locales.js'
import { ResetIcon, TagIcon } from './icons.js'
import { renderAiHint, renderConfirmModal, renderModalFooter, renderModalShell, type OpT } from './ops-modals.js'
import type { ResetMode } from './types.js'

interface TagCreateCbs {
  onClose: () => void
  onCreate: (name: string, message: string) => void | Promise<void>
  error: string | null
  compact: boolean
  pushHint: boolean
  t: OpT
}

/** Portaled dialog: name a tag (optionally annotated) at the chosen commit. */
export function renderTagCreateModal(target: { hash: string; shortHash: string }, cb: TagCreateCbs): JSX.Element | null {
  if (typeof document === 'undefined') return null
  return h(TagCreateModal, { target, ...cb })
}

function TagCreateModal({ target, onClose, onCreate, error, pushHint, t }: TagCreateCbs & { target: { hash: string; shortHash: string } }): JSX.Element | null {
  const [name, setName] = useState('')
  const [annotated, setAnnotated] = useState(false)
  const [message, setMessage] = useState('')
  const submit = (): void => { if (name.trim() !== '') void onCreate(name.trim(), annotated ? message : '') }
  return renderModalShell({
    onClose, title: t('tag.createTitle'), icon: h(TagIcon, { size: 15 }), hash: target.shortHash,
    portalKey: 'tag-create-modal', t,
    body: [
      h('input', {
        key: 'name', className: 'gp-input', placeholder: t('tag.namePlaceholder'), value: name, autoFocus: true,
        onChange: (e: { target: { value: string } }) => setName(e.target.value),
        onKeyDown: (e: { key: string }) => { if (e.key === 'Enter') submit() },
      }),
      h('label', { key: 'ann', className: 'gp-modal__check' }, [
        h('input', { key: 'cb', type: 'checkbox', className: 'gp-check', checked: annotated, onChange: () => setAnnotated((v) => !v) }),
        t('tag.annotated'),
      ]),
      annotated ? h('textarea', {
        key: 'msg', className: 'gp-input gp-input--area', placeholder: t('tag.messagePlaceholder'), value: message,
        onChange: (e: { target: { value: string } }) => setMessage(e.target.value),
      }) : null,
      pushHint ? h('div', { key: 'push-hint', className: 'gp-modal__hint' }, t('tag.createPushHint')) : null,
      renderAiHint(t),
      error !== null ? h('div', { key: 'err', className: 'gp-feedback' }, error) : null,
    ],
    footer: renderModalFooter({ onClose, onConfirm: submit, confirmLabel: t('tag.create'), confirmDisabled: name.trim() === '', danger: false, t }),
  })
}

interface TagPushModalProps {
  readonly name: string
  readonly remotes: readonly string[]
  readonly available: readonly string[]
  readonly busy: boolean
  readonly error: string | null
  readonly onConfirm: (remote: string) => void
  readonly onClose: () => void
  readonly restoreFocus: () => void
  readonly t: OpT
}

/** Shows the captured destinations even if the configuration changes; the user
 * can never confirm a removed destination or be silently switched to another. */
export function TagPushModal({ name, remotes, available, busy, error, onConfirm, onClose, restoreFocus, t }: TagPushModalProps): JSX.Element | null {
  const [selected, setSelected] = useState(() => remotes.includes('origin') ? 'origin' : remotes[0] ?? '')
  const listRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    listRef.current?.querySelector<HTMLInputElement>('input:checked:not(:disabled)')?.focus()
  }, [])
  return renderConfirmModal({
    title: t('tag.pushTitle'),
    body: t('tag.pushBody', { name }),
    extra: h('div', { key: 'remotes', className: 'gp-upstream__list', role: 'radiogroup', 'aria-label': t('tag.pushTitle'), ref: listRef }, remotes.map((remote) =>
      h('label', { key: remote, className: `gp-upstream__option${selected === remote ? ' gp-upstream__option--on' : ''}` }, [
        h('input', {
          key: 'choice', type: 'radio', name: 'gp-tag-push-remote', className: 'gp-check',
          checked: selected === remote, disabled: busy || !available.includes(remote), onChange: () => setSelected(remote),
        }),
        h('span', { key: 'name', className: 'gp-upstream__label', title: remote }, remote),
      ]))),
    confirmLabel: t('tag.pushTitle'),
    danger: false,
    error: error ?? (!available.includes(selected) ? t('tag.pushRemoteChanged') : null),
    confirmBusy: busy,
    confirmDisabled: !available.includes(selected),
    busyLabel: t('status.pushing'),
    onConfirm: () => onConfirm(selected),
    onClose,
    restoreFocus,
    t,
  })
}

interface ResetCbs {
  from: string
  dirty: boolean
  lostFiles: readonly string[]
  lostTotal: number
  lostTruncated: boolean
  /** Whether any *tracked* change exists at all (from the snapshot's counts,
   * which stay complete when the change list was truncated). */
  lostAny: boolean
  busy: boolean
  error: string | null
  onReset: (mode: ResetMode) => void | Promise<void>
  onClose: () => void
  t: OpT
}

/** Portaled dialog: choose a reset mode (soft/mixed/hard) for the current branch.
 * `hard` is the only mode that discards uncommitted work, so it reveals the
 * lost-file list and gates the confirm behind an explicit acknowledgement. */
export function renderResetModal(target: { hash: string; shortHash: string; subject: string }, cb: ResetCbs): JSX.Element | null {
  if (typeof document === 'undefined') return null
  return h(ResetModal, { target, ...cb })
}

function ResetModal({ target, from, dirty, lostFiles, lostTotal, lostTruncated, lostAny, busy, error, onReset, onClose, t }: ResetCbs & { target: { hash: string; shortHash: string; subject: string } }): JSX.Element | null {
  const [mode, setMode] = useState<ResetMode>('mixed')
  const [ack, setAck] = useState(false)
  // Switching away from hard clears a stale acknowledgement.
  useEffect(() => { if (mode !== 'hard') setAck(false) }, [mode])
  // So does a growing loss list: the acknowledgement was given for the set on
  // screen, and another process (the dsh AI) may dirty more files while the
  // dialog is open.
  useEffect(() => { setAck(false) }, [lostTotal, lostFiles.length])
  const modes: Array<{ value: ResetMode; label: GitKey; hint: GitKey }> = [
    { value: 'mixed', label: 'reset.modeMixed', hint: 'reset.mixedHint' },
    { value: 'soft', label: 'reset.modeSoft', hint: 'reset.softHint' },
    { value: 'hard', label: 'reset.modeHard', hint: 'reset.hardHint' },
  ]
  const confirmDisabled = busy || (mode === 'hard' && !ack)
  return renderModalShell({
    onClose, title: t('reset.title'), icon: h(ResetIcon, { size: 15 }), hash: target.shortHash,
    portalKey: 'reset-modal', t,
    body: [
      h('div', { key: 'txt', className: 'gp-modal__confirmtext' }, t('reset.body', { from, to: target.shortHash })),
      h('div', { key: 'modes', className: 'gp-reset__modes' }, modes.map((m) => h('label', {
        key: m.value, className: `gp-reset__mode${mode === m.value ? ' gp-reset__mode--on' : ''}${m.value === 'hard' ? ' gp-reset__mode--danger' : ''}`,
      }, [
        h('input', { key: 'r', type: 'radio', name: 'gp-reset-mode', className: 'gp-check', checked: mode === m.value, onChange: () => setMode(m.value) }),
        h('span', { key: 'tx', className: 'gp-reset__modetext' }, [
          h('span', { key: 'l', className: 'gp-reset__modelabel' }, t(m.label)),
          h('span', { key: 'h', className: 'gp-reset__modehint' }, t(m.hint)),
        ]),
      ]))),
      // Hard mode discards two separable things: uncommitted tracked changes
      // (unrecoverable) and any commits ahead of the target (reflog-recoverable).
      // Always state the orphaned-commit effect; list the uncommitted losses
      // only when there are any.
      mode === 'hard' ? h('div', { key: 'orphan', className: 'gp-reset__dirtywarn' }, t('reset.hardOrphan')) : null,
      // Shown when anything is lost OR the list itself was clipped: a truncated
      // snapshot can keep only untracked entries (they sort first in the clipped
      // tail), leaving lostTotal 0 while tracked changes are still at risk.
      mode === 'hard' && (lostTotal > 0 || lostTruncated) ? h('div', { key: 'lost', className: 'gp-reset__lost' }, [
        h('div', { key: 'w', className: 'gp-reset__warn' }, t('reset.hardWarn')),
        h('ul', { key: 'ul', className: 'gp-reset__lostlist' }, [
          ...lostFiles.map((p) => h('li', { key: p, title: p }, p)),
          lostTruncated ? h('li', { key: '_more', className: 'gp-reset__lostmore' }, t('reset.lostMore')) : null,
        ]),
      ]) : null,
      // Ack wording tracks whether uncommitted work is actually at risk.
      mode === 'hard' ? h('label', { key: 'ack', className: 'gp-modal__check gp-reset__ack' }, [
        h('input', { key: 'cb', type: 'checkbox', className: 'gp-check', checked: ack, onChange: () => setAck((v) => !v) }),
        t(lostAny ? 'reset.hardAck' : 'reset.hardAckClean'),
      ]) : null,
      dirty ? h('div', { key: 'dirty', className: 'gp-reset__dirtywarn' }, t('ops.dirtyWarn')) : null,
      renderAiHint(t),
      error !== null ? h('div', { key: 'err', className: 'gp-feedback' }, error) : null,
    ],
    footer: renderModalFooter({ onClose, onConfirm: () => void onReset(mode), confirmLabel: t('reset.confirm'), confirmDisabled, danger: mode === 'hard', t }),
    // Mid-flight the dialog stays put: its error line only renders here, so
    // dismissing it would swallow the reason the reset failed.
    ...(busy ? { busy: true } : {}),
  })
}
