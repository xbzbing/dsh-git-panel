/**
 * Column set of the wide commit row.
 *
 * The overview's history column is flexible, so it can be narrower than the five
 * columns want — a sidebar, a wide branch column or a narrow window is enough.
 * Three invariants keep the row inside its own box at any width:
 *  - every track that is not the subject's `1fr` has a `minmax(0, …)` min, so the
 *    graph and the date can give way instead of pushing the row past its right
 *    edge (`.gp-graph-cell` clips the graph to whatever it gets);
 *  - the subject keeps a readable floor: a graph too wide for the column shrinks
 *    (and clips) instead of taking the subject track down to 0px;
 *  - the column set follows the measured width, shedding the author (in the
 *    detail pane and the hover card), then the hash (also there). The graph, the
 *    subject and the date are always present.
 *
 * The thresholds are comfort levels, not fit checks: below one, the subject
 * would read as a sliver, so the next tier's dropped column buys it back.
 *
 * Pure: the caller passes the measured width, so the choice is unit-testable and
 * the component keeps no layout arithmetic. See ADR-0033.
 */
import { GRAPH_LANE_W } from './git-graph.js'

/** Width of the hash track (7 abbreviated chars in the mono face). */
export const COMMIT_HASH_W = 72
/** Width of the author track; the widest column that carries no unique data. */
export const COMMIT_AUTHOR_W = 120
/** Grid gap between tracks. */
export const COMMIT_GAP = 8
/** Row padding: 10px on each side. */
export const COMMIT_ROW_PAD = 20
/** Subject width the row wants before it drops a column instead. */
export const COMMIT_SUBJECT_COMFORT = 100
/**
 * Lanes the graph counts on while choosing the column set. A graph that opens
 * more lanes than this does not drop the hash/author columns; the graph track
 * itself may grow past the reserve when the row has room, up to its real width.
 */
export const COMMIT_GRAPH_COMFORT_LANES = 15

export interface CommitColumns {
  /** `grid-template-columns` for the row. */
  readonly template: string
  readonly showHash: boolean
  readonly showAuthor: boolean
}

/** Padding plus the gaps between `count` tracks. */
function chrome(count: number): number {
  return (count - 1) * COMMIT_GAP + COMMIT_ROW_PAD
}

/** Subject floor: at most the comfort width, and never more than the slack. */
function subjectFloor(available: number, timeW: number, fixed: number, count: number): number {
  return Math.min(COMMIT_SUBJECT_COMFORT, Math.max(0, available - timeW - fixed - chrome(count)))
}

/** Graph track max: give way down to the subject floor, grow to the real width. */
function graphFit(available: number, graphW: number, timeW: number, fixed: number, count: number): number {
  const room = available - timeW - fixed - subjectFloor(available, timeW, fixed, count) - chrome(count)
  return Math.max(0, Math.min(graphW, room))
}

/** Graph track max for the two-line compact / stacked row (graph + text). */
export function compactGraphWidth(available: number, graphW: number): number {
  if (!(available > 0)) return Math.min(graphW, COMMIT_GRAPH_COMFORT_LANES * GRAPH_LANE_W)
  return graphFit(available, graphW, 0, 0, 2)
}

/**
 * @param available - measured client width of the history list
 * @param graphW - width the commit graph wants (all loaded lanes × lane width)
 * @param timeW - measured width of the relative-time column (time-column.ts)
 */
export function commitColumns(available: number, graphW: number, timeW: number): CommitColumns {
  const graph = (width: number): string => `minmax(0,${width}px)`
  const reserveW = Math.min(graphW, COMMIT_GRAPH_COMFORT_LANES * GRAPH_LANE_W)
  const fiveFixed = COMMIT_HASH_W + COMMIT_AUTHOR_W
  const fourFixed = COMMIT_HASH_W
  // A list that has not been measured yet (first paint, a hidden tab) keeps the
  // full set: every width degrades from it.
  if (!(available > 0)) {
    return {
      template: `${graph(reserveW)} minmax(0,1fr) ${COMMIT_HASH_W}px ${COMMIT_AUTHOR_W}px ${timeW}px`,
      showHash: true,
      showAuthor: true,
    }
  }
  // Tier selection counts on the comfort reserve, not on every lane the loaded
  // history happens to open: an older page can open dozens of lanes and must not
  // cost the row its hash/author columns. Each template then lets the graph use
  // the room left beyond the subject floor, up to graphW (ADR-0033).
  if (available >= reserveW + COMMIT_SUBJECT_COMFORT + fiveFixed + timeW + chrome(5)) {
    return {
      template: `${graph(graphFit(available, graphW, timeW, fiveFixed, 5))} minmax(0,1fr) ${COMMIT_HASH_W}px ${COMMIT_AUTHOR_W}px ${timeW}px`,
      showHash: true,
      showAuthor: true,
    }
  }
  if (available >= reserveW + COMMIT_SUBJECT_COMFORT + fourFixed + timeW + chrome(4)) {
    return {
      template: `${graph(graphFit(available, graphW, timeW, fourFixed, 4))} minmax(0,1fr) ${COMMIT_HASH_W}px ${timeW}px`,
      showHash: true,
      showAuthor: false,
    }
  }
  return {
    template: `${graph(graphFit(available, graphW, timeW, 0, 3))} minmax(0,1fr) ${timeW}px`,
    showHash: false,
    showAuthor: false,
  }
}
