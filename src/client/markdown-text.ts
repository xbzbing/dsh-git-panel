/**
 * Markdown parsing for the rendered file preview: the pure half of the
 * Markdown pane. Document text goes in, a neutral node tree comes out
 * (`MarkdownNode`), and `ui/markdown.tsx` only turns that tree into React
 * elements — so URL safety, footnote bookkeeping and the block/inline grammar
 * are all testable from `node --test` with no DOM and no React.
 *
 * Destinations reach the browser as `href` / `src`, and WHATWG URL parsing
 * strips tabs, line feeds and leading C0 controls from anywhere in a URL while
 * reading `\` as `/` — an authored `java\tscript:` therefore comes back as an
 * executable scheme. `safeLink` / `safeImage` reject control characters and
 * backslash leads outright, then resolve anything carrying a scheme through
 * `new URL` and keep only the protocols this preview may open.
 */

/** Resolver for relative image destinations beside the open document. */
export interface MarkdownPathImages {
  readonly resolve: (destination: string) => string | undefined
}

/** One parsed node. `text` carries leaf content (plain text, inline code, a
 * fence's body); `attrs` are element attributes; `children` are nested nodes.
 * Two tags are renderer hooks rather than HTML: `gp-code` is a fenced block
 * (the renderer mounts the highlighted copy button) and `gp-footnotes` the
 * footnotes section (the renderer supplies its heading label). */
export interface MarkdownNode {
  readonly tag: string
  readonly key: string
  readonly text?: string
  readonly attrs?: Readonly<Record<string, string>>
  readonly children?: readonly MarkdownNode[]
}

export interface MarkdownParseOptions {
  readonly pathImages?: MarkdownPathImages
}

/** Recursion budget for the self-recursive block and inline passes. A 15 KB
 * document can nest thousands of blockquotes or list levels; without a cap the
 * recursion overflows the stack and, with no error boundary around the pane,
 * unmounts the whole panel. Past the cap the remaining input renders as one
 * plain paragraph instead of recursing. */
export const MAX_MD_DEPTH = 32

/** Remaining characters inline scans may still read across one parse. The
 * object is shared by reference through every nested inline pass, so the
 * total scanning of one document stays bounded by a constant multiple of its
 * length even when many unclosed markers each want to scan to the end. */
interface ScanBudget {
  remaining: number
}

interface InlineContext {
  readonly pathImages?: MarkdownPathImages
  readonly footnotes?: ReadonlyMap<string, string>
  readonly footnoteOrder?: string[]
  /** Off inside a link label: a link there would nest `<a>` inside `<a>`
   * (invalid DOM), so those links stay literal text while images inside the
   * label keep rendering (badge syntax: `[![alt](img)](href)`). */
  readonly links: boolean
  readonly scan: ScanBudget
}

/** Inline scans may read at most this many times the normalized document
 * length (plus a small base): enough headroom for ordinary nested markup,
 * linear in the input for repeated unclosed candidates. */
const SCAN_BUDGET_FACTOR = 8
const SCAN_BUDGET_BASE = 1024

/** C0 controls and DEL. The URL parser removes tabs and line feeds from
 * anywhere in a URL and strips leading C0 controls, so a scheme hidden behind
 * them survives a scheme-shape regex. */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

/** The protocols this preview may hand to the browser as a navigation. */
const SAFE_LINK_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:'])

/** A URL scheme as WHATWG defines one: ASCII letter, then letters, digits,
 * `+`, `-`, `.` — the same shape the parser accepts, matched case-insensitively. */
const SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:/i

/** A leading `\` (or a `/` followed by one) reads as `//` to the URL parser:
 * `\\evil.com` and `/\evil.com` both become protocol-relative references to
 * another origin. */
const BACKSLASH_LEAD = /^(?:\\|\/[\\])/

/** Destinations that render as a real anchor: web and mail schemes plus
 * same-document jumps. Local file destinations have no in-panel navigation
 * here, so they stay plain text (as the delegate-less platform Markdown did).
 */
