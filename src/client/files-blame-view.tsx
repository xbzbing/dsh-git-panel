/**
 * The blame card of the file browser's source view: what it says for the line
 * it was raised for — the commit that last changed it and the ways on from
 * there, the working-tree change of an uncommitted line, or why there is no
 * answer. Where the card is placed and when it opens are the source view's
 * business (`files-preview.tsx`).
 *
 * A commit's card is three lines, so that it covers as little of the code as
 * possible: the subject, who made the commit and when, and the actions. The
 * actions are icons in the panel's usual icon-button language; their hover
 * hint is their text.
 */
import { createElement as h } from 'react'
import type { JSX } from 'react'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { GitKey } from './locales.js'
import { CheckIcon, CloseIcon, CopyIcon, DiffIcon, LocateIcon } from './icons.js'
import { absoluteTime } from './time.js'
import { useCopyFeedback } from './copy-feedback.js'
import { ShortTip } from './platform-tip.js'
import { blameAgeText, blameRetryable, blameShortHash, type BlameIndex, type BlameState } from './blame-model.js'
import { BLAME_MAX_LINES, type FileBlameRange } from './types.js'

type T = (key: GitKey, params?: Record<string, string | number>) => string

export function BlameCard(props: {
  readonly state: BlameState
  /** The run of the line the card was raised for. */
  readonly run: FileBlameRange | undefined
  readonly index: BlameIndex | null
  readonly now: number
  /** A stale answer is not stated at once: the file is read again first. */
  readonly staleQuiet: boolean
  readonly onOpenDiff: (commit: string, path: string) => void
  readonly onLocate: (commit: string) => void
  readonly onRetry: () => void
  readonly onClose: () => void
  readonly t: T
}): JSX.Element {
  const { state, run, index, now, staleQuiet, onOpenDiff, onLocate, onRetry, onClose, t } = props
  // The copied value is the commit's full hash; the feedback is keyed to it,
  // so it can never carry over to the next commit the card describes.
  const { feedback, copy } = useCopyFeedback(run === undefined || run.commit === null ? null : run.commit)
  const close = h('button', {
    key: 'close', type: 'button', className: 'gp-icon-btn gp-blame-card__close',
    title: t('common.close'), 'aria-label': t('common.close'), onClick: onClose,
  }, h(CloseIcon, { size: 14 }))

  const waiting = h('div', { key: 'wait', className: 'gp-blame-card__status', role: 'status' }, [
    h(StateDot, { key: 'dot', state: 'ongoing', size: 14 }),
    h('span', { key: 'text' }, t('files.blameLoading')),
  ])
  const explain = (key: GitKey, params?: Record<string, string | number>): JSX.Element => {
    const retry = blameRetryable(state)
      ? h('button', { key: 'retry', type: 'button', className: 'gp-btn', onClick: onRetry }, t('common.retry'))
      : null
    return h('div', { key: 'explain', className: 'gp-blame-card__explain' }, [
      h('p', { key: 'text', role: retry === null ? 'status' : undefined }, t(key, params)),
      retry,
    ])
  }
  /** An icon action. `hint` is what the hover hint says, `name` the accessible
   * name; they differ only where the hint reports an outcome. */
  const action = (key: string, hint: string, name: string, extra: string, onClick: () => void, icon: JSX.Element | JSX.Element[]): JSX.Element =>
    h(ShortTip, { key, label: hint, children: h('button', {
      type: 'button', className: `gp-icon-btn gp-blame-card__act${extra}`, 'aria-label': name, onClick,
    }, icon) })

  let body: JSX.Element
  if (state.kind === 'loading' || state.kind === 'idle' || (state.kind === 'stale' && staleQuiet)) body = waiting
  else if (state.kind === 'stale') body = explain('files.blameStale')
  else if (state.kind === 'failed') body = explain('files.blameFailed')
  else if (state.kind === 'untracked') body = explain('files.blameUntracked')
  else if (state.kind === 'too-large') body = explain('files.blameTooLarge', { max: BLAME_MAX_LINES })
  else if (state.kind === 'unavailable') body = explain('files.blameUnavailable')
  else if (run === undefined || run.commit === null) {
    body = h('div', { key: 'uncommitted', className: 'gp-blame-card__body' }, [
      h('div', { key: 'subject', className: 'gp-blame-card__subject' }, t('files.blameUncommitted')),
      h('div', { key: 'where', className: 'gp-blame-card__meta' }, [
        h('span', { key: 'lines', className: 'gp-blame-card__meta-quiet' }, linesText(run, t)),
        h('span', { key: 'hint', className: 'gp-blame-card__meta-author' }, t('files.blameUncommittedHint')),
      ]),
    ])
  } else {
    const hash = run.commit
    const commit = index?.commits.get(hash)
    const copied = feedback === 'copied'
    const failed = feedback === 'error'
    const outcome = copied ? 'files.copied' : 'files.contentCopyFailed'
    body = h('div', { key: 'commit', className: 'gp-blame-card__body' }, [
      // One line: the whole subject is the hover hint of the line.
      h('div', { key: 'subject', className: 'gp-blame-card__subject', title: commit?.subject }, commit?.subject),
      h('div', { key: 'who', className: 'gp-blame-card__meta' }, [
        // The date and the time; how long ago that was is the hover hint.
        h('span', {
          key: 'time', className: 'gp-blame-card__meta-quiet',
          title: commit === undefined ? undefined : blameAgeText(commit.time * 1000, now, t),
        }, commit === undefined ? '' : absoluteTime(commit.time * 1000)),
        h('span', { key: 'author', className: 'gp-blame-card__meta-author' }, commit?.author),
        h('code', { key: 'hash', className: 'gp-blame-card__hash' }, blameShortHash(hash)),
        // A run of one line is the line the card sits by; longer ones say so.
        ...(run.count > 1 ? [h('span', { key: 'lines', className: 'gp-blame-card__meta-quiet' }, linesText(run, t))] : []),
      ]),
      h('div', { key: 'actions', className: 'gp-blame-card__actions' }, [
        action('diff', t('files.blameShowDiff'), t('files.blameShowDiff'), '', () => onOpenDiff(hash, run.origPath), h(DiffIcon, { size: 15 })),
        action('locate', t('files.blameLocate'), t('files.blameLocate'), '', () => onLocate(hash), h(LocateIcon, { size: 15 })),
        // The hint reports the copy's outcome; the name stays what the button does.
        action('copy', t(copied || failed ? outcome : 'files.blameCopyHash'), t('files.blameCopyHash'),
          copied ? ' gp-blame-card__act--copied' : failed ? ' gp-blame-card__act--error' : '', () => copy(hash), [
            copied ? h(CheckIcon, { key: 'ok', size: 15 }) : h(CopyIcon, { key: 'icon', size: 15 }),
            h('span', { key: 'live', className: 'gp-copy-live', 'aria-live': 'polite' }, feedback === 'idle' ? '' : t(outcome)),
          ]),
      ]),
    ])
  }
  return h('div', { className: 'gp-blame-card__inner' }, [close, body])
}

/** "Line N" or "Lines A–B", in the dictionary's own wording. */
function linesText(run: FileBlameRange | undefined, t: T): string {
  if (run === undefined) return ''
  return run.count === 1
    ? t('files.blameLine', { line: run.start })
    : t('files.blameLines', { start: run.start, end: run.start + run.count - 1 })
}
