/**
 * Focus lifecycle for a portaled modal dialog: move focus to the close control
 * on open, keep Tab cycling inside the dialog, close on Escape (capture phase,
 * so it wins over handlers on the page behind) and restore the opener on
 * unmount. Shared by the image lightbox and the file fullscreen reader so both
 * follow the same contract.
 *
 * `onClose` is read through a ref: callers pass inline arrows, and re-running
 * the effect on every render would re-focus the dialog and restore focus on
 * each cleanup. `restoreRef` names the control to hand focus back to when the
 * opener itself is unmounted while the dialog is open; the ref is read after
 * the commit, so it points at the control that has just been re-rendered.
 * `restoreFocus` overrides that default for dialogs whose true launcher can
 * differ from the focused element, or that must decline restoration on unmount.
 *
 * Keys inside a `KEYS_OWNER_ATTR` subtree (the file editor) are offered to
 * that subtree first: the capture listener lets Tab / Escape through, and a
 * bubble listener applies the dialog's handling only when the subtree left
 * the event un-`preventDefault`ed. That is how Tab indents inside the editor
 * (`indentWithTab`), and how Escape closes the editor's find panel first
 * (CodeMirror's `searchKeymap` handles the key and marks it handled) before
 * a second Escape — with no panel open and the event left un-handled —
 * still reaches the dialog and closes the reader.
 *
 * `escape` turns the Escape half off for an overlay that is not the topmost
 * layer of its own right (the branch drawer yields it to whatever dialog is
 * open above it: this listener is a capture one, so it would otherwise close
 * both layers from one keystroke).
 *
 * `busy` owns Escape without closing: an in-flight write keeps its dialog so
 * its failure can still be shown. The owner's completion callback is unaffected
 * — success closes a busy dialog by changing the state that mounted it.
 */
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'

const FOCUSABLE = 'button, [href], input, select, textarea, [contenteditable="true"], [tabindex]:not([tabindex="-1"])'

/** Marks a subtree that handles its own Tab / Escape before the dialog does. */
export const KEYS_OWNER_ATTR = 'data-gp-keys-owner'
/** Equivalent marker for platform surfaces that only accept a class name. */
export const KEYS_OWNER_CLASS = 'gp-keys-owner'

function inKeysOwner(event: KeyboardEvent): boolean {
  const target = event.target
  return target instanceof Element && target.closest(`[${KEYS_OWNER_ATTR}], .${KEYS_OWNER_CLASS}`) !== null
}

/**
 * Marks the root of a mounted overlay that owns Escape. `useDialogFocus` sets
 * it, and the modal shell declares it, so an overlay can ask "is anything above
 * me?" without keeping a list of class names that goes stale.
 */
export const OVERLAY_ATTR = 'data-gp-overlay'

/** Whether any overlay above the page is mounted right now. */
export function hasOverlay(): boolean {
  return overlayDepth() > 0
}

/** How many overlays are mounted, bottom to top. A layer that owns Escape uses
 * this to tell "I am the top" from "a dialog opened above me": with one layer
 * the key is mine, with two it belongs to the one that opened last. */
export function overlayDepth(): number {
  return typeof document === 'undefined' ? 0 : document.querySelectorAll(`[${OVERLAY_ATTR}]`).length
}

/**
 * Whether `node` is the topmost mounted overlay. Portaled overlays are appended
 * in mount order, so document order is stacking order — the same assumption
 * `overlayDepth` already makes for the ones that yield.
 */
export function isTopOverlay(node: Element | null): boolean {
  if (typeof document === 'undefined' || node === null) return true
  const all = [...document.querySelectorAll(`[${OVERLAY_ATTR}]`)]
  return all.length === 0 || all[all.length - 1] === node
}

