/**
 * Change-list rows and their dialogs: the per-file row (status badge, stage and
 * two-step discard buttons), the directory row of the tree view, the group
 * header, the stash rows, and the stash-push dialog. The head/dir/file dispatch
 * the tab's virtual window mounts lives here as `renderChangeRow`, so the tab
 * only assembles the context (selection, dialogs, queries) and the row contract
 * and the orchestration stay separately readable.
 */
import { createElement as h, useState } from 'react'
import type { CSSProperties, JSX } from 'react'
import type { GitChange } from './types.js'
import type { StashEntry } from './types.js'
import type { GitKey } from './locales.js'
import { ChevronIcon, FolderIcon, StashIcon, TrashIcon } from './icons.js'
import { statusChar, statusClass } from './status.js'
import { changeKey, groupPickState, type GroupPickState } from './selection-keys.js'
import { dirDiscardPaths, dirKey, dirStageAction, ROW_H, type ChangeGroupKey, type ChangeListRow } from './changes-tree.js'
import { renderAiHint, renderModalFooter, renderModalShell } from './ops-modals.js'
import { PlatformTip, ShortTip } from './platform-tip.js'

export interface StashPushCbs {
  onClose: () => void
  onStash: (message: string) => void | Promise<void>
  error: string | null
  t: (key: GitKey, params?: Record<string, string | number>) => string
}

/** Portaled dialog: an optional message for the stash about to be pushed.
 * renderModalShell owns the SSR/portal guard, so this is a single component. */
export function StashPushModal({ onClose, onStash, error, t }: StashPushCbs): JSX.Element | null {
  const [message, setMessage] = useState('')
  // One write at a time: a second Enter or a click on Save while the first is
  // in flight would push the same stash twice. The guard lifts when the write
  // settles — success closes this dialog anyway, a failure keeps it open with
  // the error visible and the button usable for a retry.
  const [saving, setSaving] = useState(false)
  const save = (): void => {
    if (saving) return
    setSaving(true)
    void Promise.resolve(onStash(message)).finally(() => setSaving(false))
  }
  return renderModalShell({
    onClose, title: t('stash.title'), icon: h(StashIcon, { size: 15 }),
    portalKey: 'stash-push-modal', t,
    ...(saving ? { busy: true } : {}),
    body: [
      h('input', {
        key: 'msg', className: 'gp-input', placeholder: t('stash.messagePlaceholder'),
        'aria-label': t('stash.messageLabel'), value: message, autoFocus: true,
        onChange: (e: { target: { value: string } }) => setMessage(e.target.value),
        onKeyDown: (e: { key: string }) => { if (e.key === 'Enter') save() },
      }),
      renderAiHint(t),
      error !== null ? h('div', { key: 'err', className: 'gp-feedback' }, error) : null,
    ],
    footer: renderModalFooter({ onClose, onConfirm: save, confirmLabel: t('stash.save'), confirmDisabled: saving, danger: false, t }),
  })
}

export interface StashRowCbs {
  /** Right-click props for this stash (absent on hosts without menus). */
  readonly menu?: (value: { sha: string; label: string }) => Record<string, unknown>
  busy: boolean
  onApply: () => void
  onPop: () => void
  onDrop: () => void
  t: (key: GitKey, params?: Record<string, string | number>) => string
}

export function renderStashRow(s: StashEntry, cb: StashRowCbs): JSX.Element {
  return h('div', {
    key: s.index, className: 'gp-stash-row',
    ...cb.menu?.({ sha: s.sha, label: s.message }),
  }, [
    h('div', { key: 'info', className: 'gp-stash-row__info' }, [
      h('span', { key: 'm', className: 'gp-stash-row__msg', title: s.message }, s.message),
      h('span', { key: 'meta', className: 'gp-stash-row__meta' }, [
        s.branch !== null ? h('span', { key: 'b' }, cb.t('stash.onBranch', { branch: s.branch })) : null,
        s.relTime !== '' ? h('span', { key: 't' }, s.relTime) : null,
      ]),
    ]),
    h('div', { key: 'act', className: 'gp-stash-row__actions' }, [
      h('button', { key: 'apply', type: 'button', className: 'gp-btn gp-btn--sm', disabled: cb.busy, onClick: cb.onApply }, cb.t('stash.apply')),
      h('button', { key: 'pop', type: 'button', className: 'gp-btn gp-btn--sm', disabled: cb.busy, onClick: cb.onPop }, cb.t('stash.pop')),
      h(ShortTip, { key: 'drop', label: cb.t('stash.drop'), side: 'top', children:
        h('button', { type: 'button', className: 'gp-icon-btn', disabled: cb.busy, 'aria-label': cb.t('stash.drop'), onClick: cb.onDrop }, h(TrashIcon, { size: 14 })) }),
    ]),
  ])
}

