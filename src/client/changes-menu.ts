/**
 * Menu actions for the changes list: one changed file, one directory row, one
 * stash row.
 *
 * Pure builders like the overview's (overview-menu.ts): the panel supplies the
 * runs, and every destructive entry opens the dialog the inline button opens
 * instead of acting from the menu. The multi-select rule is decided here from
 * the captured pick set (Q4): the row is inside the checked set, and the set has
 * more than one entry, the actions target the whole set; otherwise just the row.
 */
import type { ChangeDirTargetValue, ChangeTargetValue, StashTargetValue } from './menu-owners.js'
import type { MenuAction } from './menu-types.js'
import type { GitChange, GitSnapshot } from './types.js'
import type { GitKey } from './locales.js'
import { copyText } from './menu-actions.js'
import { menuIcon } from './menu-icons.js'
import type { MenuEnv } from './menu-actions.js'
import { changeKey, pickDiscardTargets, pickStageTargets, pickUnstageTargets } from './selection-keys.js'

/** The changes tab's own runs. */
export interface ChangesMenuCommands {
  /** Open the row's diff (path + side). */
  readonly openDiff: (path: string, staged: boolean) => void
  /** Official local-review navigation, absent without a proven matching checkout. */
  readonly openReview?: (path: string) => void
  /** Stage / unstage a path list. */
  readonly stage: (paths: readonly string[], staged: boolean) => void
  /** Open the discard confirm for a path list (working-tree rows only). */
  readonly openDiscard: (paths: readonly string[]) => void
  /** Apply / pop / drop one stash. */
  readonly stashApply: (sha: string) => void
  readonly stashPop: (sha: string) => void
  /** Open the stash-drop confirm. */
  readonly openStashDrop: (sha: string, label: string) => void
}

/** Live state the entries read. */
export interface ChangesMenuFacts {
  readonly busy: boolean
}

/**
 * The live row a captured change target names, or undefined once it is gone.
 *
 * The captured root must still be the snapshot's root: after the panel moves
 * to another checkout, the same path would name a file of a different
 * repository. This is the one lookup for "does the new open entry still have a
 * row", so the directory rule cannot drift between resolution, the asynchronous
 * borrow and the click.
 */
export function changeRowOf(snapshot: GitSnapshot | null, row: ChangeTargetValue): GitChange | undefined {
  if (snapshot === null || row.checkoutRoot === null || row.checkoutRoot !== snapshot.root) return undefined
  return snapshot.changes.find((change) => change.path === row.path && change.staged === row.staged)
}

/** Change-row entries. `pick` is the checked set (keys `path:s` / `path:w`);
 * an empty / single / outside pick falls back to the row itself. `reviewable`
 * says the captured row is still a file of the current checkout; the existing
 * entries never needed the snapshot, so it gates only the new open entry. */
export function changeMenuActions(
  value: ChangeTargetValue, env: MenuEnv, cmds: ChangesMenuCommands, facts: ChangesMenuFacts,
  pick: ReadonlySet<string>, reviewable: boolean,
): MenuAction[] {
  const key = changeKey(value)
  const group = pick.has(key) && pick.size > 1
  // Each direction acts only on its own side. A path can be listed twice (a
  // file edited after being partly staged), and handing the other side's path to
  // `git add` would stage the whole file — wiping the hunks `git add -p` left in
  // the index. Discard is a working-tree operation for the same reason, and an
  // index-side pick has nothing to drop, so its count must not promise more
  // files than the action can touch.
  const paths: readonly string[] = group
    ? (value.staged ? pickUnstageTargets(pick) : pickStageTargets(pick))
    : [value.path]
  const discardPaths: readonly string[] = group ? pickDiscardTargets(pick).paths : [value.path]
  const groupLabel = (key: GitKey): string => env.t(key, { n: paths.length })
  return [
    {
      id: 'open-diff',
      label: env.t('menu.openDiff'),
      icon: menuIcon('changes'),
      failureLabel: env.t('overview.diffFailed'),
      run: () => cmds.openDiff(value.path, value.staged),
    },
    ...(!reviewable || cmds.openReview === undefined ? [] : [{
      // Its own glyph: the same one the diff toolbar's review button wears.
      // Reusing `changes` here would make it read as a second "open diff".
      id: 'open-review', label: env.t('menu.openReview'), icon: menuIcon('review'),
      failureLabel: env.t('diff.openReviewViewFailed'), run: () => cmds.openReview?.(value.path),
    }]),
    {
      id: 'stage',
      label: groupLabel(value.staged ? 'menu.unstagePicked' : 'menu.stagePicked'),
      icon: menuIcon('stage'),
      disabled: facts.busy,
      failureLabel: env.t('common.operationFailed'),
      run: () => cmds.stage(paths, value.staged),
    },
    // Discard is a working-tree operation: an index-side row has nothing to
    // discard, and the confirm is the batch one the toolbar opens.
    ...(value.staged || discardPaths.length === 0 ? [] : [{
      id: 'discard',
      label: env.t('menu.discardPicked', { n: discardPaths.length }),
      icon: menuIcon('discard'),
      // Destructive: separated from the entries above it.
      separatorBefore: true,
      danger: true,
      disabled: facts.busy,
      failureLabel: env.t('common.operationFailed'),
      run: () => cmds.openDiscard(discardPaths),
    }]),
  ]
}

/** Directory-row entries: stage / unstage / discard the subtree, exactly what
 * the row's own buttons do. */
export function changeDirMenuActions(
  value: ChangeDirTargetValue, env: MenuEnv, cmds: ChangesMenuCommands, facts: ChangesMenuFacts,
): MenuAction[] {
  return [
    {
      id: 'stage-dir',
      label: env.t(value.staged ? 'menu.unstagePicked' : 'menu.stagePicked', { n: value.paths.length }),
      icon: menuIcon('stage'),
      disabled: facts.busy,
      failureLabel: env.t('common.operationFailed'),
      run: () => cmds.stage(value.paths, value.staged),
    },
    ...(value.discardable.length === 0 ? [] : [{
      id: 'discard-dir',
      label: env.t('menu.discardPicked', { n: value.discardable.length }),
      icon: menuIcon('discard'),
      separatorBefore: true,
      danger: true,
      disabled: facts.busy,
      failureLabel: env.t('common.operationFailed'),
      run: () => cmds.openDiscard(value.discardable),
    }]),
  ]
}

/** Stash-row entries: apply / pop / drop (drop opens the confirm) / copy. */
export function stashMenuActions(
  value: StashTargetValue, env: MenuEnv, cmds: ChangesMenuCommands, facts: ChangesMenuFacts,
): MenuAction[] {
  return [
    { id: 'stash-apply', label: env.t('menu.stashApply'), icon: menuIcon('stash'), disabled: facts.busy, failureLabel: env.t('common.operationFailed'), run: () => cmds.stashApply(value.sha) },
    { id: 'stash-pop', label: env.t('menu.stashPop'), icon: menuIcon('stash'), disabled: facts.busy, failureLabel: env.t('common.operationFailed'), run: () => cmds.stashPop(value.sha) },
    { id: 'copy-message', label: env.t('menu.copySubject'), icon: menuIcon('copy'), failureLabel: env.t('menu.copyFailed'), run: () => copyText(env, value.label) },
    // Last and behind a separator: the other entries never sit next to a
    // destructive one, where a slip costs the stash.
    { id: 'stash-drop', label: env.t('menu.stashDrop'), icon: menuIcon('discard'), separatorBefore: true, danger: true, disabled: facts.busy, failureLabel: env.t('common.operationFailed'), run: () => cmds.openStashDrop(value.sha, value.label) },
  ]
}
