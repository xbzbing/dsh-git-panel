/**
 * Dwell logic of the blame card shown for the source line under the pointer.
 *
 * The card opens once the pointer has rested on one line for the dwell time;
 * moving to another line restarts the dwell, and the card that is already open
 * stays until the new one replaces it, so gliding along a run of lines does
 * not blink. An open card survives the pointer crossing the gap to it, and
 * leaving it, for a short grace, so its buttons can be reached. Scrolling or
 * pressing dismisses it at once: the line it described has moved, or a
 * selection has started.
 *
 * No DOM and no React: the source view feeds it pointer events, and the timers
 * are injected so the timings are plain unit tests.
 */
export const BLAME_DWELL_MS = 400
export const BLAME_GRACE_MS = 200

export interface HoverClock {
  set(fn: () => void, ms: number): unknown
  clear(id: unknown): void
}

export interface BlameHover {
  /** The pointer is over source line `line` (1-based), or left the code (`null`). */
  move(line: number | null): void
  /** The pointer entered the open card. */
  enterCard(): void
  /** The pointer left the card: it closes unless the pointer returns in time. */
  leaveCard(): void
  /** Close at once and forget the line under the pointer. */
  dismiss(): void
}

const browserClock: HoverClock = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
}

export function createBlameHover(open: (line: number) => void, close: () => void, clock: HoverClock = browserClock): BlameHover {
  let dwell: unknown
  let grace: unknown
  /** The line under the pointer; null once the pointer left the code. */
  let line: number | null = null
  /** The line the open card describes. */
  let shown: number | null = null
  const stopDwell = (): void => { if (dwell !== undefined) { clock.clear(dwell); dwell = undefined } }
  const stopGrace = (): void => { if (grace !== undefined) { clock.clear(grace); grace = undefined } }
  const shut = (): void => {
    if (shown === null) return
    shown = null
    close()
  }
  const closeSoon = (): void => {
    if (shown !== null && grace === undefined) grace = clock.set(() => { grace = undefined; shut() }, BLAME_GRACE_MS)
  }
  return {
    move(next) {
      stopGrace()
      if (next === line) return
      line = next
      stopDwell()
      // Leaving the code may be the pointer on its way to the card: wait.
      if (next === null) { closeSoon(); return }
      dwell = clock.set(() => { dwell = undefined; shown = next; open(next) }, BLAME_DWELL_MS)
    },
    enterCard() { stopGrace() },
    leaveCard() { closeSoon() },
    dismiss() {
      line = null
      stopDwell()
      stopGrace()
      shut()
    },
  }
}
