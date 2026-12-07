/**
 * Rows of the overview surfaces: the commit row (history list), the changed-file
 * tree (detail pane) and the hover card that shows a commit's full message.
 * Split out of OverviewTab so the row memo and its props live next to the JSX
 * they guard, and the tab file keeps only orchestration.
 */
import { createElement as h, memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FocusEvent as ReactFocusEvent, JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { GraphCommit } from './types.js'
import type { GitKey } from './locales.js'
import type { CommitHover, CommitHoverAnchor } from './overview-hooks.js'
import { ChevronIcon } from './icons.js'
import { CommitGraph } from './CommitGraph.js'
import type { GraphRow } from './git-graph.js'
import type { buildFileTree } from './file-tree.js'
import { absoluteDateTime, absoluteTime, timeAgo } from './time.js'
import { statusChar, statusClass } from './status.js'

export interface HoverCardCbs {
  t: (key: GitKey, params?: Record<string, string | number>) => string
}

export function renderHoverCard(
  hover: CommitHover | null,
  body: string | null,
  t: HoverCardCbs['t'],
  onDismiss: () => void,
): JSX.Element | null {
  if (hover === null || typeof document === 'undefined') return null
  return createPortal(h(CommitPreviewCard, { key: hover.commit.hash, hover, body, t, onDismiss }), document.body, 'commit-hovercard')
}

const CARD_GAP = 8
const CARD_INSET = 24
const CARD_MARGIN = 8
const CARD_MIN_WIDTH = 240

/** Capture the row rectangle before scroll or reflow can move it. */
function hoverAnchorOf(el: HTMLElement): CommitHoverAnchor {
  const rect = el.getBoundingClientRect()
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width }
}

/**
 * Read-only preview of a commit's full message. It carries no pointer
 * interaction on purpose: hovering a row previews, clicking opens the detail,
 * and the card must never capture the cursor while the list is being scanned.
 */
function CommitPreviewCard({ hover, body, t, onDismiss }: {
  hover: CommitHover
  body: string | null
  t: HoverCardCbs['t']
  onDismiss: () => void
}): JSX.Element {
  const cardRef = useRef<HTMLDivElement | null>(null)
  const [top, setTop] = useState<number | null>(null)
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined)
  const viewportWidth = typeof window === 'undefined' ? 1200 : window.innerWidth
  const width = Math.max(CARD_MIN_WIDTH, Math.min(hover.anchor.width - CARD_INSET * 2, viewportWidth - CARD_MARGIN * 2))
  const left = Math.max(CARD_MARGIN, Math.min(hover.anchor.left + CARD_INSET, viewportWidth - width - CARD_MARGIN))
  // The card is below the row when it fits, otherwise above it. Measuring after
  // paint keeps a late-arriving body from pushing the card off the viewport.
  useLayoutEffect(() => {
    const el = cardRef.current
    if (el === null) return
    const place = (): void => {
      const height = el.offsetHeight
      const below = hover.anchor.bottom + CARD_GAP
      const above = hover.anchor.top - CARD_GAP - height
      const next = below + height <= window.innerHeight - CARD_MARGIN ? below : Math.max(CARD_MARGIN, above)
      setTop(next)
      setMaxHeight(Math.max(160, Math.min(Math.round(window.innerHeight * 0.6), window.innerHeight - CARD_MARGIN - next)))
    }
    place()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    observer?.observe(el)
    window.addEventListener('resize', place)
    return () => { observer?.disconnect(); window.removeEventListener('resize', place) }
  }, [hover, body])
  // A row-anchored card cannot follow the list, so a scroll closes it instead
  // of leaving it floating over rows it no longer describes.
  useEffect(() => {
    const dismiss = (): void => onDismiss()
    window.addEventListener('scroll', dismiss, true)
    return () => window.removeEventListener('scroll', dismiss, true)
  }, [onDismiss])
  return h('div', {
    ref: cardRef,
    className: 'gp-hovercard',
    'data-gp-tip-kind': 'detail',
    'aria-hidden': 'true',
    style: { left, top: top ?? hover.anchor.bottom + CARD_GAP, width, maxHeight, boxSizing: 'border-box', visibility: top === null ? 'hidden' : 'visible' },
  }, [
    h('div', { key: 'subj', className: 'gp-hovercard__subject' }, hover.commit.subject),
    h('div', { key: 'meta', className: 'gp-hovercard__meta' }, [
      h('span', { key: 'h', className: 'gp-commit-hash' }, hover.commit.shortHash),
      h('span', { key: 'a' }, hover.commit.author),
      h('span', { key: 't' }, absoluteDateTime(hover.commit.dateIso)),
    ]),
    body === null
      ? h('div', { key: 'l', className: 'gp-hovercard__loading' }, t('common.loading'))
      : body === ''
        ? h('div', { key: 'e', className: 'gp-hovercard__loading' }, t('overview.noMessage'))
        : h('pre', { key: 'body', className: 'gp-hovercard__body' }, body),
  ])
}

