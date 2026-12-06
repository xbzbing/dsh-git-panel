import { version } from 'react'

// React 18 forwards an unknown attribute; React 19 recognizes a boolean one.
const booleanInert = Number.parseInt(version, 10) >= 19

/**
 * `inert` removes a subtree from the accessibility tree and from the tab order,
 * which is what makes a `aria-modal` claim true.
 *
 * @param on Whether the element should be inert.
 * @returns Props to spread, empty when the element stays interactive.
 */
export function inertAttr(on: boolean): { readonly inert?: string | boolean } {
  return on ? { inert: booleanInert ? true : '' } : {}
}
