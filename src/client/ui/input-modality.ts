/** Synchronous pointer-modality read for the local Tooltip (`ui/tooltip.tsx`):
 * a pointer press suppresses the focus-raised hint. PlatformTip's Document-level
 * touch hold-off is a separate subscription with its own timing (`tip-input.ts`). */
let pointerType: string | null = null

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pointerdown', (event) => { pointerType = event.pointerType }, true)
  window.addEventListener('keydown', () => { pointerType = null }, true)
}

export function pointerModality(): boolean {
  return pointerType !== null
}