export interface RowActions {
  /** Tree depth: each level indents the row, 0 in the flat list. */
  depth: number
  /** Repeat the directory after the name (flat list); the tree already shows it. */
  showDir: boolean
  selected: boolean
  active: boolean
  busy: boolean
  armed: boolean
  /** Withdraw ordinary feedback when the surviving row moves or is reused. */
  tipResetKey: number
  onToggle: () => void
  onOpen: () => void
  onStage: () => void
  /** Returns whether the press armed the confirmation (so the caller only
   * raises the hint when it did). */
  onDiscard: (detail: number) => boolean
  hideTip: () => void
  /** Raise a hint at once (no hover wait) — the arming press uses it. */
  showTipNow: (el: HTMLElement, text: string) => void
  t: (key: GitKey, params?: Record<string, string | number>) => string
}

/** Indent shared by tree rows of every kind: one directory level per step. */
const INDENT = 14

/** The row's main action is a real button placed visually in the name slot.
 * `order` keeps the existing Tab order (checkbox, stage, discard, then the
 * name) while the DOM still follows that same cheap-to-reason order. */
const FILE_MAIN_STYLE: CSSProperties = {
  order: 1, border: 0, background: 'transparent', padding: 0, color: 'inherit',
  font: 'inherit', textAlign: 'left', cursor: 'pointer',
}

/** Group header label of each list (the row model carries no display text). */
const GROUP_LABEL: Record<ChangeGroupKey, GitKey> = {
  staged: 'changes.groupStaged', unstaged: 'changes.groupUnstaged', untracked: 'changes.groupUntracked',
}

/**
 * The tab's orchestration, injected into one row render: selection, the diff
   * query, the dialogs and the press feedback stay in ChangesTab; this file only
 * decides how a row kind presents them.
 */
export interface ChangeRowCtx {
  /** Flat list repeats the directory after the name; the tree already shows it. */
  readonly showDir: boolean
  readonly selected: ReadonlySet<string>
  /** Path / side of the row whose diff is open (both must match to read active). */
  readonly activePath: string | null
  readonly activeBase: 'staged' | 'worktree' | null
  readonly busy: boolean
  readonly armedDiscard: string | null
  readonly tipResetKey: number
  readonly t: (key: GitKey, params?: Record<string, string | number>) => string
  readonly hideTip: () => void
  readonly showTipNow: (el: HTMLElement, text: string) => void
  readonly onToggleGroup: (group: ChangeGroupKey) => void
  readonly onToggleDir: (group: ChangeGroupKey, path: string) => void
  /** Group / directory select-all over its descendant changes. */
  readonly onPick: (changes: readonly GitChange[]) => void
  readonly onToggleRow: (rowKey: string) => void
  readonly onOpenRow: (path: string, base: 'staged' | 'worktree') => void
  readonly onStageRow: (change: GitChange) => void
  /** Executes or arms the two-press discard; returns whether it armed. */
  readonly onDiscardRow: (rowKey: string, detail: number) => boolean
  readonly onStageDir: (action: { readonly kind: 'stage' | 'unstage'; readonly paths: readonly string[] }) => void
  readonly onOpenDirDiscard: (group: ChangeGroupKey, path: string) => void
  /** Right-click props for a change row / directory row / stash row (absent on
   * hosts without menus). */
  readonly menuRow?: (value: { path: string; staged: boolean }) => Record<string, unknown>
  readonly menuDir?: (value: { path: string; staged: boolean; paths: readonly string[]; discardable: readonly string[] }) => Record<string, unknown>
  readonly menuStash?: (value: { sha: string; label: string }) => Record<string, unknown>
}

/**
 * One row of the virtualized list: the wrapper carries the window's offset and
 * the fixed height for its kind; the kind maps to its own controls.
 */
