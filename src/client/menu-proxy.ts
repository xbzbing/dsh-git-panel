/**
 * Platform action proxy.
 *
 * The platform's own file, directory and image menus are exactly what the
 * requirement asks for — except that `file` also carries "open in sidebar",
 * which must not appear here. A contribution cannot subtract from another
 * contribution's list, so this module borrows the platform's *resolved* menu as
 * an embedded occurrence (`contextMenus.resolve`, no popup), keeps a whitelist
 * of action ids and drops the rest. Labels, icons (the application icon
 * included), disabled states and the desktop-availability probes are the
 * platform's; the click is forwarded to the platform by id.
 *
 * Why whitelist ids: the platform's action ids are its API for "run this same
 * action". A renamed id costs a missing item (checked by the unit tests, and by
 * the e2e stub), never a wrong one.
 *
 * Why the platform target carries an absolute path: the browser's relative path
 * hangs off the browse root, which is the session cwd only in the common case —
 * a nested checkout or a worktree would resolve against the wrong directory.
 * `workspaceFiles.stat` accepts absolute paths and reports the same path back,
 * so "reveal in Finder", the default application and the original bytes all
 * point at the file the row shows.
 */
import type { ContextMenusService, MenuAction, MenuActionView, MenuTrigger } from './menu-types.js'

/** Platform budget: the platform drops a contribution at 1000 ms and reports a
 * failure, so a slightly shorter budget returns what is ready instead. */
export const PLATFORM_BUDGET_MS = 800

/** Action ids kept from the platform's `file` menu (view id =
 * `<contribution>/<action>`, both percent-encoded by the platform). `sidebar`
 * is deliberately absent: the file browser opens its own preview.
 * `reference.file/addToChat` (dsh 0.2.3+) puts an `@file` reference into the
 * draft without sending; a host without it simply offers nothing for that id. */
export const FILE_VIEWS: readonly string[] = [
  'open-in-app.file/float',
  'open-in-app.file/reveal',
  'open-in-app.file/open',
  'open-in-app.file/copyPath',
  'file-actions.file/copyImage',
  'file-actions.file/download',
  'file-actions.file/saveAs',
  'reference.file/addToChat',
]

/** Only change rows open the official file tab; the file browser keeps its own preview. */
export const CHANGE_FILE_VIEWS: readonly string[] = ['open-in-app.file/sidebar']

/** Action ids kept from the platform's `directory` menu. */
export const DIRECTORY_VIEWS: readonly string[] = [
  'open-in-app.directory/reveal',
  'open-in-app.directory/copyPath',
]

/** Action ids kept from the platform's `image` menu (the diff panes' pictures,
 * which are data URLs with no workspace file behind them). */
export const IMAGE_VIEWS: readonly string[] = [
  'file-actions.image/copy',
  'file-actions.image/download',
  'file-actions.image/saveAs',
]

/** Per-call knobs for {@link platformActions}. */
export interface PlatformActionOptions {
  /** Budget before returning what is ready; defaults to PLATFORM_BUDGET_MS. */
  readonly budgetMs?: number
  /** Re-checked after the platform resolves and again before a run; false
   * drops the group (or skips the click) instead of acting on a moved target. */
  readonly canRun?: () => boolean
}

/**
 * Read the platform's actions for one target and project the whitelisted ones.
 * @param menus - the `contextMenus` service.
 * @param target - platform target (`file` / `directory` / `image`).
 * @param allow - view ids to keep.
 * @param signal - the contribution's lifetime; aborted means return nothing.
 * @param options - budget and the live guard for a target that can move.
 * @returns the kept actions, empty on any failure.
 */
export async function platformActions(
  menus: ContextMenusService, target: MenuTrigger, allow: readonly string[], signal: AbortSignal,
  options: PlatformActionOptions = {},
): Promise<MenuAction[]> {
  const budgetMs = options.budgetMs ?? PLATFORM_BUDGET_MS
  const canRun = options.canRun ?? (() => true)
  let occurrence: ReturnType<ContextMenusService['resolve']> | undefined
  try {
    occurrence = menus.resolve(target)
    await settle(occurrence.ready, budgetMs)
    if (signal.aborted || !canRun()) return []
    return project(occurrence.source.getSnapshot(), allow, menus, target, canRun)
  } catch {
    return []
  } finally {
    occurrence?.dispose()
  }
}

/**
 * Forward one platform action id to the platform.
 *
 * The occurrence is re-resolved instead of reusing the one that built the menu.
 * The platform runs a chosen action only after disposing the occurrence it
 * resolved for that contribution — which aborts the signal this module was
 * handed — so an occurrence kept from the menu's own resolution is already dead
 * by the time `run` executes. Re-resolving also means the action list the click
 * lands on is the current one: an id the platform has since withdrawn reports a
 * failure instead of running something else.
 */
async function runPlatformAction(menus: ContextMenusService, target: MenuTrigger, id: string, canRun: () => boolean): Promise<void> {
  if (!canRun()) return
  const occurrence = menus.resolve(target)
  try {
    await settle(occurrence.ready, PLATFORM_BUDGET_MS)
    if (!canRun()) return
    const view = findView(occurrence.source.getSnapshot(), id)
    if (view === undefined) throw new Error('menu action unavailable')
    if (view.disabled === true) return
    occurrence.select(id)
  } finally {
    occurrence.dispose()
  }
}

/** Resolve with either the promise or the budget, whichever comes first. */
async function settle(ready: Promise<void>, budgetMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const budget = new Promise<void>((resolve) => { timer = setTimeout(resolve, budgetMs) })
  try {
    await Promise.race([ready.catch(() => undefined), budget])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function findView(views: readonly MenuActionView[], id: string): MenuActionView | undefined {
  for (const view of views) {
    if (view.id === id) return view
    const found = view.children === undefined ? undefined : findView(view.children, id)
    if (found !== undefined) return found
  }
  return undefined
}

function project(
  views: readonly MenuActionView[], allow: readonly string[] | null, menus: ContextMenusService, target: MenuTrigger,
  canRun: () => boolean,
): MenuAction[] {
  const actions: MenuAction[] = []
  for (const view of views) {
    // The whitelist gates entry points only. A parent that is kept brings its
    // whole submenu: the platform grouped those entries itself, and filtering
    // inside one would leave a heading with entries missing.
    if (allow !== null && !allow.includes(view.id)) continue
    const children = view.children === undefined ? undefined : project(view.children, null, menus, target, canRun)
    actions.push({
      ...presentation(view),
      ...(children === undefined ? {} : { children }),
      // A parent with a submenu opens it; only leaves execute.
      ...(children === undefined ? { run: () => runPlatformAction(menus, target, view.id, canRun) } : {}),
    })
  }
  return actions
}

/** Copy the fields the popup draws; the platform's `commandId` is dropped on
 * purpose — these ids belong to the platform's own shortcuts. */
function presentation(view: MenuActionView): Omit<MenuAction, 'run'> {
  return {
    id: view.id,
    label: view.label,
    ...(view.disabled === undefined ? {} : { disabled: view.disabled }),
    ...(view.danger === undefined ? {} : { danger: view.danger }),
    ...(view.separatorBefore === undefined ? {} : { separatorBefore: view.separatorBefore }),
    ...(view.icon === undefined ? {} : { icon: view.icon }),
  }
}
