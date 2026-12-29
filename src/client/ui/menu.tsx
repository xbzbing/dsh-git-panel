import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createElement as h } from 'react'
import type { CSSProperties, JSX, KeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CheckIcon } from '../icons.js'
import { cls } from './cls.js'

export interface MenuItem {
  id: string
  label: ReactNode
  disabled?: boolean
  shortcut?: { keys: readonly string[]; aria?: string | undefined }
  icon?: ReactNode
  danger?: boolean
}

export interface MenuSeparator {
  type: 'separator'
  id: string
}

export interface MenuLabel {
  type: 'label'
  id: string
  text: string
}

export type MenuEntry = MenuItem | MenuSeparator | MenuLabel

interface MenuProps {
  open: boolean
  autoFocus?: boolean
  anchor: ReactNode
  items?: readonly MenuEntry[]
  children?: ReactNode
  footer?: readonly MenuEntry[]
  selectedId?: string | undefined
  onSelect?: (id: string) => void
  onClose: () => void
  align?: 'start' | 'end'
  side?: 'bottom' | 'top'
  portal?: boolean
  className?: string | undefined
  listClassName?: string | undefined
}

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
/** Both row roles: a selection menu marks its rows `menuitemradio` because
 * ARIA only allows `aria-checked` there, while a plain action menu keeps
 * `menuitem`. Keyboard handling and initial focus accept either. */
const MENU_ROW_SELECTOR = 'button[role="menuitem"]:not(:disabled), button[role="menuitemradio"]:not(:disabled)'

/** Controlled dropdown surface used by the panel's filter and action menus.
 *
 * Hard constraint: when this menu lives inside a `useDialogFocus` dialog it must
 * either receive `KEYS_OWNER_CLASS` as `listClassName` or sit under a wrapper
 * carrying `KEYS_OWNER_ATTR`. Without one of them the first Escape reaches the
 * dialog's own handler and closes the whole dialog instead of the menu; see
 * `src/client/flow-dialogs.tsx:56-63` for the working arrangement. */