const NAVIGABLE_LINK = /^(?:https?:|mailto:|#)/i

/** Prefix of an autolink, tested at one index with `lastIndex` so a `<` never
 * slices the rest of the input. */
const AUTOLINK_PREFIX = /<(?:https?:\/\/|mailto:)/iy

/** An autolink body up to its closing `>`. */
const AUTOLINK_BODY = /^<((?:https?:\/\/|mailto:)[^ >]+)>/i

/** Charge `count` scanned characters to a parse's shared budget. Once the
 * budget cannot cover a scan it drops to zero and returns false. */
function spendScan(scan: ScanBudget, count: number): boolean {
  if (scan.remaining < count) {
    scan.remaining = 0
    return false
  }
  scan.remaining -= count
  return true
}

/** `indexOf` that charges the characters it reads to a parse's scan budget.
 * A scan the budget cannot cover returns -1, the same answer as "absent", so
 * callers fall back to literal text without throwing or dropping input. */
function scanIndexOf(text: string, needle: string, from: number, scan: ScanBudget): number {
  if (from >= text.length || scan.remaining <= 0) return -1
  const found = text.indexOf(needle, from)
  const scanned = found === -1 ? text.length - from : found - from + needle.length
  if (!spendScan(scan, scanned)) return -1
  return found
}

/** The `href` a link destination may carry, or undefined when the link must
 * not be followed. Relative paths and `#hash` jumps pass; anything else has to
 * parse to an allowlisted protocol. */
export function safeLink(destination: string): string | undefined {
  const value = destination.trim()
  if (value === '' || CONTROL_CHARS.test(value)) return undefined
  if (BACKSLASH_LEAD.test(value) || value.startsWith('//')) return undefined
  if (!SCHEME_PATTERN.test(value)) return value
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return undefined
  }
  return SAFE_LINK_PROTOCOLS.has(parsed.protocol) ? value : undefined
}

/** The `src` an image destination may carry, or undefined when the picture
 * must not load: the open document's own path resolver first (relative
 * figures beside the file), then http(s) URLs. */
export function safeImage(destination: string, pathImages: MarkdownPathImages | undefined): string | undefined {
  const value = destination.trim()
  if (value === '' || CONTROL_CHARS.test(value)) return undefined
  if (pathImages !== undefined) {
    const resolved = pathImages.resolve(destination)
    if (resolved !== undefined) return resolved
  }
  if (BACKSLASH_LEAD.test(value) || value.startsWith('//')) return undefined
  if (!SCHEME_PATTERN.test(value)) return undefined
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return undefined
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? value : undefined
}

/** Find the matching close for a nested bracket or parenthesis pair. */
export function findBalanced(text: string, start: number, open: string, close: string): number {
  return findBalancedWithin(text, start, open, close, undefined)
}

function findBalancedWithin(
  text: string,
  start: number,
  open: string,
  close: string,
  scan: ScanBudget | undefined,
): number {
  let depth = 1
  for (let i = start; i < text.length; i += 1) {
    if (scan !== undefined && !spendScan(scan, 1)) return -1
    const char = text[i]!
    if (char === '\\') {
      i += 1
      if (i < text.length && scan !== undefined && !spendScan(scan, 1)) return -1
      continue
    }
    if (char === open) depth += 1
    else if (char === close) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

/** The destination written between a link's brackets: `<angle>` form
 * verbatim, otherwise up to the first whitespace outside a paren pair, with
 * the five escapable punctuation characters unescaped. Control characters are
 * left for `safeLink` / `safeImage` to reject. */
export function parseDestination(raw: string): string {
  let value = raw.trim()
  let end = 0
  if (value.startsWith('<')) {
    const close = value.indexOf('>')
    if (close !== -1) {
      value = value.slice(1, close)
      return value.replace(/\\([\\()<>])/g, '$1')
    }
  }
  let depth = 0
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i]!
    if (char === '\\') {
      i += 1
      continue
    }
    if (char === '(') depth += 1
    else if (char === ')') depth = Math.max(0, depth - 1)
    else if (/\s/.test(char) && depth === 0) {
      end = i
      break
    }
    end = i + 1
  }
  value = value.slice(0, end)
  return value.replace(/\\([\\()<>])/g, '$1')
}

/** A letter or digit, the character class the underscore emphasis rules use. */
export function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char)
}

/** The index of the emphasis run that closes the one opening at `start`, or
 * -1. For `_` the closer may not sit next to a word character on the outside. */
export function emphasisClose(text: string, marker: string, start: number, underscore: boolean): number {
  return emphasisCloseWithin(text, marker, start, underscore, undefined)
}

function emphasisCloseWithin(
  text: string,
  marker: string,
  start: number,
  underscore: boolean,
  scan: ScanBudget | undefined,
): number {
  let from = start
  while (from < text.length) {
    const found = scan === undefined ? text.indexOf(marker, from) : scanIndexOf(text, marker, from, scan)
    if (found === -1) return -1
    const before = text[found - 1]
    const after = text[found + marker.length]
    if (before !== undefined && !/\s/.test(before) && (!underscore || !isWordChar(after))) return found
    from = found + marker.length
  }
  return -1
}