export function renderChangeRow(row: ChangeListRow, ctx: ChangeRowCtx, top: number): JSX.Element {
  const box = (key: string, inner: JSX.Element, menu?: Record<string, unknown>): JSX.Element =>
    h('div', { key, className: 'gp-changes__vrow', style: { top, height: ROW_H[row.kind] }, ...menu }, inner)
  if (row.kind === 'head') {
    const labelKey = GROUP_LABEL[row.group]
    const pick = groupPickState(ctx.selected, row.items)
    // The empty (0) frame keeps the group's controls so it reads as a header,
    // not a bare label. Only a header whose rows all fell past the cap stays
    // static: it has nothing to fold and its select-all would be a lie.
    const controls = row.collapsible || row.frame
    // `--frame` marks the always-present (0) header (the tests key off it);
    // `--static` is the capped header with nothing to fold or select.
    const modifier = `${controls ? '' : ' gp-group-head--static'}${row.frame ? ' gp-group-head--frame' : ''}`
    return box(`h:${row.group}`, h('div', {
      className: `gp-group-head${modifier}`,
      ...(controls ? { onClick: () => ctx.onToggleGroup(row.group) } : {}),
    }, [
      controls
        ? h(ChevronIcon, { key: 'chev', size: 12, open: !row.collapsed })
        : h('span', { key: 'chev', className: 'gp-group-head__chev-spacer' }),
      // Hidden while the group is capped past the list cap: the head count
      // comes from the full stats but only the prefix is loaded, so a
      // select-all would read as checked while covering just those rows.
      // Expanding the list restores the checkbox. The frame keeps the box in
      // place and enabled, like every other group header.
      (row.items.length > 0 || row.frame) && !row.truncated
        ? h('span', {
          key: 'pick', className: 'gp-group-head__pick',
          onClick: (e: Event) => e.stopPropagation(),
        }, h('input', {
          type: 'checkbox', className: 'gp-check',
          checked: pick === 'all',
          // `indeterminate` is not in React's DOM property table — a JSX prop
          // would land as a content attribute, which never sets the IDL
          // property. The ref sets it directly; the inline identity is
          // load-bearing (React re-runs a callback ref only when the function
          // identity changes), so do not wrap it in useCallback.
          ref: (el: HTMLInputElement | null) => { if (el !== null) el.indeterminate = pick === 'partial' },
          disabled: ctx.busy,
          'aria-label': ctx.t('changes.selectAllGroup', { group: ctx.t(labelKey) }),
          onChange: () => ctx.onPick(row.items),
        }))
        : null,
      `${ctx.t(labelKey)} (${row.count})`,
    ]))
  }
  if (row.kind === 'dir') {
    // The directory's own controls carry what its rows would: a tri-state pick
    // over its descendants (the existing group select-all), and stage /
    // unstage / discard for the subtree.
    const stage = dirStageAction(row.group, row.changes)
    const discardPaths = dirDiscardPaths(row.changes)
    const dirMenu = ctx.menuDir === undefined ? undefined : ctx.menuDir({
      path: row.path,
      staged: row.group === 'staged',
      paths: row.changes.map((c) => c.path),
      discardable: dirDiscardPaths(row.changes),
    })
    return box(`d:${dirKey(row.group, row.path)}`, renderDirRow({
      path: row.path,
      name: row.name,
      depth: row.depth,
      collapsed: row.collapsed,
      count: row.changes.length,
      pick: groupPickState(ctx.selected, row.changes),
      busy: ctx.busy,
      tipResetKey: ctx.tipResetKey,
      toggleTitle: ctx.t('changes.dirToggle'),
      selectAllLabel: ctx.t('changes.selectAllDir', { n: row.changes.length }),
      stage: stage === null ? null : {
        glyph: stage.kind === 'stage' ? '+' : '\u2212',
        label: ctx.t(stage.kind === 'stage' ? 'changes.dirStage' : 'changes.dirUnstage'),
        tip: ctx.t(stage.kind === 'stage' ? 'changes.dirStageTip' : 'changes.dirUnstageTip', { n: stage.paths.length }),
        onAct: () => ctx.onStageDir(stage),
      },
      discard: discardPaths.length === 0 ? null : {
        label: ctx.t('changes.dirDiscard'),
        tip: ctx.t('changes.dirDiscardTip', { n: discardPaths.length }),
        onAct: () => ctx.onOpenDirDiscard(row.group, row.path),
      },
      onToggle: () => ctx.onToggleDir(row.group, row.path),
      onTogglePick: () => ctx.onPick(row.changes),
      hideTip: ctx.hideTip,
    }), dirMenu)
  }
  // A path staged AND modified appears in two rows; key selection / active /
  // armed by path+side so acting on one row doesn't light up the other.
  const c = row.change
  const rowKey = changeKey(c)
  // The diff query names the side with its own vocabulary; spell the mapping
  // once for the row instead of twice inside the props below.
  const base = c.staged ? 'staged' : 'worktree'
  return box(
    rowKey,
    renderFileRow(c, {
    depth: row.depth,
    // The tree already places the row under its directory; repeating the
    // directory text would read as a second, wrong path.
    showDir: ctx.showDir,
    selected: ctx.selected.has(rowKey),
    active: ctx.activePath === c.path && ctx.activeBase === base,
    busy: ctx.busy,
    armed: ctx.armedDiscard === rowKey,
    tipResetKey: ctx.tipResetKey,
    onToggle: () => ctx.onToggleRow(rowKey),
    onOpen: () => ctx.onOpenRow(c.path, base),
    onStage: () => ctx.onStageRow(c),
    onDiscard: (detail: number) => ctx.onDiscardRow(rowKey, detail),
    hideTip: ctx.hideTip,
    showTipNow: ctx.showTipNow,
    t: ctx.t,
  }),
    ctx.menuRow === undefined ? undefined : ctx.menuRow({ path: c.path, staged: c.staged }),
  )
}

