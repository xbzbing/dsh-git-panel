/**
 * inputBar Git marker, zsh-theme style: `<repo> (<branch>)`; the same marker
 * can instead render as a full-width rounded grey strip extending the composer
 * card upward with the compact marker button inside it
 * (`position: 'above'`), with the repository or branch part optionally hidden.
 * repo = cyan, (branch) = green when synced / orange when dirty.
 * Hover shows a rounded tooltip panel with the full repository path; click
 * toggles the Git panel — jumps to it (changes tab when dirty, overview when
 * clean), and returns to the conversation view when the Git tab is already
 * active. When the panel lives in the right sidebar instead, the same click
 * opens it; if the sidebar is expanded with this page as its only tab, the
 * click collapses the column. */
import { createElement as h, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { JSX, ReactNode } from 'react'
import { controllerFor, useGitView } from './registry.js'
import { InfoTip } from './info-tip.js'
import { useSessionCheckouts } from './use-session-checkouts.js'
import { usePageVisibility } from './use-page-visibility.js'
import type { UseProjection } from './follow-checkout.js'
import { hasSession } from './rpc.js'
import { activateGitTab, isGitTabActive, requestSubTab, returnToConversation, shownSubTab, subscribeShownSubTab, type SubTab } from './jump.js'
import { setGitTabDot, clearGitTabDot, type GitTabDotStatus } from './tab-dot.js'
import { BranchIcon, RepoIcon } from './icons.js'
import { isTextMarker, readMarkerStyle } from './marker-style.js'
import { effectivePlacement } from './placement-state.js'
import { closeSidebarIfOnlyGit, openSidebarTab, sidebarController, sidebarOnlyGitOpen, sidebarRegistry } from './sidebar.js'
import { usePillMenu, type PillSample } from './use-pill-menu.js'
import { useMenuActive } from './use-menu-active.js'
import { contextMenusOf } from './menu-register.js'
import { pillLabel, pillParts } from './pill-label.js'
import type { ClientCtx } from './rpc.js'
import type { GitKey } from './locales.js'
import type { UseContextMenu } from './menu-types.js'
import type { MarkerContent, MarkerPosition } from './types.js'

interface PillProps {
  readonly ctx: ClientCtx
  readonly sessionId?: string
  readonly t: (key: GitKey, params?: Record<string, string | number>) => string
  /** The platform's injected menu factory; absent on hosts without the
   * context-menu package, where the pill keeps its native menu only. */
  readonly useContextMenu?: UseContextMenu
  readonly useProjection?: UseProjection
  /** Where this instance is mounted; the slot gate renders only the active surface. */
  readonly position: MarkerPosition
  /** Which parts of the full label stay visible (`full`, `branch` or `repo`). */
  readonly content: MarkerContent
}

/** The shell phase of the conversation around `from`; `hero` is the blank,
 * pre-first-message state whose view-tab row is not rendered. The main pane
 * carries `data-phase`; the right sidebar's embedded chat carries the phase
 * on its content body instead. */
function isHeroPane(from: Element | null): boolean {
  const phase = from?.closest('[data-phase]')?.getAttribute('data-phase')
  if (phase !== undefined) return phase === 'hero'
  const chat = from?.closest('[data-sidebar-chat]') ?? null
  if (chat === null) return false
  return from?.closest('[data-conversation-content]')?.getAttribute('data-content-phase') === 'hero'
}

/** Whether a click can reach the sidebar's Git page type: the placement keeps
 * the sidebar mount and the host offers both sidebar services. The service
 * check is the real availability signal — `mountState('all')` still asks for a
 * sidebar on a host that has none. */
function sidebarRoute(ctx: ClientCtx): boolean {
  return effectivePlacement() !== 'tab'
    && sidebarRegistry(ctx) !== undefined
    && sidebarController(ctx) !== undefined
}

/** How long a click-failure notice stays on screen. */
const NOTICE_MS = 3000

/**
 * A failed click raises a short notice even on touch. This is not a hover:
 * it outlives the press because it is set after the pointerdown listener ran.
 */
function useNotice(): {
  bind: {
    ref: (el: HTMLElement | null) => void
  }
  render: () => JSX.Element | null
  show: (lines: readonly string[]) => void
  hide: () => void
  active: boolean
} {
  const [notice, setNotice] = useState<readonly string[] | null>(null)
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null)
  const anchor = useRef<HTMLElement | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const active = notice !== null
  const hide = useCallback(() => { setNotice(null) }, [])

  useLayoutEffect(() => {
    if (!active || anchor.current === null) { setPos(null); return }
    const r = anchor.current.getBoundingClientRect()
    setPos({ left: r.left, bottom: window.innerHeight - r.top + 8 })
  }, [active])

  // Any press closes the panel. A tap synthesises no leave (the virtual cursor
  // stays where the finger was), so without this the panel a tap left behind
  // would sit over the conversation view.
  useEffect(() => {
    if (!active || typeof document === 'undefined') return undefined
    const onDown = (): void => { setNotice(null) }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [active])

  useEffect(() => () => {
    if (timer.current !== undefined) window.clearTimeout(timer.current)
  }, [])

  const show = (lines: readonly string[]): void => {
    if (typeof window === 'undefined') return
    setNotice(lines)
    if (timer.current !== undefined) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      setNotice(null)
    }, NOTICE_MS)
  }

  const bind = {
    ref: (el: HTMLElement | null) => { anchor.current = el },
  }

  const render = (): JSX.Element | null => {
    const lines = notice
    if (lines === null || pos === null || typeof document === 'undefined') return null
    return createPortal(
      h('div', { className: 'gp-tip', role: 'status', style: { left: pos.left, bottom: pos.bottom } },
        lines.map((line, i) => h('div', {
          key: i,
          className: 'gp-tip__note',
        }, line))),
      document.body,
    )
  }
  return { bind, render, show, hide, active }
}

