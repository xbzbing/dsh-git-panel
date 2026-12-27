/**
 * The commit file-diff dialog: a portaled card around the same DiffView the
 * changes pane renders inline, with the shared toolbar controls both surfaces
 * draw from (`diff-controls.tsx`: `renderDiffExpand` + `renderDiffModes`).
 */
import { createElement as h, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { JSX } from 'react'
import { FILE_COPY_MAX_BYTES, type GitDiffPayload } from './types.js'
import type { GitKey } from './locales.js'
import { CheckIcon, CloseIcon, CopyIcon, FileIcon } from './icons.js'
import { DiffView, diffSummary, type DiffMode } from './DiffView.js'
import { isBinaryDiff } from './diff.js'
import { formatBytes } from './bytes.js'
import { OVERLAY_ATTR, useDialogFocus, useModalBackgroundInert } from './dialog-focus.js'
import { pathCopyButton } from './path-copy-button.js'
import type { CopyFeedback } from './copy-feedback.js'
import type { GitPanelRemote } from './rpc.js'
import { renderDiffExpand, renderDiffModes } from './diff-controls.js'
import { PlatformTip } from './platform-tip.js'
import { CodePreview } from './files-preview.js'
import type { FileVersionControl, FileVersionState } from './file-version.js'
import type { DiffReview } from './DiffReviewBar.js'

/** The read-only file view and the copy action share one version read. Both
 * surfaces above (the commit overlay and the revision comparison) hand the
 * control itself down; `undefined` keeps the dialog diff-only. */
export interface FileVersionModal extends Omit<FileVersionControl, 'load'> {
  readonly view: 'diff' | 'file'
  readonly onView: (view: 'diff' | 'file') => void
}

/** A terminal version state the copy cannot use, with the reason to show. The
 * size rides along so the message names how far over the limit the file is. */
function versionIssueOf(state: FileVersionState): { key: GitKey; params?: Record<string, string> } | null {
  if (state.kind === 'tooLarge') {
    return { key: 'diff.versionTooLarge', params: { size: formatBytes(state.size ?? FILE_COPY_MAX_BYTES) } }
  }
  if (state.kind === 'binary') return { key: 'diff.versionBinary' }
  if (state.kind === 'absent') return { key: 'diff.versionAbsent' }
  return null
}

export interface FileDiffModalCbs {
  visible: boolean
  /** Diff text + new-side line count from the same query (null while loading). */
  data: GitDiffPayload | null
  error: boolean
  mode: DiffMode
  onMode: (mode: DiffMode) => void
  /** Whether the context is expanded for the next diff (the toolbar's state). */
  expanded: boolean
  /** Whether `data` was read with expanded context; lags `expanded` while a
   * context switch loads. */
  dataExpanded: boolean
  onExpand: (expand: boolean) => void
  onClose: () => void
  /** Click-to-copy state of the header path: idle until the user copies. */
  pathFeedback: CopyFeedback
  /** Writes the open diff's relative path (`copy()` defaults to it). */
  onCopyPath: () => void
  remote: GitPanelRemote
  sessionId: string
  compact: boolean
  /** Read-only file view + copy. Absent keeps the dialog diff-only. */
  version?: FileVersionModal
  /** Line comments into the composer (ADR-0039); memoized by the caller. */
  review?: DiffReview
  t: (key: GitKey, params?: Record<string, string | number>) => string
}

/** What a file-diff overlay compares: a commit against its first parent, or a
 * revision against the work tree (the "compare with" flow). */
export type FileDiffTarget =
  | { readonly path: string; readonly hash: string; readonly shortHash: string }
  | { readonly path: string; readonly rev: string; readonly label: string }

export function renderFileDiffModal(
  fileDiff: FileDiffTarget | null,
  cb: FileDiffModalCbs,
): JSX.Element | null {
  if (fileDiff === null || typeof document === 'undefined') return null
  return h(FileDiffModal, { key: 'file-diff-modal', fileDiff, cb })
}

/** Centered dialog showing a commit's or revision's file diff. Portaled to
 * document.body so it floats above the whole panel; the shared dialog hook
 * owns initial focus, Tab containment, Escape and focus restoration, and the
 * page behind it is inert for as long as this top layer is mounted. */
function FileDiffModal({ fileDiff, cb }: { readonly fileDiff: FileDiffTarget; readonly cb: FileDiffModalCbs }): JSX.Element {
  const commitSide = 'hash' in fileDiff
  const { visible, data, error, mode, onMode, expanded, dataExpanded, onExpand, onClose, pathFeedback, onCopyPath, remote, sessionId, compact, version, review, t } = cb
  const backdropRef = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef<HTMLButtonElement | null>(null)
  useDialogFocus(backdropRef, onClose, closeRef)
  useModalBackgroundInert(backdropRef)
  const view = version?.view ?? 'diff'
  // Compact drops the side-by-side mode (no room on a phone) and renders split
  // as unified instead; the preference itself is left untouched.
  const modes: DiffMode[] = compact ? ['unified', 'before', 'after'] : ['unified', 'split', 'before', 'after']
  const effMode: DiffMode = compact && mode === 'split' ? 'unified' : mode
  const sumEl = data !== null && data.text !== '' ? (() => { const s = diffSummary(data.text); return h('span', { key: 'sum', className: 'gp-modal__sum' }, [h('span', { key: 'a', className: 'gp-stats__add' }, `+${s.add}`), h('span', { key: 'd', className: 'gp-stats__del' }, `\u2212${s.del}`)]) })() : null
  // Icon-only, matching the changes pane's toolbar (shared controls). These act
  // on the diff, so in the file view they stay enabled and return there: the
  // alternative — removing them — collapsed the same six-button row to three and
  // read as a malfunction rather than as "not applicable here".
  const leaveFileView = (): void => { if (view === 'file') version?.onView('diff') }
  const controls = {
    mode: effMode,
    modes,
    onMode: (next: DiffMode) => { leaveFileView(); onMode(next) },
    expanded,
    onToggleExpand: () => { leaveFileView(); onExpand(!expanded) },
    t,
  }
  const expandEl = renderDiffExpand(controls)
  const modesEl = renderDiffModes(controls)
  const closeLabel = t('common.close')
  const closeEl = h(PlatformTip, {
    key: 'close',
    label: closeLabel,
    children: h('button', {
      ref: closeRef, type: 'button', className: 'gp-icon-btn gp-modal__close',
      'aria-label': closeLabel, onClick: onClose,
    }, h(CloseIcon, { size: 15 })),
  })
  // A text diff has something to read/copy; a binary/image diff does not. A
  // terminal version state (too large / binary / absent) keeps the control
  // visible and disabled with the reason as its label; a read error leaves it
  // clickable, so the next press retries instead of stranding the control.
  const copyable = data !== null && data.text !== '' && !isBinaryDiff(data.text)
  const issue = version === undefined ? null : versionIssueOf(version.state)
  const issueText = issue === null ? null : t(issue.key, issue.params)
  const failureText = version !== undefined && version.failure !== null ? t(version.failure) : null
  const copyLabel = issueText ?? (version !== undefined && version.feedback === 'copied'
    ? t('diff.copyAfterDone')
    : t('diff.copyAfter'))
  const copyEl = version === undefined || !copyable
    ? null
    : h(PlatformTip, {
      key: 'copy',
      label: copyLabel,
      children: h('button', {
        type: 'button',
        className: `gp-icon-btn gp-modal__copy${version.feedback === 'copied' ? ' gp-modal__copy--copied' : ''}${version.feedback === 'error' ? ' gp-modal__copy--error' : ''}`,
        'aria-label': copyLabel,
        'aria-busy': version.busy,
        disabled: version.busy || issueText !== null,
        onClick: version.copy,
      }, [
        version.feedback === 'copied' ? h(CheckIcon, { key: 'ok', size: 14 }) : h(CopyIcon, { key: 'i', size: 14 }),
        h('span', { key: 'live', className: 'gp-copy-live', 'aria-live': 'polite' },
          issueText
          ?? (version.feedback === 'copied'
            ? t('diff.copyAfterDone')
            : version.feedback === 'error' ? t('files.contentCopyFailed') : failureText ?? '')),
      ]),
    })
  // The label names the view the press switches to, so the button needs no
  // separate pressed state (a changing name plus `aria-pressed` reports the
  // same fact twice and reads as a shifting control).
  const viewLabel = t(view === 'file' ? 'diff.backToDiff' : 'diff.fileView')
  const viewEl = version === undefined
    ? null
    : h(PlatformTip, {
      key: 'view',
      label: viewLabel,
      children: h('button', {
        type: 'button',
        className: 'gp-icon-btn gp-modal__view',
        'aria-label': viewLabel,
        onClick: () => version.onView(view === 'file' ? 'diff' : 'file'),
      }, h(FileIcon, { size: 14 })),
    })
  // The header path doubles as its copy control, in the same shape as the
  // changes pane's and the files toolbar's (path-copy-button.tsx). `--copy`
  // carries the button affordance because the bare `.gp-modal__path` class is
  // shared with plain titles.
  const pathEl = pathCopyButton({
    elementKey: 'path',
    path: fileDiff.path,
    feedback: pathFeedback,
    onCopy: onCopyPath,
    t,
    rootClass: 'gp-modal__path',
    extraClass: 'gp-modal__path--copy',
    dirClass: 'gp-modal__dir',
    nameClass: 'gp-modal__name',
    checkSize: 12,
    separator: 'attached',
  })
  const barHead = [
    h('span', { key: 'fileicon', className: 'gp-modal__fileicon' }, h(FileIcon, { size: 15 })),
    pathEl,
    h('span', { key: 'hash', className: 'gp-modal__hash' }, commitSide ? fileDiff.shortHash : fileDiff.label),
    sumEl,
  ]
  // Compact mirrors the changes-pane toolbar: one row cannot fit header +
  // controls + close at phone widths, so the controls and a bordered close
  // button move to a dedicated second row (close at its far right).
  const barControls = [viewEl, copyEl, expandEl, modesEl, closeEl]
  const barChildren = compact
    ? [
      h('div', { key: 'brow1', className: 'gp-modal__bar-row' }, barHead),
      h('div', { key: 'brow2', className: 'gp-modal__bar-row gp-modal__bar-row--controls' }, barControls),
    ]
    : [...barHead, ...barControls]
  const versionBody = ((): JSX.Element | null => {
    if (version === undefined) return null
    const state = version.state
    if (state.kind === 'idle' || state.kind === 'loading') return h('div', { className: 'gp-empty' }, t('common.loading'))
    if (state.kind === 'ready') {
      return h('div', { key: 'file', className: 'gp-modal__file' },
        h(CodePreview, { content: state.content, path: fileDiff.path, wrap: true, visible, t }))
    }
    if (state.kind === 'tooLarge' || state.kind === 'binary' || state.kind === 'absent') {
      return h('div', { className: 'gp-empty' }, issueText ?? t('files.loadFailed'))
    }
    return h('div', { className: 'gp-empty' }, t('files.loadFailed'))
  })()
  const body = view === 'file'
    ? versionBody
    : data === null
      ? h('div', { className: 'gp-empty' }, error ? t('overview.diffFailed') : t('common.loading'))
      : h(DiffView, {
        key: 'diff', visible, text: data.text, mode: effMode, path: fileDiff.path, remote, sessionId,
        expanded: dataExpanded, truncated: data.truncated === true, newLines: data.newLines, t,
        ...(review === undefined ? {} : { review }),
        ...(commitSide ? { base: 'commit' as const, commit: fileDiff.hash } : { base: 'rev' as const, rev: fileDiff.rev }),
      })
  const modal = h('div', {
    ref: backdropRef,
    className: 'gp-modal-backdrop',
    // Declares this dialog as an overlay above the page, so the branch drawer's
    // Escape handler yields the keystroke instead of closing both layers.
    [OVERLAY_ATTR]: '',
    onClick: (e: { target: unknown; currentTarget: unknown }) => { if (e.target === e.currentTarget) onClose() },
  }, h('div', { className: 'gp-modal', role: 'dialog', 'aria-modal': true, 'aria-label': fileDiff.path }, [
    h('div', { key: 'bar', className: 'gp-modal__bar' }, barChildren),
    h('div', { key: 'scroll', className: 'gp-modal__scroll' }, body),
  ]))
  return createPortal(modal, document.body, 'file-diff-modal')
}
