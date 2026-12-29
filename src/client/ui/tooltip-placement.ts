export type TooltipSide = 'top' | 'bottom'

interface PlacementInput {
  anchor: { left: number; right: number; top: number; bottom: number }
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
  side: TooltipSide
}

interface TooltipPlacement {
  left: number
  top: number
  width: number
  height: number
  side: TooltipSide
  overflow: boolean
}

/** Space between the anchor edge and the bubble; no caller overrides it. */
const GAP = 8

const opposite: Record<TooltipSide, TooltipSide> = { top: 'bottom', bottom: 'top' }

export function placeTooltip(input: PlacementInput): TooltipPlacement {
  const { anchor, viewportWidth, viewportHeight, side } = input
  let { width, height } = input
  const margin = 12
  const maxWidth = Math.max(0, viewportWidth - margin * 2)
  const maxHeight = Math.max(0, viewportHeight - margin * 2)
  width = Math.min(width, maxWidth)
  height = Math.min(height, maxHeight)
  const clampX = (x: number): number => Math.max(margin, Math.min(x, viewportWidth - margin - width))
  const clampY = (y: number): number => Math.max(margin, Math.min(y, viewportHeight - margin - height))
  const centeredLeft = (): number => clampX((anchor.left + anchor.right - width) / 2)
  const positions: Record<TooltipSide, { left: number; top: number }> = {
    bottom: { left: centeredLeft(), top: anchor.bottom + GAP },
    top: { left: centeredLeft(), top: anchor.top - GAP - height },
  }
  for (const candidate of [side, opposite[side]]) {
    const position = positions[candidate]
    if (position.left >= margin && position.top >= margin
      && position.left + width <= viewportWidth - margin && position.top + height <= viewportHeight - margin) {
      return { ...position, side: candidate, width, height, overflow: false }
    }
  }
  const position = positions[side]
  return { left: clampX(position.left), top: clampY(position.top), side, width, height, overflow: true }
}