/**
 * Observe the conversation workspace width and report whether the input-bar
 * marker should collapse to a dot. Width-driven (not sidebar open/close state),
 * so the pill expands again as soon as the workspace widens. Falls back to the
 * viewport width when the region element is not found.
 */
function useCompactMarker(anchor: HTMLElement | null): boolean {
  const [compact, setCompact] = useState(false)
  useEffect(() => {
    if (anchor === null || typeof ResizeObserver === 'undefined') return
    const region = anchor.closest<HTMLElement>('[data-conversation-region]')
    const target = region ?? document.body
    const measure = (): void => setCompact(target.clientWidth > 0 && target.clientWidth < COMPACT_WIDTH)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(target)
    return () => ro.disconnect()
  }, [anchor])
  return compact
}

/** Workspace width (px) below which the marker enters its compact form. */
const COMPACT_WIDTH = 620

/** The full-width strip that carries the above-composer marker. */
function aboveRow(children: ReactNode, rowRef?: (el: HTMLDivElement | null) => void): JSX.Element {
  return h('div', { className: 'gp-marker-line', ref: rowRef },
    h('div', { className: 'gp-marker-line__inner' }, children))
}

export function GitPill({ ctx, sessionId, t, useContextMenu, useProjection, position, content }: PillProps): JSX.Element | null {
  const view = useGitView(sessionId)
  const pageVisible = usePageVisibility()
  // Page-level, like this pill's own snapshot polling: the platform gives the
  // input slot no seat visibility, and a pill whose seat is kept mounted but
  // hidden (an inactive sidebar chat tab) is still that session's only follow
  // surface — it must be right when the seat comes back. The cost is one
  // `repo-list` per mounted session, not a poll; the panel adds its own seat
  // gate on top because its per-tab queries are heavy.
  useSessionCheckouts(sessionId, pageVisible, useProjection, false)
  // The hover lines are read when the panel opens, not captured at render:
  // the conversation can turn from hero to active without the pill re-rendering.
  const tipLines = useRef<() => readonly string[]>(() => [])
  const tip = useNotice()
  const { hide: hideNotice } = tip
  const menuActive = useMenuActive(contextMenusOf(ctx)?.active)
  useEffect(() => { if (menuActive || !pageVisible) hideNotice() }, [menuActive, pageVisible, hideNotice])
  const infoSuppressed = menuActive || !pageVisible || tip.active
  const [wrap, setWrap] = useState<HTMLElement | null>(null)
  // Both mounts follow the conversation region width: below COMPACT_WIDTH the
  // marker enters its compact form (the above row keeps its icon and status
  // dot), and expands back when it widens.
  const compact = useCompactMarker(wrap)
  // Stable owner token for this pill instance (multi-pane shells run several).
  const dotOwner = useRef(Symbol('gp-tab-dot'))
  // The sub-tab the panel is showing decides the text appearances' glyph
  // (branch for the git pages, repository for the file browser). Read once on
  // mount and then live: a panel can change pages without the pill re-rendering.
  const [panelTab, setPanelTab] = useState<SubTab | null>(null)
  useEffect(() => {
    if (sessionId === undefined) { setPanelTab(null); return undefined }
    setPanelTab(shownSubTab(sessionId))
    return subscribeShownSubTab(sessionId, () => setPanelTab(shownSubTab(sessionId)))
  }, [sessionId])

  const appearance = view.state === 'ready'
    ? readMarkerStyle(view.snapshot.markerStyle, view.snapshot.showInputPill)
    : view.state === 'error'
      ? readMarkerStyle(view.error.markerStyle, view.error.showInputPill)
      : 'pill'

  // The tab-status dot mirrors the pill's inverse: it appears only when the
  // input-bar marker is hidden, coloured like the pill's branch (green synced
  // / orange dirty). Computed before any early return so the hook order holds.
  const dotStatus: GitTabDotStatus =
    view.state === 'ready' && appearance === 'off'
      ? (view.snapshot.dirty ? 'dirty' : 'synced')
      : null
  const label = t('panel.tab')
  // Placement is read once per render; the click and the menu's page opener
  // both branch on it.
  const sidebarOnly = effectivePlacement() === 'sidebar'
  // The menu reads the same sample the marker shows; it must be computed before
  // the early returns so the hook order holds in every state.
  const sample: PillSample | null = view.state === 'ready'
    ? { root: view.snapshot.root, branch: view.snapshot.branch, remote: view.snapshot.remote !== null }
    : null
  // One page opener for the menu entries. The click's own toggle (collapse, or
  // return to the conversation) is not what a menu entry means, so this only
  // ever opens: the sub-tab is requested first — the sidebar panel subscribes
  // to the same session request — then the in-panel tab or the sidebar is
  // opened, with the click's blank-pane fallback and its notice.
  const openTab = (tab: 'overview' | 'changes' | 'files'): void => {
    if (hasSession(sessionId)) requestSubTab(sessionId, tab)
    if (!sidebarOnly && activateGitTab(label, wrap)) return
    const route = sidebarOnly || sidebarRoute(ctx)
    if (route && openSidebarTab(ctx)) return
    tip.show([route ? t('pill.openFailed') : t('pill.blankUnavailable')])
  }
  const menuProps = usePillMenu({ ctx, t, sessionId, useContextMenu, sample, openTab })
  useEffect(() => {
    setGitTabDot(dotOwner.current, label, dotStatus)
    const owner = dotOwner.current
    return () => { clearGitTabDot(owner) }
  }, [label, dotStatus])

  if (view.state === 'cold' || view.state === 'loading' || view.state === 'no-cwd') return null
  if (view.state === 'error') {
    // Not a git repo, or git not installed: hide the input-bar marker entirely
    // (the Git tab still opens straight into the file browser). Other errors
    // (invalid-repo, timeout, cancelled) → a dim label. It follows the chosen
    // appearance but is a span, not a button, so it never pretends to be
    // clickable. Those failures carry `markerStyle` but not the legacy boolean,
    // so the label also shows in `off` — the behaviour it had before the
    // appearance setting existed, kept on purpose (ADR-0044 Consequences).
    if (view.error.code === 'not-a-git-repo' || view.error.code === 'git-unavailable') return null
    if (position === 'above') {
      return aboveRow(h(InfoTip, {
        disabled: infoSuppressed,
        content: view.error.detail ?? t('pill.unavailable'),
        children: h('span', { className: 'gp-marker gp-marker--degraded' }, t('pill.unavailable')),
      }))
    }
    const degradedText = isTextMarker(appearance) ? ' gp-pill--text' : ''
    return h(InfoTip, {
      disabled: infoSuppressed,
      content: view.error.detail ?? t('pill.unavailable'),
      children: h('span', { className: `gp-pill gp-pill--degraded${degradedText}` }, t('pill.unavailable')),
    })
  }

  const snap = view.snapshot
  if (appearance === 'off') return null
  // A primary checkout is named by its directory, a linked worktree by its
  // branch (its directory is usually named after that branch already).
  const marker = pillLabel(snap.root, snap.branch, snap.checkoutRole, t('pill.detached'), t('pill.worktree'))
  // The visible label may drop the repository name; the accessible name and
  // the hover lines below keep naming the full checkout.
  const parts = pillParts(marker, content)
  // The branch group's floor: its two parens plus the branch text, in `ch`.
  // The pill is monospace, so a character is one `ch`; capping at the longest
  // branch this pill ever shows (6ch) keeps a squeezed group from collapsing to
  // `()` while a short branch (dev, v1) does not reserve width it cannot use.
  const branchGroupCh = parts.suffix === null ? 0 : Math.min(6, 2 + parts.suffix.length)
  const dirty = snap.dirty
  const gitClass = dirty ? 'gp-pill--dirty' : 'gp-pill--synced'
  const aboveClass = dirty ? 'gp-marker--dirty' : 'gp-marker--synced'
  const textMarker = isTextMarker(appearance)
  const MarkerGlyph = panelTab === 'files' ? RepoIcon : BranchIcon
  const above = position === 'above'

  // Toggle: a click opens the Git panel; a click while the Git tab is already
  // active returns to the conversation view. When the panel is mounted in the
  // right sidebar instead, a click opens that page type — unless the sidebar is
  // already expanded with this page as its only tab, in which case the same
  // click collapses the column. A sidebar holding another page keeps the
  // navigation meaning: closing it would hide that page too. In a blank session
  // the shell renders no Git view tab at all, so the tab path falls through to
  // the sidebar; when neither exists the click says why instead of doing
  // nothing.
  const onClick = (): void => {
    if (sidebarOnly) {
      if (closeSidebarIfOnlyGit(ctx, sessionId)) return
      if (!openSidebarTab(ctx)) tip.show([t('pill.openFailed')])
      return
    }
    if (isGitTabActive(label, wrap)) { returnToConversation(label, wrap); return }
    if (hasSession(sessionId)) {
      requestSubTab(sessionId, dirty ? 'changes' : 'overview')
    }
    if (activateGitTab(label, wrap)) return
    const route = sidebarRoute(ctx)
    if (route && closeSidebarIfOnlyGit(ctx, sessionId)) return
    if (route && openSidebarTab(ctx)) return
    tip.show([route ? t('pill.openFailed') : t('pill.blankUnavailable')])
  }

  // The pill reads as a status marker, so a click that opens or closes the
  // sidebar rather than the tab needs saying — otherwise the click looks like
  // it did nothing. A blank pane is the other case: its tab row does not exist,
  // so the sidebar is the only target. The close hint is chosen at open time
  // because the sidebar can gain another page without the pill re-rendering.
  tipLines.current = () => {
    const currentView = hasSession(sessionId) ? controllerFor(sessionId).getSnapshot() : view
    const current = currentView.state === 'ready' ? currentView.snapshot : snap
    const lines = [current.root, current.dirty ? t('pill.dirty') : t('pill.synced')]
    // The marker of a linked worktree names the kind, not the checkout state:
    // a detached HEAD there would be invisible without this line (the repo row's
    // own tip still spells it out).
    if (current.checkoutRole === 'linked' && current.branch === null) lines.push(t('pill.detached'))
    if (effectivePlacement() === 'sidebar' || (isHeroPane(wrap) && sidebarRoute(ctx))) {
      lines.push(sidebarOnlyGitOpen(ctx, sessionId) ? t('pill.closesSidebar') : t('pill.opensSidebar'))
    }
    return lines
  }

  // Above the composer the marker is the compact button inside a slim
  // full-width rounded grey strip extending the input card upward (issue
  // #222). The button is transparent by default and shows a darker grey fill
  // on hover, the icon is plain, the branch name is primary text, the kind
  // suffix stays tertiary, and the status is a dot with no label. A linked
  // worktree's kind suffix stays fixed so it can never be truncated. In the
  // compact state CSS hides the text, leaving the icon and status dot.
  const aboveChildren: Array<JSX.Element | null> = [
    h('span', { key: 'ic', className: 'gp-marker__ic', 'aria-hidden': 'true', 'data-glyph': panelTab === 'files' ? 'repo' : 'branch' }, h(MarkerGlyph, { size: 13 })),
    h('span', { key: 'name', className: 'gp-marker__head' }, parts.head),
    parts.suffix === null
      ? null
      : h('span', {
        key: 'suffix',
        className: `gp-marker__suffix${marker.linked ? ' gp-marker__suffix--fixed' : ''}`,
        // Same floor as the inline pill: a branch group may shrink its text
        // (ellipsis) but never collapse to a bare or missing parenthesis.
        style: marker.linked ? undefined : { minWidth: `${branchGroupCh}ch` },
      }, [
        '(',
        h('span', { key: 'b', className: 'gp-marker__suffix-text' }, parts.suffix),
        ')',
      ]),
    h('span', { key: 'dot', className: 'gp-marker__dot', 'aria-hidden': 'true' }),
  ]

  // Branch-only primary checkouts keep the branch's status colour; every other
  // head (full, linked, or directory-only) uses the repository colour.
  const inlineHead = parts.suffix === null && content !== 'repo'
    ? h('span', { key: 'git', className: 'gp-pill__git gp-pill__git--solo' },
      h('span', { key: 'b', className: 'gp-pill__branch' }, parts.head))
    : h('span', { key: 'repo', className: 'gp-pill__repo' }, parts.head)
  const inlineSuffix = parts.suffix === null
    ? null
    : h('span', {
      key: 'git',
      className: `gp-pill__git${marker.linked ? ' gp-pill__git--fixed' : ''}`,
      style: { minWidth: `${branchGroupCh}ch` },
    }, [
      '(',
      h('span', { key: 'b', className: 'gp-pill__branch' }, parts.suffix),
      ')',
    ])
  const inlineChildren: Array<JSX.Element | null> = [
    h('span', { key: 'dot', className: 'gp-pill__dot', 'aria-hidden': 'true' }),
    textMarker ? h('span', { key: 'ic', className: 'gp-pill__ic', 'aria-hidden': 'true', 'data-glyph': panelTab === 'files' ? 'repo' : 'branch' }, h(MarkerGlyph, { size: 13 })) : null,
    inlineHead,
    inlineSuffix,
  ]
  const markerChildren = above ? aboveChildren : inlineChildren

  // The visible label may be shorter than the full checkout name. Keep the
  // accessible name a superset of the visible text: in directory-only mode a
  // linked worktree's directory name is the visible head, so it must appear
  // alongside the branch and kind.
  const accessibleLabel = content === 'repo' && marker.dir !== marker.head
    ? `${marker.dir} (${marker.head} · ${marker.suffix})`
    : `${marker.head} (${marker.suffix})`

  const info = h(InfoTip, {
      key: 'info',
      disabled: infoSuppressed,
      content: () => tipLines.current().join('\n'),
      children: h('button', {
        key: 'btn', type: 'button',
        // The appearance is a class, not a branch in the markup: every mode keeps
        // one button, so click / tooltip / context menu never diverge.
        className: above
          ? `gp-marker ${aboveClass}${compact ? ' gp-marker--compact' : ''}`
          : `gp-pill ${gitClass}${textMarker ? ` gp-pill--text gp-pill--${appearance}` : ''}${compact ? ' gp-pill--compact' : ''}`,
        'aria-label': accessibleLabel,
        onClick,
        ref: tip.bind.ref,
        ...menuProps,
      }, markerChildren),
    })
  return above
    ? aboveRow([info, tip.render()], setWrap)
    : h('span', { className: 'gp-pill-wrap', ref: setWrap }, [info, tip.render()])
}
