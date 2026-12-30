/**
 * dsh-git-panel client half — Cordis apply.
 *
 * Registers four slots:
 *   conversation.view (order 30)   → the Git panel (Overview / Changes tabs)
 *   conversation.input.left        → the zsh-style Git branch marker pill
 *   conversation.input.dock        → the same marker on its quiet row above the composer
 *   plugins.bundle.config          → the detail-page config form (markerStyle)
 * Dictionaries for every DSH language are registered under the `dbGitPanel`
 * namespace (English is the fallback for any other locale); the
 * per-session snapshot controller registry is bound to this context.
 *
 * The panel's mount is a preference, not a constant: the user picks whether it
 * appears in the conversation's view tab, in the right sidebar, or in both.
 * The two mounts are registered and released independently, so a preference
 * change is a release plus a registration rather than a reload.
 */
import { createElement as h } from 'react'
import { mountStyles } from './styles.js'
import { NS } from './namespace.js'
import { DICTIONARIES } from './locale-dicts.js'
import { bindContext, disposeAll, refreshCheckoutLists, resyncAll } from './registry.js'
import { watchWorkspaceEnvironment } from './workspace-env-watch.js'
import { Panel } from './Panel.js'
import { MarkerSlot } from './marker-slot.js'
import { readMarkerDisplayFromConfig, resetMarkerDisplay, setMarkerDisplay, watchMarkerDisplay } from './marker-display.js'
import { PillConfig } from './PillConfig.js'
import { registerSidebarTab, sidebarRegistry } from './sidebar.js'
import { mountGitMenus } from './menu-mount.js'
import { disposeMenuOwners } from './menu-owners.js'
import { applyHideComposerFlag, readHideComposerFromConfig, resyncHideComposerFlag, watchHideComposer } from './composer-hide.js'
import { mountState } from './placement.js'
import { setChosenPlacement, setSidebarAvailable, effectivePlacement } from './placement-state.js'
import { readPlacementFromConfig, watchPlacement } from './placement-config.js'
import type { ClientCtx } from './rpc.js'
import type { GitKey } from './locales.js'
import type { UseContextMenu } from './menu-types.js'
import type { UseProjection } from './follow-checkout.js'
import type { MarkerPosition } from './types.js'

/**
 * `plugins.bundle.config` keys: the bundle identity is the install dep key —
 * `@xbzbing/dsh-git-panel` for the npm and (post-rename) github installs,
 * `dsh-git-panel` for pre-rename github/file installs still present in older
 * profiles. Register both so the detail-page configuration gate matches either.
 */
const BUNDLE_KEYS = ['dsh-git-panel', '@xbzbing/dsh-git-panel'] as const

const inject = ['slots', 'locale', 'connection']

const name = 'dsh-git-panel'