/** Split one table row into its trimmed cells, dropping the outer pipes. */
export function splitTableRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
}

/** Pull `[^id]: definition` lines out of a document, leaving the body behind.
 * Definitions inside a code fence are body text, not definitions. */
export function extractFootnotes(lines: readonly string[]): { lines: string[]; definitions: Map<string, string> } {
  const definitions = new Map<string, string>()
  const kept: string[] = []
  let fence: string | null = null
  for (const line of lines) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (fence !== null) {
      kept.push(line)
      const closing = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)
      if (closing !== null && closing[1]![0] === fence[0] && closing[1]!.length >= fence.length) fence = null
      continue
    }
    if (fenceMatch !== null) {
      fence = fenceMatch[1]!
      kept.push(line)
      continue
    }
    const definition = /^\[\^([^\]]+)\]:\s*(.*)$/.exec(line)
    if (definition !== null) {
      definitions.set(definition[1]!, definition[2]!)
      continue
    }
    kept.push(line)
  }
  return { lines: kept, definitions }
}

/** A GFM delimiter row: one cell per header cell, each `:?-+:?` — a single
 * `-` is a cell, so `| - |` splits a single-column table. */
function isTableDivider(line: string): boolean {
  return splitTableRow(line).every((cell) => /^:?-+:?$/.test(cell))
}

function textNode(key: string, text: string): MarkdownNode {
  return { tag: 'text', key, text }
}

