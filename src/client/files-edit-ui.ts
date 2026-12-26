/**
 * The file browser's edit-mode controls, composed by `FilesTab` into its wide
 * bar, compact bar and reader bar: the edit entry, save / cancel (the unsaved
 * marker floats on the editor itself, see `FileEditor`), the editor's wrap
 * toggle, and the Markdown edit / preview switch with the rendered draft it
 * shows.
 */
import { createElement as h, useEffect, useMemo, useState } from 'react'
import type { JSX } from 'react'
import { SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import type { GitKey } from './locales.js'
import type { FileEditApi } from './use-file-edit.js'
import type { EditAvailability } from './edit-buffer.js'
import { EditIcon, WrapIcon } from './icons.js'
import { ShortTip } from './platform-tip.js'
import { splitMermaidSegments, markdownKbdToCode, type MermaidSegment } from './mermaid-blocks.js'

type T = (key: GitKey, params?: Record<string, string | number>) => string

/** Markdown in edit mode offers its draft rendered: `text` holds what the
 * editor had when the user switched over (the editor stays mounted). */
export function useEditPreview(editing: boolean): {
  readonly text: string | null
  readonly set: (text: string | null) => void
  readonly segments: MermaidSegment[] | undefined
} {
  const [text, set] = useState<string | null>(null)
  useEffect(() => { if (!editing) set(null) }, [editing])
  const segments = useMemo<MermaidSegment[] | undefined>(() => (text === null
    ? undefined
    : splitMermaidSegments(text).map((segment) => segment.kind === 'mermaid'
      ? segment
      : { kind: 'markdown' as const, text: markdownKbdToCode(segment.text) })), [text])
  return { text, set, segments }
}

export interface EditControls {
  /** The entry into edit mode; null while editing or for a file without it. */
  readonly editButton: JSX.Element | null
  /** Cancel and save; null outside edit mode. The unsaved marker is not part
   * of it: the editor shows it as a floating badge. */
  readonly editActions: JSX.Element | null
  /** Word wrap for the editor (the read-only view's size cap does not apply:
   * the editor renders by viewport); null outside edit mode and in the
   * Markdown draft preview. */
  readonly editWrapButton: JSX.Element | null
  /** Edit / preview switch for a Markdown draft; null otherwise. */
  readonly editModeSeg: JSX.Element | null
}

export function renderEditControls(o: {
  readonly fileEdit: FileEditApi
  readonly editing: boolean
  /** Availability of the file the bar describes. The caller passes the
   * settled file's answer while the next read is in flight, so the entry does
   * not blink out of the bar between two documents. */
  readonly availability?: EditAvailability
  readonly markdown: boolean
  readonly preview: { readonly text: string | null; readonly set: (text: string | null) => void }
  readonly wrap: boolean
  readonly toggleWrap: () => void
  readonly tipResetKey: string
  /** Id prefix of the preview's SegmentedControl tab panels. */
  readonly modeId: string
  readonly t: T
}): EditControls {
  const { fileEdit, editing, preview, t } = o
  const avail = o.availability ?? fileEdit.availability
  // Shown for allow-listed files, disabled with the reason in its tip when
  // the host says this one cannot be edited without loss.
  const editButton = editing || avail.state === 'hidden'
    ? null
    : h(ShortTip, {
      key: 'edit', resetKey: o.tipResetKey,
      label: avail.state === 'disabled' ? t(avail.reason) : fileEdit.starting ? t('files.editStarting') : t('files.edit'),
      children: h('button', {
        type: 'button', className: 'gp-files__props gp-files__edit',
        'aria-label': t('files.edit'),
        ...(avail.state === 'disabled' ? { 'aria-disabled': true as const } : {}),
        'aria-busy': fileEdit.starting,
        onClick: () => { if (avail.state === 'ready' && !fileEdit.starting) fileEdit.start() },
      }, h(EditIcon, { size: 14 })),
    })
  // Save and cancel are labelled buttons: a disk write reads better as words
  // than as a glyph, and they are the only way out of edit mode.
  const editActions = editing
    ? h('div', { key: 'edit-actions', className: 'gp-files__edit-actions' }, [
      h(ShortTip, { key: 'cancel', resetKey: o.tipResetKey, label: t('files.editCancel'), children: h('button', {
        type: 'button', className: 'gp-btn gp-files__edit-cancel', disabled: fileEdit.saving || fileEdit.reloading,
        'aria-label': t('files.editCancel'),
        onClick: () => { preview.set(null); fileEdit.cancel() },
      }, t('files.editCancel')) }),
      h(ShortTip, { key: 'save', resetKey: o.tipResetKey, label: t(fileEdit.saving ? 'files.editSaving' : 'files.editSave'), children: h('button', {
        type: 'button', className: 'gp-btn gp-btn--primary gp-files__edit-save',
        disabled: !fileEdit.dirty || fileEdit.saving || fileEdit.reloading || fileEdit.rootMoved, 'aria-busy': fileEdit.saving || fileEdit.reloading,
        'aria-label': t(fileEdit.saving ? 'files.editSaving' : 'files.editSave'),
        onClick: () => fileEdit.save(),
      }, t(fileEdit.saving ? 'files.editSaving' : 'files.editSave')) }),
    ])
    : null
  const editWrapButton = editing && preview.text === null
    ? h(ShortTip, { key: 'wrap', resetKey: o.tipResetKey, label: t('files.wrap'), children: h('button', {
      type: 'button', className: 'gp-files__props',
      'aria-label': t('files.wrap'), 'aria-pressed': o.wrap,
      onClick: o.toggleWrap,
    }, h(WrapIcon, { size: 14 })) })
    : null
  const editModeSeg = editing && o.markdown
    ? h(SegmentedControl, {
      key: 'mode',
      className: 'gp-files__mode-seg',
      id: o.modeId,
      label: t('files.editMode'),
      value: preview.text === null ? 'edit' : 'preview',
      options: [
        { value: 'edit', label: t('files.editModeEdit') },
        { value: 'preview', label: t('files.editModePreview') },
      ],
      onChange: (next: string) => preview.set(next === 'preview' ? fileEdit.currentText() : null),
    })
    : null
  return { editButton, editActions, editWrapButton, editModeSeg }
}
