import { createElement as h, useEffect, useMemo, useState } from 'react'
import type { JSX, ReactNode } from 'react'
import { languageForFence, useCodeHighlighter } from './code.js'
import { writeClipboard } from './clipboard.js'
import { memoizeHighlighter } from '../highlight-cache.js'
import { parseMarkdown } from '../markdown-text.js'
import type { MarkdownNode, MarkdownPathImages } from '../markdown-text.js'

export interface MarkdownCodeLabels {
  copyLabel: string
  copiedLabel: string
}

export interface MarkdownLabels {
  code: MarkdownCodeLabels
  footnotes: string
}

interface MarkdownProps {
  text: string
  labels: MarkdownLabels
  pathImages?: MarkdownPathImages
}

function MarkdownCodeBlock({ code, language, labels }: { code: string; language: string | undefined; labels: MarkdownCodeLabels }): JSX.Element {
  const hl = useCodeHighlighter(languageForFence(language))
  // The fence re-renders whenever an ancestor does, and tokenizing the same
  // body twice is the expensive part; the cache is bound to this language's
  // highlighter, so a grammar switch cannot reuse stale spans.
  const highlight = useMemo(() => memoizeHighlighter(hl), [hl])
  const highlighted = useMemo(() => highlight(code), [highlight, code])
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => { setCopied(false) }, 1200)
    return () => { clearTimeout(timer) }
  }, [copied])

  const content = highlighted === undefined
    ? code
    : highlighted.map((line, index) => h('span', { key: index }, [
      ...line.map((span, part) => h('span', { key: part, style: span.style }, span.text)),
      index === highlighted.length - 1 ? null : '\n',
    ]))

  return h('div', { className: 'gp-md-code' }, [
    h('pre', { key: 'pre' }, h('code', null, content)),
    h('button', {
      key: 'copy',
      type: 'button',
      className: 'gp-md-code__copy',
      onClick: () => {
        void writeClipboard(code).then((ok) => { if (ok) setCopied(true) })
      },
    }, copied ? labels.copiedLabel : labels.copyLabel),
  ])
}

/** One parsed node as React elements. Leaf text stays a bare string (React
 * needs no key for strings in an array), everything else keeps the key the
 * parser minted for it. */
function renderNode(node: MarkdownNode, labels: MarkdownLabels): ReactNode {
  switch (node.tag) {
    case 'text':
      return node.text ?? ''
    case 'gp-code':
      return h(MarkdownCodeBlock, {
        key: node.key,
        code: node.text ?? '',
        language: node.attrs?.language,
        labels: labels.code,
      })
    case 'gp-footnotes':
      return h('section', { key: node.key, className: 'gp-md-footnotes' }, [
        h('h2', { key: 'title' }, labels.footnotes),
        h('ol', { key: 'list' }, (node.children ?? []).map((child) => renderNode(child, labels))),
      ])
    default:
      return h(node.tag, { key: node.key, ...(node.attrs ?? {}) },
        node.children === undefined
          ? node.text
          : node.children.map((child) => renderNode(child, labels)))
  }
}

export function MarkdownText({ text, labels, pathImages }: MarkdownProps): JSX.Element {
  const rendered = useMemo(
    () => parseMarkdown(text, pathImages === undefined ? {} : { pathImages }),
    [text, pathImages],
  )
  return h('div', {
    className: 'gp-markdown',
    'data-markdown-rendered': '',
  }, rendered.map((node) => renderNode(node, labels)))
}
