/**
 * One-shot "reveal this row" request for a virtualized list's Find navigation.
 *
 * The mount window has to follow the scroll container. Snapping it onto the
 * active match on every render drags it back to a row the reader scrolled away
 * from, leaving the viewport inside a spacer band — a blank pane (issue #201).
 * A reveal is therefore a request, not a derived state: it lives for the frames
 * that mount and centre the match, then clears itself so later scrolling is
 * never pulled back.
 *
 * `revision` re-arms the request when the match set changes under the same row
 * (e.g. a longer query whose first hit sits on the already active line).
 */
import { useEffect, useRef, useState } from 'react'

export function useRevealRow(
  active: boolean,
  row: number,
  revision: unknown,
  reveal: () => void,
): number | null {
  const [requested, setRequested] = useState<number | null>(null)
  // The scroll action closes over the current viewport/window from the caller;
  // the effect must not re-run (and re-scroll) just because that closure is new.
  const revealRef = useRef(reveal)
  revealRef.current = reveal
  useEffect(() => {
    if (!active || row < 0) { setRequested(null); return }
    setRequested(row)
  }, [active, row, revision])
  useEffect(() => {
    if (requested === null) return
    const revealRow = requested
    let clear = 0
    const id = requestAnimationFrame(() => {
      revealRef.current()
      // Keep the snapped window one more frame: the viewport tracker learns the
      // new offset from the scroll event, which runs before the next frame's
      // callbacks. Dropping the snap in this frame would paint the old window
      // against the new offset.
      clear = requestAnimationFrame(() => setRequested((cur) => (cur === revealRow ? null : cur)))
    })
    return () => {
      cancelAnimationFrame(id)
      if (clear !== 0) cancelAnimationFrame(clear)
    }
  }, [requested])
  return requested
}
