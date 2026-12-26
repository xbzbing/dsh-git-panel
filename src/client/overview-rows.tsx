/**
 * Rows of the overview surfaces: the commit row (history list), the changed-file
 * tree (detail pane) and the read-only preview of a commit message. Split out of
 * OverviewTab so the row memo and its props live next to the JSX they guard, and
 * the tab file keeps only orchestration.
 */
import { createElement as h, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FocusEvent as ReactFocusEvent, JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { GraphCommit } from './types.js'
import type { GitKey } from './locales.js'
import type { CommitHover } from './overview-hooks.js'
import { ChevronIcon } from './icons.js'
import { CommitGraph } from './CommitGraph.js'
import type { GraphRow } from './git-graph.js'
import type { buildFileTree } from './file-tree.js'
import { absoluteDateTime, absoluteTime, timeAgo } from './time.js'
import { statusChar, statusClass } from './status.js'
import { clipPreviewBody, fitPreview } from './preview-fit.js'

export interface PreviewCardCbs {
  t: (key: GitKey, params?: Record<string, string | number>) => string
}

export function renderCommitPreview(
  hover: CommitHover | null,
  body: string | null,
  failed: boolean,
  t: PreviewCardCbs['t'],
  onDismiss: () => void,
): JSX.Element | null {
  if (hover === null || typeof document === 'undefined') return null
  return createPortal(h(CommitPreviewCard, { key: hover.commit.hash, hover, body, failed, t, onDismiss }), document.body, 'commit-hovercard')
}

/** The vertical band the card must stay inside: its panel, not the window. */
function previewBandOf(row: HTMLElement, viewportHeight: number): { top: number; bottom: number } {
  const panel = row.closest('.gp-panel')
  const rect = panel === null ? undefined : panel.getBoundingClientRect()
  if (rect === undefined) return { top: 0, bottom: viewportHeight }
  return { top: Math.max(0, rect.top), bottom: Math.min(viewportHeight, rect.bottom) }
}

interface CardBox {
  readonly top: number
  readonly left: number
  readonly width: number
  readonly maxHeight: number
  /** The body is taller than the space it got: the card says where the rest is. */
  readonly overflow: boolean
}

/**
 * Read-only preview of a commit's message. It carries no pointer interaction on
 * purpose: hovering a row previews, clicking opens the detail, and the card must
 * never capture the cursor while the list is being scanned. A press inside its
 * rectangle is swallowed, so the covered row underneath is never selected by a
 * click the user aimed at the card.
 */
function CommitPreviewCard({ hover, body, failed, t, onDismiss }: {
  hover: CommitHover
  body: string | null
  failed: boolean
  t: PreviewCardCbs['t']
  onDismiss: () => void
}): JSX.Element {
  const cardRef = useRef<HTMLDivElement | null>(null)
  const [box, setBox] = useState<CardBox | null>(null)
  const clip = useMemo(() => clipPreviewBody(body ?? ''), [body])
  // The body arrives after the first paint, the row moves with a reflow and the
  // panel resizes, so the placement is re-measured after every render. A pass
  // that computes the same numbers hands React its previous state and stops.
  const place = useCallback((): void => {
    const el = cardRef.current
    if (el === null) return
    const row = hover.anchorEl
    if (!row.isConnected) { onDismiss(); return }
    const anchor = row.getBoundingClientRect()
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const fit = fitPreview(
      { left: anchor.left, top: anchor.top, right: anchor.right, bottom: anchor.bottom, width: anchor.width },
      el.offsetHeight,
      viewport,
      previewBandOf(row, viewport.height),
    )
    // A panel with no room beside the row gets no preview: a stub that covers
    // the row (or paints outside the panel) is worse than none.
    if (fit === null) { onDismiss(); return }
    const bodyEl = el.querySelector('.gp-hovercard__body')
    const overflow = bodyEl !== null && bodyEl.scrollHeight - bodyEl.clientHeight > 1
    setBox((prev) => prev !== null && prev.top === fit.top && prev.left === fit.left && prev.width === fit.width
      && prev.maxHeight === fit.maxHeight && prev.overflow === overflow
      ? prev
      : { top: fit.top, left: fit.left, width: fit.width, maxHeight: fit.maxHeight, overflow })
  }, [hover, onDismiss])
  // Coalesce render-driven measurements into the next frame. Even unchanged
  // geometry can enqueue synchronous work from a layout effect while other
  // updates are pending, hitting React's nested-update limit (#183).
  const frame = useRef(0)
  const queue = useCallback((): void => {
    if (frame.current !== 0) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      place()
    })
  }, [place])
  // Clear the pending marker as well as the frame: effect replay reuses refs.
  // Run before the layout setup below, including when the callback changes.
  useLayoutEffect(() => () => {
    if (frame.current !== 0) cancelAnimationFrame(frame.current)
    frame.current = 0
  }, [queue])
  useLayoutEffect(queue)
  useEffect(() => {
    const el = cardRef.current
    if (el === null) return
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { place() })
    observer?.observe(el)
    // A panel resize moves the anchor row without resizing the card.
    const panel = hover.anchorEl.closest('.gp-panel')
    if (panel !== null) observer?.observe(panel)
    window.addEventListener('resize', place)
    return () => { observer?.disconnect(); window.removeEventListener('resize', place) }
  }, [place, hover.anchorEl])
  // The card itself ignores the pointer, so a press inside its rectangle would
  // reach the row it covers. Swallow exactly that gesture — a press on a covered
  // row, and the focus a mousedown would move into it — then drop the card. A
  // toolbar, the list background or an overlay above the card passes through.
  useEffect(() => {
    const coveredRow = (event: MouseEvent): Element | null => {
      const el = cardRef.current
      if (el === null) return null
      const card = el.getBoundingClientRect()
      if (event.clientX < card.left || event.clientX > card.right || event.clientY < card.top || event.clientY > card.bottom) return null
      const target = event.target
      if (!(target instanceof Element)) return null
      const row = target.closest('.gp-commit-row')
      // The anchor row wins: a press on it is a normal row interaction.
      return row === hover.anchorEl ? null : row
    }
    const hold = (event: MouseEvent): void => {
      if (coveredRow(event) === null) return
      event.preventDefault()
      event.stopPropagation()
    }
    const dismiss = (event: MouseEvent): void => {
      if (coveredRow(event) === null) return
      event.preventDefault()
      event.stopPropagation()
      onDismiss()
    }
    document.addEventListener('mousedown', hold, true)
    document.addEventListener('click', dismiss, true)
    document.addEventListener('auxclick', dismiss, true)
    document.addEventListener('contextmenu', dismiss, true)
    return () => {
      document.removeEventListener('mousedown', hold, true)
      document.removeEventListener('click', dismiss, true)
      document.removeEventListener('auxclick', dismiss, true)
      document.removeEventListener('contextmenu', dismiss, true)
    }
  }, [hover, onDismiss])
  // Escape closes the preview, like the platform hover surfaces. It stays the
  // owner's key: no stopPropagation, so an open modal still handles its own Escape.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onDismiss() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onDismiss])
  // The card is `aria-hidden`: the status marks stay visual, the detail pane is
  // the announced surface.
  const status = failed
    ? h('div', { key: 'f', className: 'gp-hovercard__status' }, t('overview.detailFailed'))
    : body === null
      ? h('div', { key: 'l', className: 'gp-hovercard__status' }, [
        h(StateDot, { key: 'd', state: 'ongoing', size: 12 }),
        t('common.loading'),
      ])
      : clip.text === ''
        ? h('div', { key: 'e', className: 'gp-hovercard__status' }, t('overview.noMessage'))
        : h('pre', { key: 'body', className: 'gp-hovercard__body' }, clip.text)
  return h('div', {
    ref: cardRef,
    className: 'gp-hovercard',
    'data-gp-tip-kind': 'detail',
    'aria-hidden': 'true',
    style: {
      left: box?.left ?? 0,
      top: box?.top ?? 0,
      width: box?.width ?? 0,
      maxHeight: box?.maxHeight,
      visibility: box === null ? 'hidden' : 'visible',
    },
  }, [
    h('div', { key: 'subj', className: 'gp-hovercard__subject' }, hover.commit.subject),
    h('div', { key: 'meta', className: 'gp-hovercard__meta' }, [
      h('span', { key: 'h', className: 'gp-commit-hash' }, hover.commit.shortHash),
      h('span', { key: 'a' }, hover.commit.author),
      h('span', { key: 't' }, absoluteDateTime(hover.commit.dateIso)),
    ]),
    status,
    body !== null && !failed && clip.text !== '' && (clip.clipped || box?.overflow === true)
      ? h('div', { key: 'more', className: 'gp-hovercard__more' }, t('overview.previewMore'))
      : null,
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
  onHoverEnter: (commit: GraphCommit, row: HTMLElement) => void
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
  const menuProps = cb.menu?.({ hash: c.hash, shortHash: c.shortHash, subject: c.subject }) ?? {}
  const onActivateKey = (event: ReactKeyboardEvent<HTMLDivElement>, before: () => void): void => {
    if (typeof menuProps.onKeyDown === 'function') menuProps.onKeyDown(event)
    if (event.defaultPrevented || event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    before()
    cb.onSelect(c)
  }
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
      ...menuProps,
      role: 'button',
      tabIndex: 0,
      'aria-label': `${c.subject} · ${c.shortHash}`,
      onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => onActivateKey(event, () => {}),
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
  const anchor = h('div', {
    key: c.hash,
    className: `gp-commit-row${cb.selected ? ' gp-commit-row--active' : ''}`,
    style: { gridTemplateColumns: cb.gridTpl },
    onClick: () => { cb.onHoverLeave(); cb.onSelect(c) },
    ...menuProps,
    role: 'button',
    tabIndex: 0,
    'aria-label': `${c.subject} · ${c.shortHash}`,
    onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
      onActivateKey(event, () => cb.onHoverLeave())
    },
    // Hover for every real pointer (mouse, pen, trackpad); only a touch tap is
    // excluded: it synthesizes mouseenter without a later mouseleave, so the
    // card would stay up until the next row was tapped (the rule `tip.tsx` applies).
    onPointerEnter: (e: { pointerType: string; currentTarget: HTMLElement }) => {
      if (e.pointerType !== 'touch') cb.onHoverEnter(c, e.currentTarget)
    },
    onPointerLeave: (e: { pointerType: string }) => { if (e.pointerType !== 'touch') cb.onHoverLeave() },
    // Keyboard focus previews too, but only when the browser reports a visible
    // focus ring: a mouse click focuses the row without asking for a card.
    onFocus: (e: ReactFocusEvent<HTMLDivElement>) => {
      if (e.currentTarget.matches(':focus-visible')) cb.onHoverEnter(c, e.currentTarget)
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
          role: 'button',
          tabIndex: 0,
          'aria-label': node.path,
          onClick: () => cb.onOpen(node.path),
          onKeyDown: (e: KeyboardEvent) => {
            if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
            e.preventDefault()
            cb.onOpen(node.path)
          },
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