export function renderFileRow(c: GitChange, a: RowActions): JSX.Element {
  const name = c.path.split('/').pop() ?? c.path
  const dir = c.path.includes('/') ? c.path.slice(0, c.path.lastIndexOf('/')) : ''
  // A rename names its source: the badge alone says "moved", not where from.
  const title = c.oldPath === undefined ? c.path : `${c.oldPath} → ${c.path}`
  return h('div', {
    key: changeKey(c),
    className: `gp-file-row${a.active ? ' gp-file-row--active' : ''}`,
    style: { paddingLeft: `calc(20px + min(${a.depth * INDENT}px, var(--gp-change-indent-limit)))` },
    onClick: a.onOpen,
  }, [
    h('input', { key: 'cb', type: 'checkbox', className: 'gp-check', checked: a.selected, disabled: a.busy, onClick: (e: Event) => e.stopPropagation(), onChange: a.onToggle }),
    h('span', { key: 'st', className: `gp-status-badge ${statusClass(c.status)}` }, statusChar[c.status] ?? '?'),
    // Stop only after the platform anchor handles activation (and dismisses its
    // hover). Stopping on the button would strand a wrapper-owned tooltip.
    h('span', { key: 'act', className: 'gp-file-row__actions', style: { order: 2, zIndex: 1 }, onClick: (e: Event) => e.stopPropagation() }, [
      // Icon-only buttons carry their meaning in a platform tooltip + an
      // aria-label, never a bare glyph. The anchor is a non-disabled
      // wrapper so a busy (`disabled`) row still explains itself on hover.
      h(ShortTip, {
        key: 'stg', label: c.staged ? a.t('changes.unstageTip') : a.t('changes.stageTip'), side: 'top', maxWidth: 300, delayMs: 140,
        resetKey: a.tipResetKey,
        children: h('button', {
        type: 'button', className: 'gp-icon-btn',
        'aria-label': c.staged ? a.t('changes.unstage') : a.t('changes.stage'),
        disabled: a.busy,
        onClick: () => { a.hideTip(); a.onStage() },
      }, c.staged ? '\u2212' : '+') }),
      // Discard is a working-tree operation (`git restore --`), so it lives on
      // the working-tree side only: an index-side row has nothing to discard
      // (and a staged delete makes the command fail outright).
      c.staged ? null : h(ShortTip, {
        key: 'dis', label: a.armed ? a.t('changes.discardTipArmed') : a.t('changes.discardTip'), side: 'top', maxWidth: 300, delayMs: 140,
        resetKey: a.tipResetKey,
        children: h('button', {
        type: 'button', className: 'gp-icon-btn',
        'aria-label': a.armed ? a.t('changes.discardConfirm') : a.t('changes.discard'),
        style: a.armed ? { color: 'var(--dsw-alias-state-error-primary)' } : {},
        disabled: a.busy,
        // The first press only arms, so it raises the confirm wording itself
        // instead of waiting for another hover; the second press executes.
        onClick: (e: Event) => {
          const detail = (e as MouseEvent).detail ?? 1
          if (a.armed && detail <= 1) a.hideTip()
          // The handler decides whether this press armed or executed; a
          // double-click's second press is ignored there.
          if (a.onDiscard(detail)) a.showTipNow(e.currentTarget as HTMLElement, a.t('changes.discardTipArmed'))
        },
      }, h('span', { 'aria-hidden': true }, h(TrashIcon, { size: 14 }))) }),
    ]),
    // The row name is the row's own open action. It is a focusable button of
    // its own so the checkbox, stage and discard controls keep their native
    // semantics and focus order; clicks on the row's padding still open the
    // same action through the row handler above.
    h('button', {
      key: 'nm', type: 'button',
      className: 'gp-tree-name gp-file-row__main',
      title, 'aria-label': title,
      style: FILE_MAIN_STYLE,
      onClick: (e: Event) => { e.stopPropagation(); a.onOpen() },
    }, [
      name,
      // The flat list repeats the directory after the name — unless a rename
      // already carries its source path, which names a directory too: one
      // "from" per row, not two.
      dir !== '' && a.showDir && c.oldPath === undefined
        ? h('span', { key: 'd', className: 'gp-file-row__aside' }, dir)
        : null,
      c.oldPath === undefined
        ? null
        : h('span', { key: 'o', className: 'gp-file-row__aside gp-file-row__from' }, `\u2190 ${c.oldPath}`),
    ]),
  ])
}