function apply(ctx: ClientCtx): void {
  ctx.effect(mountStyles, 'dsh-git-panel: stylesheet')
  bindContext(ctx)
  // A DSH workspace environment edit changes a repository source the client
  // cannot compute itself: the host reads the environment. The client only
  // learns that something changed and asks for a fresh repository list.
  watchWorkspaceEnvironment(ctx, refreshCheckoutLists)
  // Context menus are registered once for the plugin, not per panel: the
  // captured target names the panel instance that raised the gesture, and the
  // owner registry (menu-owners.ts) resolves back to it.
  mountGitMenus(ctx)

  // The Git tab's composer switch: a marker on <html> that the
  // stylesheet reads, set from the settings mirror before any panel exists and
  // kept live when the profile is edited from the plugin detail page or
  // another window. The marker is cleared with the plugin so a teardown does
  // not leave a stale flag behind.
  const doc = typeof document === 'undefined' ? undefined : document
  applyHideComposerFlag(doc, readHideComposerFromConfig(ctx))
  const stopWatchingComposer = watchHideComposer(ctx, (hidden) => { applyHideComposerFlag(doc, hidden) })
  // The marker's position and content are client presentation preferences,
  // read from the same mirror. The two slot surfaces share this store: only
  // the one matching the current position mounts a GitPill.
  setMarkerDisplay(readMarkerDisplayFromConfig(ctx))
  const stopWatchingMarkerDisplay = watchMarkerDisplay(ctx, setMarkerDisplay)

  ctx.effect(() => ctx.locale.register(NS, DICTIONARIES) ?? undefined, 'dsh-git-panel: dictionaries')
  const t = ctx.locale.bind(NS) as (key: GitKey, params?: Record<string, string | number>) => string

  // Slot registrations may return an unregister handle; collect them and undo
  // them on teardown so a second apply (hot-reload) can't double-register.
  const disposers: Array<() => void> = []
  const track = (handle: unknown): void => { if (typeof handle === 'function') disposers.push(handle as () => void) }

  // ── the panel's mount ────────────────────────────────────────────────
  // The conversation's view tab and the right sidebar's page type are two
  // independent registrations of the same panel. Which of them exist is the
  // user's preference, reduced to what the host can serve: a host without the
  // right sidebar keeps the tab, because a sidebar-only preference would
  // otherwise leave the panel with no entry point at all.
  let releaseTab: (() => void) | undefined
  let releaseSidebar: (() => void) | undefined

  const mountTab = (): void => {
    if (releaseTab !== undefined) return
    // Main panel tab beside Chat (0) / Trajectory (10).
    const handle = ctx.slots.inject('conversation.view', () => ctx.slots.register(
      { name: 'conversation.view', id: 'git-panel', order: 30, locale: NS, label: () => t('panel.tab') },
      (props: { sessionId?: string; useContextMenu?: UseContextMenu; useProjection?: UseProjection }) => h(Panel, {
        ctx, sessionId: props.sessionId, t, useContextMenu: props.useContextMenu, useProjection: props.useProjection,
      }),
    ))
    // The platform returns an idempotent disposer. A non-function means that
    // contract broke; saying so is better than faking a release, which would
    // silently leave the registration in place and double-register on the
    // next remount.
    if (typeof handle !== 'function') throw new Error('git-panel: slots.inject must return a disposer')
    releaseTab = handle as () => void
  }

  const unmountTab = (): void => {
    if (releaseTab === undefined) return
    const release = releaseTab
    releaseTab = undefined
    try { release() } catch { /* ignore */ }
  }

  // The sidebar's page type is registered only where the host has a right
  // sidebar to register with. A host without one leaves this unmounted, so
  // the registration is retried when the service arrives.
  const mountSidebar = (): void => {
    if (releaseSidebar !== undefined) return
    releaseSidebar = registerSidebarTab(ctx, t)
  }

  const unmountSidebar = (): void => {
    const release = releaseSidebar
    releaseSidebar = undefined
    try { release?.() } catch { /* ignore */ }
  }

  // Bring the mounts in line with the effective placement.
  const reconcile = (): void => {
    const want = mountState(effectivePlacement())
    if (want.tab) mountTab()
    else unmountTab()
    if (want.sidebar) mountSidebar()
    else unmountSidebar()
  }

  // The right sidebar is optional, and its service may arrive after this
  // plugin does. Read the preference first, then keep watching for the
  // service: when it shows up, the sidebar-only preference takes effect.
  setChosenPlacement(readPlacementFromConfig(ctx))
  setSidebarAvailable(sidebarRegistry(ctx) !== undefined)
  reconcile()

  // The right sidebar's registry service is waited for through a deferred
  // injection — not through this plugin's own `inject` list, which would leave
  // the whole plugin waiting on a host that may never provide it.
  ctx.inject(['sidebarRightTabs'], (ready) => {
    setSidebarAvailable(sidebarRegistry(ready) !== undefined)
    reconcile()
  })

  // The preference itself: read the settings mirror and follow its changes.
  // The resync closes the loop for the pill: its tooltip text and click target
  // read the effective placement, and those are only re-rendered when a
  // snapshot arrives. A change arriving from outside the config form (a
  // profile switch, another window) would otherwise wait for the next poll.
  const stopWatching = watchPlacement(ctx, (next) => {
    setChosenPlacement(next)
    reconcile()
    resyncAll()
  })

  // Input-bar zsh-style git marker, with an alternative quiet row above the
  // composer card (issue #222). Both registrations exist on every supported
  // DSH version; the shared preference store picks which one renders, so a
  // position change moves the single pill rather than mounting a second one.
  const markerComponent = (surface: MarkerPosition) =>
    (props: { sessionId?: string; useContextMenu?: UseContextMenu; useProjection?: UseProjection }) =>
      h(MarkerSlot, {
        surface, ctx, t,
        sessionId: props.sessionId, useContextMenu: props.useContextMenu, useProjection: props.useProjection,
      })
  track(ctx.slots.inject('conversation.input.left', () => ctx.slots.register(
    { name: 'conversation.input.left', id: 'git-panel-pill', order: 100, locale: NS },
    markerComponent('inline'),
  )))
  track(ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
    { name: 'conversation.input.dock', id: 'git-panel-pill', order: 30, locale: NS },
    markerComponent('above'),
  )))

  // Plugin detail page config form (the openviking-manager pattern): only an
  // explicit `plugins.bundle.config` entry keyed by the bundle identity gives
  // the detail page a configuration section — `static Config` alone renders
  // nothing. One registration per install-identity key (see BUNDLE_KEYS).
  for (const key of BUNDLE_KEYS) {
    track(ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register(
      { name: 'plugins.bundle.config', key, locale: NS },
      (props: { view?: string }) => (props.view === 'summary' ? t('cfg.title') : h(PillConfig, { ctx, t })),
    )))
  }

  // Refresh all controllers on connection reset; dispose slots + controllers on teardown.
  ctx.effect(() => {
    const off = ctx.on('connection/reset', () => {
      resyncAll()
      // A reset can hand back a mirror whose value did not change, so the
      // watcher stays quiet; re-assert the marker from what the mirror now says
      // (and leave it alone when the mirror has no answer yet).
      resyncHideComposerFlag(ctx, doc)
    })
    return () => {
      if (typeof off === 'function') off()
      stopWatching()
      stopWatchingComposer()
      stopWatchingMarkerDisplay()
      applyHideComposerFlag(doc, false)
      unmountTab()
      unmountSidebar()
      for (const d of disposers.splice(0)) { try { d() } catch { /* ignore */ } }
      // Reset only after the slot registrations are released, so a still
      // mounted MarkerSlot cannot briefly render the default inline marker
      // during teardown.
      resetMarkerDisplay()
      disposeAll()
      disposeMenuOwners()
    }
  }, 'dsh-git-panel: lifecycle')
}

module.exports = { name, inject, apply }
