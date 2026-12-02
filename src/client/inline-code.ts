/**
 * Inline `code` runs of a translated sentence.
 *
 * The Git Flow start form has to name two identifiers in one sentence — the
 * repository and the base branch — and a plain translated string cannot carry
 * per-identifier markup. Dictionaries therefore wrap each identifier in
 * backticks (`` 将基于 `{repo}` 的 `{base}` 分支… ``), the way Markdown spells
 * inline code, and this splits the rendered sentence back into text and code
 * runs so the dialog can give each identifier its own chip.
 *
 * A dictionary with an odd number of backticks is a translation bug: the split
 * would swallow the rest of the sentence as code, so the whole string is
 * returned as one text run and stays visible instead.
 */
export interface InlineCodeRun {
  readonly text: string
  /** True for a backtick-delimited run; false for the sentence around it. */
  readonly code: boolean
}

export function splitInlineCode(text: string): readonly InlineCodeRun[] {
  const ticks = text.split('`')
  // Even index = text, odd index = code. An even split length means one tick is
  // unclosed, and guessing where the identifier ends is worse than not styling.
  if (ticks.length % 2 === 0) return [{ text, code: false }]
  return ticks
    .map((part, index) => ({ text: part, code: index % 2 === 1 }))
    .filter((run) => run.text !== '')
}