/** One directory-level control: its wording is the caller's (the side differs). */
export interface DirRowButton {
  readonly label: string
  readonly tip: string
  readonly glyph: string
  readonly onAct: () => void
}

export interface DirRowActions {
  readonly path: string
  readonly name: string
  readonly depth: number
  readonly collapsed: boolean
  /** Descendant change count, shown as a badge. */
  readonly count: number
  /** Tri-state of the directory's rows against the current selection. */
  readonly pick: GroupPickState
  readonly busy: boolean
  readonly tipResetKey: number
  /** Stage / unstage of the subtree; null when it has nothing to act on. */
  readonly stage: DirRowButton | null
  /** Working-tree discard of the subtree; null on the index side. */
  readonly discard: Omit<DirRowButton, 'glyph'> | null
  readonly onToggle: () => void
  readonly onTogglePick: () => void
  readonly toggleTitle: string
  readonly selectAllLabel: string
  readonly hideTip: () => void
}

/**
 * Directory row of the tree view: collapse control, descendant count, select-all
 * over the subtree, and the directory's own stage / discard. The fold control is
 * a real button (Enter / Space work natively, the row announces `aria-expanded`)
 * while the select-all and the actions sit beside it, so no interactive control
 * is nested inside another.
 */
export function renderDirRow(a: DirRowActions): JSX.Element {
  const stage = a.stage
  const discard = a.discard
  return h('div', {
    key: a.path,
    className: `gp-dir-row${a.collapsed ? ' gp-dir-row--collapsed' : ''}`,
    style: { '--gp-change-depth': `${a.depth * INDENT}px` },
  }, [
    h('span', { key: 'pick', className: 'gp-dir-row__pick' }, h('input', {
      type: 'checkbox', className: 'gp-check',
      checked: a.pick === 'all',
      ref: (el: HTMLInputElement | null) => { if (el !== null) el.indeterminate = a.pick === 'partial' },
      disabled: a.busy,
      'aria-label': a.selectAllLabel,
      // Like the group head's checkbox: never let a click here also land on
      // whatever the row gains as a parent click target later (fold etc.).
      onClick: (e: Event) => e.stopPropagation(),
      onChange: a.onTogglePick,
    })),
    // The fold control fills the row between the pick and the actions, so a
    // click anywhere in that stretch folds it.
    h(PlatformTip, { key: 'toggle', label: a.toggleTitle, side: 'top', resetKey: a.tipResetKey, children: h('button', {
      type: 'button', className: 'gp-dir-row__toggle',
      'aria-expanded': !a.collapsed,
      onClick: a.onToggle,
    }, [
      h(ChevronIcon, { key: 'chev', size: 12, open: !a.collapsed }),
      h('span', { key: 'ic', className: 'gp-dir-row__icon', 'aria-hidden': 'true' }, h(FolderIcon, { size: 13 })),
      h('span', { key: 'n', className: 'gp-dir-row__name', title: a.path }, a.name),
      h('span', { key: 'cnt', className: 'gp-dir-row__count' }, a.count),
    ]) }),
    h('span', { key: 'act', className: 'gp-dir-row__actions' }, [
      stage === null ? null : h(ShortTip, { key: 'stg', label: stage.tip, side: 'top', maxWidth: 300, delayMs: 140, resetKey: a.tipResetKey, children: h('button', {
        type: 'button', className: 'gp-icon-btn',
        'aria-label': stage.label,
        disabled: a.busy,
        onClick: () => { a.hideTip(); stage.onAct() },
      }, stage.glyph) }),
      discard === null ? null : h(ShortTip, { key: 'dis', label: discard.tip, side: 'top', maxWidth: 300, delayMs: 140, resetKey: a.tipResetKey, children: h('button', {
        type: 'button', className: 'gp-icon-btn',
        'aria-label': discard.label,
        disabled: a.busy,
        // A subtree discard is confirmed by its dialog, not by an armed button:
        // the same two-press gesture that is fine for one file is too cheap for
        // a directory.
        onClick: () => { a.hideTip(); discard.onAct() },
      }, h('span', { 'aria-hidden': true }, h(TrashIcon, { size: 14 }))) }),
    ]),
  ])
}
