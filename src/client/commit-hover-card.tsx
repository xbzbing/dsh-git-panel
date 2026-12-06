/** Public platform positioning/lifetime, with plugin-owned commit content. */
import { createElement as h, useContext, useEffect, useState } from 'react'
import type { JSX, ReactNode, RefObject } from 'react'
import { HoverCard, HoverCardGroup, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { GraphCommit } from './types.js'
import type { GitKey } from './locales.js'
import { absoluteDateTime } from './time.js'
import { TipSuppressedContext } from './tip-context.js'

export const hasCommitHoverCard = HoverCard !== undefined

export interface CommitPreviewProps {
  commit: GraphCommit
  anchor: JSX.Element
  disabled: boolean
  scope: string
  widthAnchorRef: RefObject<HTMLElement | null>
  readPreview: (hash: string, signal?: AbortSignal) => Promise<string | null>
  t: (key: GitKey, params?: Record<string, string | number>) => string
}

function CommitPreviewContent({ commit, readPreview, t }: Pick<CommitPreviewProps, 'commit' | 'readPreview' | 't'>): JSX.Element {
  const [message, setMessage] = useState<{ body: string | null; failed: boolean }>({ body: null, failed: false })
  const hash = commit.hash
  useEffect(() => {
    let current = true
    const request = new AbortController()
    setMessage({ body: null, failed: false })
    void readPreview(hash, request.signal).then((body) => {
      if (current) setMessage({ body, failed: body === null })
    })
    return () => { current = false; request.abort() }
  }, [hash, readPreview])
  return h('div', {
    className: 'gp-hovercard gp-hovercard--content',
    'data-gp-tip-kind': 'detail',
    // Portal events retain React ancestry; reading/selecting the card must not
    // activate a row or the panel's keyboard shortcuts.
    onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
    onPointerDown: (event: { stopPropagation: () => void }) => event.stopPropagation(),
    onKeyDown: (event: { stopPropagation: () => void }) => event.stopPropagation(),
  }, [
    h('div', { key: 'subj', className: 'gp-hovercard__subject' }, commit.subject),
    h('div', { key: 'meta', className: 'gp-hovercard__meta' }, [
      h('span', { key: 'h', className: 'gp-commit-hash' }, commit.shortHash),
      h('span', { key: 'a' }, commit.author),
      h('span', { key: 't' }, absoluteDateTime(commit.dateIso)),
    ]),
    message.failed
      ? h('div', { key: 'error', className: 'gp-hovercard__loading', role: 'status' }, t('overview.detailFailed'))
      : message.body === null
        ? h('div', { key: 'loading', className: 'gp-hovercard__loading', role: 'status' }, [
          h(StateDot, { key: 'dot', state: 'ongoing', size: 12 }), t('common.loading'),
        ])
        : message.body === ''
          ? h('div', { key: 'empty', className: 'gp-hovercard__loading' }, t('overview.noMessage'))
          : h('pre', { key: 'body', className: 'gp-hovercard__body' }, message.body),
  ])
}

export function CommitPreview({ anchor, disabled, scope, widthAnchorRef, ...content }: CommitPreviewProps): JSX.Element {
  const ownerSuppressed = useContext(TipSuppressedContext)
  const suppressed = disabled || ownerSuppressed
  if (!hasCommitHoverCard) return anchor
  return h('div', { className: 'gp-commit-preview' }, h(HoverCard, {
    key: scope,
    anchor,
    // A disabled/fading shell never retains readable content behind a menu.
    content: suppressed ? null : h(CommitPreviewContent, content),
    disabled: suppressed,
    inline: true,
    variant: 'preview',
    widthAnchorRef,
    grouped: true,
    openDelayMs: 260,
  }))
}

/** Keep the real scroller/virtual rows untouched; coordinate their cards only. */
export function CommitPreviewGroup({ children }: { children: ReactNode }): JSX.Element {
  return HoverCardGroup !== undefined
    ? h(HoverCardGroup, { className: 'gp-commit-preview-group', children })
    : h('div', { className: 'gp-commit-preview-group' }, children)
}