export interface RowProps {
  row: GraphRow
  selected: boolean
  current: boolean
  gridTpl: string
  /** Column set (commit-columns.ts): the hash and author tracks are dropped
   * before the row is allowed to overflow its own width. */
  showHash: boolean
  showAuthor: boolean
  laneCount: number
  now: number
  compact: boolean
  /** Two-line rows without compact's touch padding; hover stays decorative (no
   * message card — the stacked layout shows the detail below the list). */
  stacked: boolean
  rowH: number
  /** Takes the row's commit rather than closing over it, so this props object
   * keeps a stable identity across renders and `memo` can skip the row. */
  onSelect: (commit: GraphCommit) => void
  onHoverEnter: (commit: GraphCommit, anchor: CommitHoverAnchor) => void
  onHoverLeave: () => void
  /** Right-click props for this commit row (absent on hosts without menus). */
  menu?: (commit: { hash: string; shortHash: string; subject: string }) => Record<string, unknown>
  t: (key: GitKey, params?: Record<string, string | number>) => string
}

export const CommitRow = memo(function CommitRow({ row, ...cb }: RowProps): JSX.Element {
  const c = row.commit
  const refChips = c.refs.map((r) => h('span', {
    key: r.name,
    className: `gp-ref-chip${r.head ? ' gp-ref-chip--head' : ''}${r.kind === 'remote' ? ' gp-ref-chip--remote' : ''}${r.kind === 'tag' ? ' gp-ref-chip--tag' : ''}`,
  }, r.name))
  const graphCell = h('div', { key: 'g', className: 'gp-graph-cell' }, h(CommitGraph, { row, laneCount: cb.laneCount, rowH: cb.rowH, current: cb.current }))
  // Compact: two stacked lines (subject / hash·author·time) beside the graph,
  // taller rows for touch, and no hover handlers (tap drills into the detail).
  // Stacked reuses the two-line shape at pointer density with a CSS hover tint:
  // the message lives in the detail pane right below, so no card and no fetch.
  if (cb.compact || cb.stacked) {
    return h('div', {
      key: c.hash,
      className: `gp-commit-row gp-commit-row--compact${cb.selected ? ' gp-commit-row--active' : ''}`,
      style: { gridTemplateColumns: cb.gridTpl, height: `${cb.rowH}px` },
      onClick: () => cb.onSelect(c),
      ...cb.menu?.({ hash: c.hash, shortHash: c.shortHash, subject: c.subject }),
    }, [
      graphCell,
      h('div', { key: 'tx', className: 'gp-commit-lines' }, [
        h('div', { key: 's', className: 'gp-commit-subject' }, [...refChips, c.subject]),
        h('div', { key: 'm', className: 'gp-commit-sub' }, [
          h('span', { key: 'h', className: 'gp-commit-hash' }, c.shortHash),
          h('span', { key: 'a', className: 'gp-commit-author' }, c.author),
          h('span', { key: 'd', className: 'gp-commit-date', title: absoluteTime(c.dateIso) }, timeAgo(c.dateIso, cb.now, cb.t)),
        ]),
      ]),
    ])
  }
  const menuProps = cb.menu?.({ hash: c.hash, shortHash: c.shortHash, subject: c.subject }) ?? {}
  const anchor = h('div', {
    key: c.hash,
    className: `gp-commit-row${cb.selected ? ' gp-commit-row--active' : ''}`,
    style: { gridTemplateColumns: cb.gridTpl },
    onClick: () => cb.onSelect(c),
    ...menuProps,
    role: 'button',
    tabIndex: 0,
    'aria-label': `${c.subject} · ${c.shortHash}`,
    onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (typeof menuProps.onKeyDown === 'function') menuProps.onKeyDown(event)
      if (event.defaultPrevented || event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
      event.preventDefault()
      cb.onSelect(c)
    },
    // Hover only for a real pointer: a tap synthesizes mouseenter and never
    // sends mouseleave, so on a touch screen the card would stay up until the
    // next row was tapped (the same rule `tip.tsx` applies).
    onPointerEnter: (e: { pointerType: string; currentTarget: HTMLElement }) => {
      if (e.pointerType === 'mouse') cb.onHoverEnter(c, hoverAnchorOf(e.currentTarget))
    },
    onPointerLeave: (e: { pointerType: string }) => { if (e.pointerType === 'mouse') cb.onHoverLeave() },
    // Keyboard focus previews too, but only when the browser reports a visible
    // focus ring: a mouse click focuses the row without asking for a card.
    onFocus: (e: ReactFocusEvent<HTMLDivElement>) => {
      if (e.currentTarget.matches(':focus-visible')) cb.onHoverEnter(c, hoverAnchorOf(e.currentTarget))
    },
    onBlur: () => cb.onHoverLeave(),
  }, [
    graphCell,
    h('div', { key: 's', className: 'gp-commit-subject' }, [...refChips, c.subject]),
    cb.showHash ? h('div', { key: 'h', className: 'gp-commit-hash' }, c.shortHash) : null,
    cb.showAuthor ? h('div', { key: 'a', className: 'gp-commit-author' }, c.author) : null,
    h('div', { key: 'd', className: 'gp-commit-date', title: absoluteTime(c.dateIso) }, timeAgo(c.dateIso, cb.now, cb.t)),
  ])
  // The wrapper keeps the row's grid height; the card itself is portalled.
  return h('div', { key: c.hash, className: 'gp-commit-preview' }, anchor)
})

