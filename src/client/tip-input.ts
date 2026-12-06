/** Shared input guard for public Tooltip releases that still use mouse events. */
import { useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'

interface TooltipInput {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => boolean
}

const inputs = new WeakMap<Document, TooltipInput>()
const allowedOnServer = (): boolean => true
const noSubscription = (): (() => void) => () => {}

function inputFor(doc: Document): TooltipInput {
  const cached = inputs.get(doc)
  if (cached !== undefined) return cached
  let allowed = true
  const listeners = new Set<() => void>()
  const update = (next: boolean): void => {
    if (allowed === next) return
    allowed = next
    // A crossing's pointerover precedes the primitive's enter handler. Publish
    // the changed disabled prop before that same gesture reaches the anchor.
    flushSync(() => { for (const listener of listeners) listener() })
  }
  const onPointer = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') update(false)
    // Compatibility mouseenter/mousemove events from a tap are not pointer
    // events. Only explicit mouse/pen pointer input can leave the touch state;
    // the public primitive owns its own hover-capability media checks.
    else if (event.pointerType === 'mouse' || event.pointerType === 'pen') update(true)
  }
  const onKeyboard = (): void => update(true)
  const input: TooltipInput = {
    getSnapshot: () => allowed,
    subscribe: (listener) => {
      if (listeners.size === 0) {
        doc.addEventListener('pointerdown', onPointer, true)
        doc.addEventListener('pointerover', onPointer, true)
        doc.addEventListener('pointermove', onPointer, true)
        doc.addEventListener('keydown', onKeyboard, true)
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size !== 0) return
        doc.removeEventListener('pointerdown', onPointer, true)
        doc.removeEventListener('pointerover', onPointer, true)
        doc.removeEventListener('pointermove', onPointer, true)
        doc.removeEventListener('keydown', onKeyboard, true)
      }
    },
  }
  inputs.set(doc, input)
  return input
}

/** Toggle only the public disabled prop; a touch never remounts the action. */
export function useTooltipInputAllowed(): boolean {
  const input = typeof document === 'undefined' ? undefined : inputFor(document)
  return useSyncExternalStore(input?.subscribe ?? noSubscription, input?.getSnapshot ?? allowedOnServer, allowedOnServer)
}