function inlineNodes(text: string, context: InlineContext, keyPrefix: string, depth: number): MarkdownNode[] {
  if (depth > MAX_MD_DEPTH) return [textNode(`${keyPrefix}x`, text)]
  const nodes: MarkdownNode[] = []
  let buffer = ''
  let i = 0
  const flush = (): void => {
    if (buffer !== '') {
      nodes.push(textNode(`${keyPrefix}t${i}`, buffer))
      buffer = ''
    }
  }
  const nextKey = (): string => `${keyPrefix}${i}`

  while (i < text.length) {
    const c = text[i]!
    // A backslash directly before the line break is a hard-break marker, not
    // an escape of the newline itself.
    if (c === '\\' && i + 1 < text.length && text[i + 1] !== '\n') {
      buffer += text[i + 1]
      i += 2
      continue
    }
    if (c === '`') {
      let runEnd = i + 1
      let affordable = true
      while (runEnd < text.length && text[runEnd] === '`') {
        if (!spendScan(context.scan, 1)) {
          affordable = false
          break
        }
        runEnd += 1
      }
      if (affordable) {
        const run = text.slice(i, runEnd)
        const end = scanIndexOf(text, run, runEnd, context.scan)
        if (end !== -1) {
          flush()
          nodes.push({ tag: 'code', key: nextKey(), text: text.slice(runEnd, end).replace(/^ | $/g, '') })
          i = end + run.length
          continue
        }
      }
    }
    if (c === '[' && text[i + 1] === '^' && context.footnotes !== undefined) {
      const close = scanIndexOf(text, ']', i + 2, context.scan)
      if (close !== -1) {
        const id = text.slice(i + 2, close)
        const definition = context.footnotes.get(id)
        if (definition !== undefined) {
          flush()
          const order = context.footnoteOrder ?? []
          let number = order.indexOf(id)
          const first = number === -1
          if (first) {
            order.push(id)
            number = order.length - 1
          }
          // Only the first citation carries the id the footnote list can be
          // scrolled to; repeating it would leave duplicate ids in the DOM.
          const attrs: Record<string, string> = { href: `#gp-fn-${encodeURIComponent(id)}` }
          if (first) attrs.id = `gp-fnref-${encodeURIComponent(id)}`
          nodes.push({
            tag: 'sup',
            key: nextKey(),
            children: [{ tag: 'a', key: 'ref', attrs, children: [textNode('n', `[${number + 1}]`)] }],
          })
          i = close + 1
          continue
        }
      }
    }
    if ((c === '!' && text[i + 1] === '[') || (c === '[' && context.links)) {
      const image = c === '!'
      const bracketStart = image ? i + 1 : i
      if (text[bracketStart] === '[') {
        const closeBracket = findBalancedWithin(text, bracketStart + 1, '[', ']', context.scan)
        if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
          const closeParen = findBalancedWithin(text, closeBracket + 2, '(', ')', context.scan)
          if (closeParen !== -1) {
            const label = text.slice(bracketStart + 1, closeBracket)
            const destination = parseDestination(text.slice(closeBracket + 2, closeParen))
            flush()
            if (image) {
              const src = safeImage(destination, context.pathImages)
              nodes.push(src === undefined
                ? { tag: 'span', key: nextKey(), children: [textNode('l', label)] }
                : { tag: 'img', key: nextKey(), attrs: { src, alt: label.replace(/\\([\\[\]])/g, '$1') } })
            } else {
              const href = safeLink(destination)
              const content = inlineNodes(label, { ...context, links: false }, `${nextKey()}l`, depth + 1)
              nodes.push(href === undefined || !NAVIGABLE_LINK.test(href)
                ? { tag: 'span', key: nextKey(), children: content }
                : {
                  tag: 'a',
                  key: nextKey(),
                  attrs: { href, ...(href.startsWith('#') ? {} : { target: '_blank', rel: 'noreferrer noopener' }) },
                  children: content,
                })
            }
            i = closeParen + 1
            continue
          }
        }
      }
    }
    if (text.startsWith('**', i) || text.startsWith('__', i)) {
      const marker = text.slice(i, i + 2)
      const underscore = marker[0] === '_'
      const next = text[i + 2]
      const previous = text[i - 1]
      if (next !== undefined && !/\s/.test(next) && (!underscore || !isWordChar(previous))) {
        const end = emphasisCloseWithin(text, marker, i + 2, underscore, context.scan)
        if (end !== -1) {
          flush()
          nodes.push({
            tag: 'strong',
            key: nextKey(),
            children: inlineNodes(text.slice(i + 2, end), context, `${nextKey()}s`, depth + 1),
          })
          i = end + 2
          continue
        }
      }
    }
    if (c === '*' || c === '_') {
      const underscore = c === '_'
      const next = text[i + 1]
      const previous = text[i - 1]
      if (next !== undefined && !/\s/.test(next) && (!underscore || !isWordChar(previous))) {
        const end = emphasisCloseWithin(text, c, i + 1, underscore, context.scan)
        if (end > i + 1) {
          flush()
          nodes.push({
            tag: 'em',
            key: nextKey(),
            children: inlineNodes(text.slice(i + 1, end), context, `${nextKey()}e`, depth + 1),
          })
          i = end + 1
          continue
        }
      }
    }
    if (text.startsWith('~~', i)) {
      const end = emphasisCloseWithin(text, '~~', i + 2, false, context.scan)
      if (end !== -1) {
        flush()
        nodes.push({
          tag: 'del',
          key: nextKey(),
          children: inlineNodes(text.slice(i + 2, end), context, `${nextKey()}d`, depth + 1),
        })
        i = end + 2
        continue
      }
    }
    if (c === '<') {
      AUTOLINK_PREFIX.lastIndex = i
      if (AUTOLINK_PREFIX.test(text)) {
        const close = scanIndexOf(text, '>', i + 1, context.scan)
        if (close !== -1) {
          const autolink = AUTOLINK_BODY.exec(text.slice(i, close + 1))
          if (autolink !== null) {
            flush()
            const href = autolink[1]!
            nodes.push({
              tag: 'a',
              key: nextKey(),
              attrs: { href, ...(href.startsWith('mailto:') ? {} : { target: '_blank', rel: 'noreferrer noopener' }) },
              children: [textNode('t', href)],
            })
            i = close + 1
            continue
          }
        }
      }
    }
    if (c === '\n') {
      const trailing = (/ *$/.exec(buffer) ?? [''])[0].length
      if (buffer.endsWith('\\') || trailing >= 2) {
        // Two or more trailing spaces, or a backslash, end the line with a
        // hard break; the marker itself is not part of the text.
        buffer = buffer.endsWith('\\') ? buffer.slice(0, -1) : buffer.slice(0, buffer.length - trailing)
        flush()
        nodes.push({ tag: 'br', key: nextKey() })
      } else {
        // One trailing space (or none) belongs to the soft break, not the text.
        buffer = (trailing > 0 ? buffer.slice(0, buffer.length - trailing) : buffer) + ' '
      }
      i += 1
      continue
    }
    buffer += c
    i += 1
  }
  flush()
  return nodes
}