export function useDialogFocus(
  containerRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  initialFocusRef?: RefObject<HTMLElement | null>,
  restoreRef?: RefObject<HTMLElement | null>,
  escape = true,
  restoreFocus?: () => void,
  busy = false,
): void {
  const closeRef = useRef(onClose)
  const restoreFocusRef = useRef(restoreFocus)
  const busyRef = useRef(busy)
  const openerRef = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    closeRef.current = onClose
    restoreFocusRef.current = restoreFocus
    busyRef.current = busy
  })
  // Capture the opener before any layout effect can inert its background (the
  // file-diff dialog inerts everything behind it in its own layout effect).
  useLayoutEffect(() => {
    openerRef.current = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
  }, [])

  useEffect(() => {
    const root = containerRef.current
    // Only an overlay that owns Escape is marked as "above": the marker is what
    // a lower layer checks before claiming the keystroke for itself.
    if (escape) root?.setAttribute(OVERLAY_ATTR, '')
    initialFocusRef?.current?.focus()
    const focusables = (): HTMLElement[] => {
      const root = containerRef.current
      if (root === null) return []
      return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)]
        .filter((el) => !el.hasAttribute('disabled') && el.getClientRects().length > 0)
    }
    const handle = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (!escape) return
        // The find bar inside the dialog owns Escape while the caret is in it:
        // closing the whole dialog on the same keystroke would throw away the
        // reader's place. Not stopping propagation lets the bar's own handler
        // (React, bubble phase) receive the key.
        if (event.target instanceof Element && event.target.closest('.gp-find') !== null) return
        event.stopPropagation()
        // Consume the key while a write is in flight so neither this dialog nor
        // a layer behind it is dismissed; only the owner may close on success.
        if (busyRef.current) { event.preventDefault(); return }
        closeRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) return
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const idx = active === null ? -1 : items.indexOf(active)
      event.preventDefault()
      const delta = event.shiftKey ? -1 : 1
      const next = idx === -1
        ? (delta === -1 ? items.length - 1 : 0)
        : (idx + delta + items.length) % items.length
      items[next]?.focus()
    }
    // A key typed inside another overlay belongs to that overlay: cycling
    // focus back here would pull it out of the dialog the user is answering.
    // The nearest marked ancestor decides, so a confirmation portaled above
    // this dialog and one rendered inside it (the browser-fullscreen reader
    // card hosts its own confirmations) both count as another overlay. A
    // marked node that *wraps* this container does not: some dialogs mark
    // their backdrop while the focus root sits inside it (the branch sheet),
    // and that is this same layer.
    const inOtherOverlay = (event: KeyboardEvent): boolean => {
      const target = event.target
      if (!(target instanceof Element)) return false
      const nearest = target.closest(`[${OVERLAY_ATTR}]`)
      const container = containerRef.current
      if (nearest === null) return false
      return container === null || (nearest !== container && !nearest.contains(container))
    }
    const onCapture = (event: KeyboardEvent): void => {
      if (inOtherOverlay(event)) return
      if ((event.key === 'Escape' || event.key === 'Tab') && inKeysOwner(event)) return
      handle(event)
    }
    const onBubble = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || !inKeysOwner(event)) return
      handle(event)
    }
    window.addEventListener('keydown', onCapture, true)
    window.addEventListener('keydown', onBubble)
    return () => {
      window.removeEventListener('keydown', onCapture, true)
      window.removeEventListener('keydown', onBubble)
      if (escape) root?.removeAttribute(OVERLAY_ATTR)
      // Reading the ref here is the point: the named control is re-rendered by
      // the same commit that closes the dialog, so its node only exists now.
      if (restoreFocusRef.current !== undefined) restoreFocusRef.current()
      // eslint-disable-next-line react-hooks/exhaustive-deps
      else (restoreRef?.current ?? openerRef.current)?.focus()
    }
  }, [containerRef, initialFocusRef, restoreRef, escape])
}

/**
 * Remove the rest of the page from the accessibility tree and tab order while
 * a portaled modal is mounted. `inert` makes the dialog's `aria-modal` claim
 * true: focus and assistive technology cannot reach siblings behind it.
 *
 * Every ancestor level up to `<body>` is covered, not just direct siblings, so
 * a dialog portaled into a contained root works the same as one under body.
 * Elements already inert keep their state; only the attribute this hook added
 * is removed on unmount.
 */
export function useModalBackgroundInert(dialogRef: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return undefined
    const root = dialogRef.current
    if (root === null) return undefined
    const marked: HTMLElement[] = []
    let node: HTMLElement | null = root
    while (node !== null && node !== document.body) {
      const parent: HTMLElement | null = node.parentElement
      if (parent === null) break
      for (const sibling of parent.children) {
        if (sibling === node || !(sibling instanceof HTMLElement)) continue
        if (sibling.hasAttribute('inert')) continue
        sibling.setAttribute('inert', '')
        marked.push(sibling)
      }
      node = parent
    }
    return () => { for (const element of marked) element.removeAttribute('inert') }
  }, [dialogRef])
}
