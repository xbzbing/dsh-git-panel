/**
 * The optional context-menu service is awaited through deferred injection, not
 * the plugin's own inject list: a shell without it must not block this plugin.
 * Once available, contributions and glyphs are held for the plugin's lifetime.
 *
 * Kept apart from `menu-register.ts` (pure builders, re-exported by the unit
 * test kit) because this is the one place that reaches for the shell's own
 * glyph. Review navigation and the toolbar share the platform's "Local changes"
 * tab glyph when available, otherwise their dedicated local fallback.
 */
import { registerMenuIcons } from './menu-icons.js'
import { contextMenusOf, registerGitMenus } from './menu-register.js'
import { REVIEW_GLYPH } from './review-glyph.js'
import type { ClientCtx } from './rpc.js'

/** Wait for the menu service, then hold the registrations for this plugin's
 * lifetime. */
export function mountGitMenus(ctx: ClientCtx): void {
  ctx.inject(['contextMenus'], (ready) => {
    const menus = contextMenusOf(ready)
    if (menus === undefined) return
    ready.effect(() => registerGitMenus(menus), 'dsh-git-panel: menus')
    // The glyphs those entries name live in the platform's icon slot, which the
    // same package provides: a host without it has no menus to draw either.
    ready.effect(() => registerMenuIcons(ready, { review: REVIEW_GLYPH }), 'dsh-git-panel: menu icons')
  })
}