function renderBlocks(lines: readonly string[], context: InlineContext, keyPrefix: string, depth: number): MarkdownNode[] {
  if (depth > MAX_MD_DEPTH) {
    return [{ tag: 'p', key: `${keyPrefix}x`, children: [textNode(`${keyPrefix}xt`, lines.join('\n'))] }]
  }
  const nodes: MarkdownNode[] = []
  let i = 0
  let key = 0
  const nextKey = (): string => `${keyPrefix}${key++}`

  while (i < lines.length) {
    const line = lines[i]!
    if (line.trim() === '') { i += 1; continue }

    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence !== null) {
      const marker = fence[1]!
      const info = fence[2]!.trim()
      const language = info === '' ? undefined : info.split(/\s+/)[0]
      const end = new RegExp(`^\\s{0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`)
      const body: string[] = []
      i += 1
      while (i < lines.length && !end.test(lines[i]!)) {
        body.push(lines[i]!)
        i += 1
      }
      if (i < lines.length) i += 1
      nodes.push({
        tag: 'gp-code',
        key: nextKey(),
        text: body.join('\n'),
        ...(language === undefined ? {} : { attrs: { language } }),
      })
      continue
    }

    const heading = /^ {0,3}(#{1,6})(?:[ \t]+|$)(.*)$/.exec(line)
    if (heading !== null) {
      const level = heading[1]!.length
      const text = heading[2]!.replace(/\s+#+\s*$/, '')
      nodes.push({ tag: `h${level}`, key: nextKey(), children: inlineNodes(text, context, `${nextKey()}h`, 0) })
      i += 1
      continue
    }

    if (/^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      nodes.push({ tag: 'hr', key: nextKey() })
      i += 1
      continue
    }

    if (/^ {0,3}>/.test(line)) {
      const quote: string[] = []
      while (i < lines.length && /^ {0,3}>/.test(lines[i]!)) {
        quote.push(lines[i]!.replace(/^ {0,3}>\s?/, ''))
        i += 1
      }
      nodes.push({ tag: 'blockquote', key: nextKey(), children: renderBlocks(quote, context, `${nextKey()}q`, depth + 1) })
      continue
    }

    const listMatch = /^(\s*)([-+*]|\d+[.)])\s+(.*)$/.exec(line)
    if (listMatch !== null) {
      const baseIndent = listMatch[1]!.length
      const ordered = /\d/.test(listMatch[2]!)
      const items: string[][] = []
      while (i < lines.length) {
        const itemMatch = /^(\s*)([-+*]|\d+[.)])\s+(.*)$/.exec(lines[i]!)
        if (itemMatch === null || itemMatch[1]!.length !== baseIndent || /\d/.test(itemMatch[2]!) !== ordered) break
        const itemLines = [itemMatch[3]!]
        i += 1
        while (i < lines.length) {
          const current = lines[i]!
          if (current.trim() === '') {
            let next = i
            while (next < lines.length && lines[next]!.trim() === '') next += 1
            const following = lines[next]
            if (following === undefined) { i = next; break }
            const followingIndent = following.match(/^\s*/)![0].length
            const followingList = /^(\s*)([-+*]|\d+[.)])\s+/.exec(following)
            if (followingList !== null && followingList[1]!.length === baseIndent) {
              i = next
              break
            }
            if (followingIndent > baseIndent) {
              while (i < next) {
                itemLines.push('')
                i += 1
              }
              continue
            }
            i = next
            break
          }
          const nested = /^(\s*)([-+*]|\d+[.)])\s+(.*)$/.exec(current)
          if (nested !== null) {
            const indent = nested[1]!.length
            if (indent === baseIndent) break
            if (indent > baseIndent) {
              itemLines.push(current.slice(Math.min(baseIndent + 2, indent)))
              i += 1
              continue
            }
            break
          }
          const leading = current.match(/^\s*/)![0].length
          if (leading > baseIndent) {
            itemLines.push(current.slice(Math.min(baseIndent + 2, leading)))
            i += 1
            continue
          }
          break
        }
        items.push(itemLines)
        let next = i
        while (next < lines.length && lines[next]!.trim() === '') next += 1
        if (next > i) {
          const following = lines[next]
          const followingList = following === undefined
            ? null
            : /^(\s*)([-+*]|\d+[.)])\s+/.exec(following)
          if (followingList !== null && followingList[1]!.length === baseIndent && /\d/.test(followingList[2]!) === ordered) i = next
          else break
        }
      }
      nodes.push({
        tag: ordered ? 'ol' : 'ul',
        key: nextKey(),
        children: items.map((item, index) => ({
          tag: 'li',
          key: `${index}`,
          children: renderBlocks(item, context, `${nextKey()}li${index}`, depth + 1),
        })),
      })
      continue
    }

    const tableHeader = i + 1 < lines.length && lines[i]!.includes('|') ? splitTableRow(lines[i]!) : null
    if (tableHeader !== null && splitTableRow(lines[i + 1]!).length === tableHeader.length
      && isTableDivider(lines[i + 1]!)) {
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i]!.trim() !== '' && lines[i]!.includes('|')) {
        rows.push(splitTableRow(lines[i]!))
        i += 1
      }
      nodes.push({
        tag: 'table',
        key: nextKey(),
        children: [
          {
            tag: 'thead',
            key: 'head',
            children: [{
              tag: 'tr',
              key: 'row',
              children: tableHeader.map((cell, cellIndex) => ({
                tag: 'th',
                key: `${cellIndex}`,
                children: inlineNodes(cell, context, `${nextKey()}th${cellIndex}`, 0),
              })),
            }],
          },
          {
            tag: 'tbody',
            key: 'body',
            children: rows.map((row, rowIndex) => ({
              tag: 'tr',
              key: `${rowIndex}`,
              children: row.map((cell, cellIndex) => ({
                tag: 'td',
                key: `${cellIndex}`,
                children: inlineNodes(cell, context, `${nextKey()}td${rowIndex}-${cellIndex}`, 0),
              })),
            })),
          },
        ],
      })
      continue
    }

    // A setext underline turns the whole paragraph above it into one heading,
    // so it is recognised while the paragraph is still being collected — a
    // thematic break would swallow the underline instead.
    const paragraph: string[] = []
    let setext: number | null = null
    while (i < lines.length && lines[i]!.trim() !== '') {
      const candidate = lines[i]!
      const underline = /^ {0,3}(=+|-+)\s*$/.exec(candidate)
      if (paragraph.length > 0 && underline !== null) {
        setext = underline[1]![0] === '=' ? 1 : 2
        i += 1
        break
      }
      if (paragraph.length > 0 && (
        /^ {0,3}(`{3,}|~{3,})/.test(candidate)
        || /^ {0,3}#{1,6}(?:[ \t]+|$)/.test(candidate)
        || /^ {0,3}>/.test(candidate)
        || /^ {0,3}(?:[-+*]|\d+[.)])\s+/.test(candidate)
        || /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(candidate)
      )) break
      // The indent leaves the text, but the line's own trailing spaces stay:
      // the inline pass reads them (with the newline) as a hard break.
      paragraph.push(candidate.replace(/^[ \t]+/, ''))
      i += 1
    }
    const content = paragraph.join('\n')
    if (setext !== null) {
      const level = setext
      nodes.push({ tag: `h${level}`, key: nextKey(), children: inlineNodes(content, context, `${nextKey()}sh`, 0) })
    } else {
      nodes.push({ tag: 'p', key: nextKey(), children: inlineNodes(content, context, `${nextKey()}p`, 0) })
    }
  }
  return nodes
}

/** Parse a Markdown document into the node tree the renderer consumes. */
export function parseMarkdown(text: string, options: MarkdownParseOptions = {}): MarkdownNode[] {
  const normalized = text.replace(/\r\n?/g, '\n')
  const extracted = extractFootnotes(normalized.split('\n'))
  const order: string[] = []
  const context: InlineContext = {
    ...(options.pathImages === undefined ? {} : { pathImages: options.pathImages }),
    footnotes: extracted.definitions,
    footnoteOrder: order,
    links: true,
    scan: { remaining: normalized.length * SCAN_BUDGET_FACTOR + SCAN_BUDGET_BASE },
  }
  const blocks = renderBlocks(extracted.lines, context, 'b', 0)
  if (order.length > 0) {
    // Definition bodies render with footnote references off: the list below is
    // built from the citations the body pass collected, so a reference from
    // inside a definition would link to a row that never mounts.
    const definitionContext: InlineContext = { ...context, footnotes: undefined }
    const notes = order.map((id) => ({
      tag: 'li',
      key: id,
      attrs: { id: `gp-fn-${encodeURIComponent(id)}` },
      children: inlineNodes(extracted.definitions.get(id) ?? '', definitionContext, `fn-${id}-`, 0),
    }))
    blocks.push({ tag: 'gp-footnotes', key: 'footnotes', children: notes })
  }
  return blocks
}
