import { useCallback, useEffect, useRef } from 'react'
import { createElement as h } from 'react'
import type { CSSProperties, JSX, KeyboardEvent, ReactNode } from 'react'
import { cls } from './cls.js'

export interface SegmentedControlOption<Value extends string = string> {
  value: Value
  label: string
  disabled?: boolean
}

type WalkKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End'

function isWalkKey(key: string): key is WalkKey {
  return key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown'
    || key === 'Home' || key === 'End'
}

function walk<Value extends string>(
  options: readonly SegmentedControlOption<Value>[],
  from: number,
  key: WalkKey,
): SegmentedControlOption<Value> | undefined {
  const enabled = options.filter((option) => option.disabled !== true)
  if (key === 'Home') return enabled[0]
  if (key === 'End') return enabled[enabled.length - 1]
  const step = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1
  const count = options.length
  for (let offset = 1; offset < count; offset += 1) {
    const candidate = options[((from + step * offset) % count + count) % count]
    if (candidate !== undefined && candidate.disabled !== true) return candidate
  }
  return undefined
}

export function SegmentedControl<Value extends string>({
  id, value, options, onChange, label, disabled = false, className,
}: {
  id: string
  value: Value
  options: readonly SegmentedControlOption<Value>[]
  onChange: (next: Value) => void
  label: string
  disabled?: boolean
  className?: string | undefined
}): JSX.Element {
  const list = useRef<HTMLDivElement>(null)
  const selected = options.findIndex((option) => option.value === value)

  useEffect(() => {
    const root = list.current
    if (root === null) return
    if (!root.contains(document.activeElement)) return
    root.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus()
  }, [value])

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (!isWalkKey(event.key)) return
    event.preventDefault()
    const target = walk(options, selected, event.key)
    if (target !== undefined && target.value !== value) onChange(target.value)
  }

  const indicator = {
    '--gp-seg-count': String(options.length),
    '--gp-seg-index': String(selected),
  } as CSSProperties

  return h('div', {
    ref: list,
    role: 'tablist',
    'aria-label': label,
    className: cls('gp-seg-control', className),
    style: indicator,
  }, [
    h('span', { key: 'indicator', 'aria-hidden': true, className: 'gp-seg-control__indicator' }),
    ...options.map((option) => {
      const active = option.value === value
      return h('button', {
        key: option.value,
        id: `${id}-${option.value}`,
        type: 'button',
        role: 'tab',
        'aria-selected': active,
        'aria-controls': `${id}-${option.value}-panel`,
        tabIndex: active ? 0 : -1,
        disabled: disabled || option.disabled === true,
        className: 'gp-seg-control__tab',
        onClick: () => { if (!active) onChange(option.value) },
        onKeyDown,
      }, option.label)
    }),
  ])
}

export interface SegmentedTab<Value extends string = string> {
  value: Value
  label: ReactNode
  id: string
  panelId: string
}

export function SegmentedTabs<Value extends string>({
  items, value, onChange, label, className,
}: {
  items: readonly [SegmentedTab<Value>, ...SegmentedTab<Value>[]]
  value: Value
  onChange: (value: Value) => void
  label: string
  className?: string | undefined
}): JSX.Element {
  const selectedIndex = items.findIndex((item) => item.value === value)

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = (index + items.length - 1) % items.length; break
      case 'ArrowRight': next = (index + 1) % items.length; break
      case 'Home': next = 0; break
      case 'End': next = items.length - 1; break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    const tablist = event.currentTarget.parentElement
    const nextItem = items[next]
    if (tablist === null || nextItem === undefined) return
    tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]').item(next).focus()
    onChange(nextItem.value)
  }, [items, onChange])

  return h('div', {
    role: 'tablist',
    'aria-label': label,
    className: cls('gp-seg-tabs', className),
    style: { gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` },
  }, [
    h('span', {
      key: 'indicator',
      className: 'gp-seg-tabs__indicator',
      'aria-hidden': true,
      style: {
        width: `calc((100% - 2 * var(--gp-seg-tabs-inset)) / ${items.length})`,
        transform: `translateX(${selectedIndex * 100}%)`,
      },
    }),
    ...items.map((item, index) => h('button', {
      key: item.value,
      id: item.id,
      type: 'button',
      role: 'tab',
      className: 'gp-seg-tabs__tab',
      'aria-selected': value === item.value,
      'aria-controls': item.panelId,
      tabIndex: value === item.value ? 0 : -1,
      onClick: () => { onChange(item.value) },
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => { onKeyDown(event, index) },
    }, item.label)),
  ])
}
