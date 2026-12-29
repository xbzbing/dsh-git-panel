import { createElement as h } from 'react'
import type { JSX } from 'react'
import { cls } from './cls.js'

/** The panel renders the loading ring and nothing else; the union stays a type so
 * every call site keeps naming the state it means. */
export type StateDotState = 'ongoing'

/** State mark with a self-contained loading ring; colors come from host tokens. */
export function StateDot({ state, size, className }: {
  state: StateDotState
  size?: number
  className?: string
}): JSX.Element {
  const edge = size ?? 14
  return h('span', {
    className: cls('gp-state-dot', 'gp-state-dot--ongoing', className),
    style: { width: edge, height: edge },
    'aria-hidden': true,
  }, h('svg', {
    className: 'gp-state-dot__svg',
    'data-state': state,
    width: edge,
    height: edge,
    viewBox: '0 0 24 24',
    'aria-hidden': true,
  }, h('g', { 'data-spinner-motion': '', className: 'gp-state-dot__motion' }, [
    h('circle', {
      key: 'track',
      'data-spinner-track': '',
      cx: 12,
      cy: 12,
      r: 9.5,
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 2,
      opacity: 0.25,
    }),
    h('circle', {
      key: 'arc',
      'data-spinner-arc': '',
      cx: 12,
      cy: 12,
      r: 9.5,
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 2,
      strokeLinecap: 'round',
      strokeDasharray: '16 44',
    }),
  ])))
}
