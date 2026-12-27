/**
 * Whether a source view may lay its lines out as flowing paragraphs instead of
 * the fixed-height grid. Above either cap the flow layout's cost explodes:
 * every line mounts, and a short file of 5000-char lines reaches tens of MB of
 * layout work under the 10 MB text read cap, stalling first paint. Line count
 * alone is not enough of a guard, hence two caps.
 */

/** Rows above which wrapping is refused (flow layout mounts every line). */
export const MAX_WRAP_LINES = 2000
/** Bytes above which wrapping is refused (same reason, sized by content). */
export const MAX_WRAP_BYTES = 1024 * 1024

/**
 * Whether `text` fits in `limit` UTF-8 bytes. Counts code points (a valid
 * surrogate pair is one 4-byte point; an unpaired surrogate is encoded as
 * U+FFFD, 3 bytes, like `TextEncoder`) and stops at the first overrun.
 */
export function utf8BytesWithin(text: string, limit: number): boolean {
  let bytes = 0
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i)
    if (unit <= 0x7f) bytes += 1
    else if (unit <= 0x7ff) bytes += 2
    else if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; i += 1 } else bytes += 3
    } else bytes += 3
    if (bytes > limit) return false
  }
  return true
}

export function wrapCapOk(content: string, lines: number): boolean {
  return lines <= MAX_WRAP_LINES && utf8BytesWithin(content, MAX_WRAP_BYTES)
}