export function Menu({
  open, autoFocus = false, anchor, items = [], children, footer = [],
  selectedId, onSelect, onClose, align = 'start', side = 'bottom',
  portal = false, className, listClassName,
}: MenuProps): JSX.Element {
  const rootRef = useRef<HTMLSpanElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

  const focusTrigger = useCallback((): void => {
    const root = rootRef.current
    if (root === null) return
    root.querySelector<HTMLElement>(FOCUSABLE)?.focus()
  }, [])

  useLayoutEffect(() => {
    if (!open || !autoFocus) return
    if (portal && position === null) return
    const list = listRef.current
    if (list === null) return
    list.querySelector<HTMLButtonElement>(MENU_ROW_SELECTOR)?.focus()
  }, [open, autoFocus, portal, position])

  useLayoutEffect(() => {
    if (!open || !portal) {
      setPosition(null)
      return undefined
    }
    let frame = 0
    const place = (): void => {
      const root = rootRef.current
      const list = listRef.current
      if (root === null || list === null) return
      const anchorRect = root.getBoundingClientRect()
      const width = list.offsetWidth
      const height = list.offsetHeight
      let left = align === 'end' ? anchorRect.right - width : anchorRect.left
      let top = side === 'top' ? anchorRect.top - 4 - height : anchorRect.bottom + 4
      left = Math.max(8, Math.min(left, window.innerWidth - 8 - width))
      top = Math.max(8, Math.min(top, window.innerHeight - 8 - height))
      setPosition((previous) => previous !== null && previous.left === left && previous.top === top ? previous : { left, top })
    }
    // A scroll burst reaches this capture listener several times per frame and
    // each pass reads the anchor rect (a forced layout), so coalesce to one
    // measurement per frame. The first placement stays synchronous: the portal
    // stays invisible until `position` lands and autofocus waits for it.
    const schedule = (): void => {
      if (frame !== 0) return
      frame = requestAnimationFrame(() => {
        frame = 0
        place()
      })
    }
    place()
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    return () => {
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      if (frame !== 0) {
        cancelAnimationFrame(frame)
        frame = 0
      }
    }
  }, [open, portal, align, side])

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.defaultPrevented) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        focusTrigger()
        return
      }
      const active = document.activeElement
      if (!(active instanceof Element)) return
      const inRoot = rootRef.current?.contains(active) === true
      const inList = listRef.current?.contains(active) === true
      const rows = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>(MENU_ROW_SELECTOR) ?? [])
      if (rows.length === 0) return
      if (inRoot && !inList) {
        if (event.key === 'Tab') {
          if (event.shiftKey) { onClose(); return }
          event.preventDefault()
          rows[0]?.focus()
          return
        }
        if (event.key === 'ArrowDown' || event.key === 'Home') {
          event.preventDefault()
          rows[0]?.focus()
          return
        }
        if (event.key === 'ArrowUp' || event.key === 'End') {
          event.preventDefault()
          rows[rows.length - 1]?.focus()
        }
        return
      }
      if (!inList || event.key !== 'Tab') return
      const index = rows.indexOf(active as HTMLButtonElement)
      if (index === -1) return
      if (event.shiftKey && index === 0) {
        event.preventDefault()
        onClose()
        focusTrigger()
        return
      }
      if (!event.shiftKey && index === rows.length - 1) {
        event.preventDefault()
        onClose()
        focusTrigger()
      }
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (rootRef.current?.contains(target) === true) return
      if (listRef.current?.contains(target) === true) return
      onClose()
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open, onClose, focusTrigger])

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End']
    if (!keys.includes(event.key)) return
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(MENU_ROW_SELECTOR))
    if (rows.length === 0) return
    const current = rows.indexOf(document.activeElement as HTMLButtonElement)
    let next: number
    if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = rows.length - 1
    else if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % rows.length
    else next = current < 0 ? rows.length - 1 : (current - 1 + rows.length) % rows.length
    event.preventDefault()
    rows[next]?.focus()
  }

  const select = (id: string): void => {
    onSelect?.(id)
    focusTrigger()
  }

  const isSelected = (id: string): boolean =>
    selectedId === id
  const selecting = selectedId !== undefined

  const renderEntries = (entries: readonly MenuEntry[]): ReactNode[] => entries.map((entry) => {
    if ('type' in entry && entry.type === 'separator') {
      return h('div', { key: entry.id, role: 'separator', className: 'gp-menu-separator' })
    }
    if ('type' in entry && entry.type === 'label') {
      return h('div', {
        key: entry.id,
        className: 'gp-menu-label',
        'data-menu-label': '',
        role: 'presentation',
      }, entry.text)
    }
    const selected = isSelected(entry.id)
    const shortcut = entry.shortcut
    return h('button', {
      key: entry.id,
      type: 'button',
      role: selecting ? 'menuitemradio' : 'menuitem',
      className: cls('gp-menu-item', selected ? 'gp-menu-item--selected' : undefined, entry.danger === true ? 'gp-menu-item--danger' : undefined),
      'data-selected': selected ? 'true' : undefined,
      // Only a selection menu reports checked state; a plain action menu would
      // otherwise claim every row is unchecked.
      'aria-checked': selecting ? String(selected) : undefined,
      'aria-keyshortcuts': shortcut?.aria,
      disabled: entry.disabled === true,
      onClick: () => { select(entry.id) },
    }, [
      selecting
        ? h('span', { key: 'check', className: 'gp-menu-item__check', 'aria-hidden': true },
          selected ? h(CheckIcon, { size: 14 }) : null)
        : null,
      entry.icon === undefined ? null : h('span', { key: 'icon', className: 'gp-menu-item__icon', 'aria-hidden': true }, entry.icon),
      h('span', { key: 'label', className: 'gp-menu-item__label' }, entry.label),
      shortcut !== undefined && shortcut.keys.length > 0
        ? h('span', { key: 'shortcut', className: 'gp-menu-item__shortcut', 'aria-hidden': true }, shortcut.keys.join(''))
        : null,
    ])
  })

  const list = open ? h('div', {
    ref: listRef,
    id: listId,
    role: 'menu',
    'data-menu-surface': '',
    ...(portal ? { 'data-portal': 'true' } : {}),
    className: cls('gp-menu-list', listClassName),
    style: portal
      ? { left: position?.left ?? 0, top: position?.top ?? 0, visibility: position === null ? 'hidden' : 'visible' } as CSSProperties
      : undefined,
    onKeyDown: onListKeyDown,
  }, [...renderEntries(items), children ?? null, ...renderEntries(footer)]) : null

  return h('span', { ref: rootRef, className: cls('gp-menu-root', className) },
    anchor,
    portal && list !== null ? createPortal(list, document.body) : list)
}
