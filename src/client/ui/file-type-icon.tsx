import type { JSX } from 'react'
import { FILE_GLYPH_PATHS, FOLDER_CLOSED_GLYPH_PATHS, svg } from '../icons.js'

/** Local file/folder glyph; carries the supplied path for styling and tests.
 * The outlines themselves come from `icons.tsx` — this only adds the marker
 * attribute the file list and the props dialog select on. */
export function FileTypeIcon(props: (
  | { readonly path: string }
  | { readonly kind: 'folder' }
) & { readonly size?: number; readonly className?: string }): JSX.Element {
  const marker = 'kind' in props ? 'folder' : props.path
  const size = props.size ?? 16
  // Stroke stays at the 1.2 the tree rows were laid out with; only the path is
  // shared with the standalone icons.
  return svg('kind' in props ? FOLDER_CLOSED_GLYPH_PATHS : FILE_GLYPH_PATHS, size, true, props.className, {
    'data-file-type': marker,
    strokeWidth: 1.2,
  })
}
