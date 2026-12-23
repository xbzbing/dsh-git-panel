/**
 * Whether a point lies on the visible characters of a code line, rather than
 * on the blank parts of its row: the indentation, the gaps between tokens, the
 * empty stretch after the text, an empty line. The source view asks this of
 * the line under the pointer before it treats the pointer as resting there.
 *
 * DOM only, no React. The characters' boxes come from ranges over the text
 * nodes, so highlighted lines, find marks and wrapped lines are all measured
 * as they are drawn.
 */

/** A line with more runs of visible characters than this is not refined: a
 * minified line costs more to scan than the pointer moves over it are worth,
 * and on such a line the blank parts are negligible anyway. */
const MAX_RUNS = 400

/** Whether `(x, y)` lies in a box with something in it (a pixel of slack on each side). */
function on(box: DOMRect, x: number, y: number): boolean {
  return box.width > 0 && x >= box.left - 1 && x <= box.right + 1 && y >= box.top && y <= box.bottom
}

export function pointOnContent(cell: Element, x: number, y: number): boolean {
  const whole = document.createRange()
  whole.selectNodeContents(cell)
  // Outside the line's own boxes there is nothing to hit: the row's margin.
  let inside = false
  for (const box of whole.getClientRects()) {
    if (on(box, x, y)) { inside = true; break }
  }
  if (!inside) return false
  const texts: Text[] = []
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) texts.push(node as Text)
  const run = document.createRange()
  let runs = 0
  for (const node of texts) {
    // Whitespace is not content — an empty line is just a <br>, no text node.
    for (const match of node.data.matchAll(/\S+/g)) {
      if (++runs > MAX_RUNS) return true
      const start = match.index ?? 0
      run.setStart(node, start)
      run.setEnd(node, start + match[0].length)
      if (on(run.getBoundingClientRect(), x, y)) return true
    }
  }
  return false
}