export interface FileTreeCbs {
  activePath: string | null
  openTitle: string
  onOpen: (path: string) => void
  collapsed: ReadonlySet<string>
  onToggleDir: (path: string) => void
  expandLabel: string
  collapseLabel: string
}

export function renderFileTree(nodes: ReturnType<typeof buildFileTree>, cb: FileTreeCbs): JSX.Element {
  const rows: JSX.Element[] = []
  const walk = (list: ReturnType<typeof buildFileTree>, depth: number): void => {
    for (const node of list) {
      if (node.dir) {
        const isCollapsed = cb.collapsed.has(node.path)
        rows.push(h('div', {
          key: node.path,
          className: 'gp-tree-row gp-tree-row--dir',
          style: { paddingLeft: 10 + depth * 14 },
          title: isCollapsed ? cb.expandLabel : cb.collapseLabel,
          role: 'button',
          tabIndex: 0,
          'aria-expanded': !isCollapsed,
          onClick: () => cb.onToggleDir(node.path),
          onKeyDown: (e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cb.onToggleDir(node.path) }
          },
        }, [
          h(ChevronIcon, { key: 'c', size: 11, open: !isCollapsed }),
          h('span', { key: 'n', className: 'gp-tree-name' }, node.name),
        ]))
        if (!isCollapsed) walk(node.children, depth + 1)
      } else {
        const status = String(node.meta ?? 'modified')
        const active = cb.activePath === node.path
        rows.push(h('div', {
          key: node.path,
          className: `gp-tree-row${active ? ' gp-tree-row--active' : ''}`,
          style: { paddingLeft: 10 + depth * 14 },
          title: cb.openTitle,
          onClick: () => cb.onOpen(node.path),
        }, [
          h('span', { key: 'st', className: `gp-status-badge ${statusClass(status)}` }, (statusChar[status] ?? status[0] ?? 'M').toUpperCase()),
          h('span', { key: 'n', className: 'gp-tree-name' }, node.name),
        ]))
      }
    }
  }
  walk(nodes, 0)
  return h('div', {}, rows)
}
