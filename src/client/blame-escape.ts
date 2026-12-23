/**
 * What Escape does to the blame surface of a source view. The key is read
 * where it was typed, not where the focus happens to be: the card is raised
 * by the pointer, and a reader who switched the column on from the toolbar
 * and then pressed Escape has the focus on that button, or on nothing.
 *
 * Escape lets go of what the view raised, most recent first — a pinned card,
 * then a hover card — and never the standing column: the column is a reading
 * preference with its own switch, and inside the full-screen reader Escape
 * has to keep meaning "leave the reader".
 *
 * No DOM: the source view reports what it knows about the key and gets the
 * action back.
 */
export type BlameEscapeAction = 'release' | 'dismiss' | null

export interface BlameEscapeFacts {
  readonly key: string
  /** An input method is composing: its Escape cancels the candidate list. */
  readonly composing: boolean
  /** A handler nearer the key already took it. */
  readonly defaultPrevented: boolean
  /** The key was typed in a text field or the find bar: they own it. */
  readonly inField: boolean
  /** The view is on screen, and the key was typed where this view is shown. */
  readonly inScope: boolean
  readonly pinned: boolean
  /** A card is open, pinned or not. */
  readonly card: boolean
}

export function blameEscapeAction(facts: BlameEscapeFacts): BlameEscapeAction {
  if (facts.key !== 'Escape' || facts.composing || facts.defaultPrevented || facts.inField || !facts.inScope) return null
  if (facts.pinned) return 'release'
  return facts.card ? 'dismiss' : null
}
