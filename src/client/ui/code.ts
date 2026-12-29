import { useCallback } from 'react'
import type { CSSProperties } from 'react'

export interface HighlightSpan {
  text: string
  style: CSSProperties
}

export type CodeHighlighter = (code: string) => HighlightSpan[][] | undefined

const LANGUAGE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  typescript: ['ts', 'tsx', 'mts', 'cts'],
  javascript: ['js', 'jsx', 'mjs', 'cjs'],
  shellscript: ['sh', 'bash', 'zsh'],
  fish: ['fish'],
  json: ['json', 'jsonc', 'jsonl', 'ndjson', 'ipynb'],
  csv: ['csv'],
  python: ['py', 'pyw', 'pyi'],
  ruby: ['rb', 'rake', 'gemspec'],
  go: ['go'],
  rust: ['rs'],
  java: ['java'],
  c: ['c', 'h'],
  cpp: ['cc', 'cpp', 'cxx', 'hh', 'hpp', 'hxx'],
  csharp: ['cs'],
  kotlin: ['kt', 'kts'],
  swift: ['swift'],
  php: ['php'],
  yaml: ['yaml', 'yml'],
  toml: ['toml'],
  ini: ['ini', 'conf', 'cfg', 'properties'],
  dotenv: ['env'],
  log: ['log'],
  diff: ['diff', 'patch'],
  http: ['http'],
  markdown: ['md', 'markdown'],
  mdx: ['mdx'],
  rst: ['rst'],
  latex: ['tex', 'sty', 'cls'],
  bibtex: ['bib'],
  asciidoc: ['adoc'],
  html: ['html', 'htm', 'xhtml'],
  css: ['css'],
  scss: ['scss'],
  less: ['less'],
  sql: ['sql'],
  xml: ['xml', 'xsd', 'xsl', 'xslt', 'plist', 'svg'],
  lua: ['lua'],
  bat: ['bat', 'cmd'],
  powershell: ['ps1', 'psm1', 'psd1'],
  r: ['r'],
  julia: ['jl'],
  dart: ['dart'],
  scala: ['scala'],
  clojure: ['clj', 'cljs', 'edn'],
  erlang: ['erl', 'hrl'],
  elixir: ['ex', 'exs'],
  haskell: ['hs'],
  fsharp: ['fs', 'fsi', 'fsx'],
  vb: ['vb'],
  perl: ['pl', 'pm'],
  verilog: ['v'],
  'system-verilog': ['sv', 'svh'],
  graphql: ['graphql', 'gql'],
  proto: ['proto'],
  hcl: ['tf', 'tfvars', 'hcl'],
  nix: ['nix'],
  vue: ['vue'],
  svelte: ['svelte'],
  make: ['makefile', 'mk'],
  cmake: ['cmake'],
  groovy: ['gradle', 'groovy'],
}

const LANGUAGES = new Map(Object.entries(LANGUAGE_EXTENSIONS)
  .flatMap(([language, extensions]) => extensions.map((extension) => [extension, language] as const)))

function extensionForPath(path: string): string | undefined {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const base = path.slice(slash + 1)
  const dot = base.lastIndexOf('.')
  return dot < 0 ? undefined : base.slice(dot + 1).toLowerCase()
}

export function languageForPath(path: string): string | undefined {
  const extension = extensionForPath(path)
  return extension === undefined ? undefined : LANGUAGES.get(extension)
}

/** Map a fenced-code info string (`ts`, `tsx`, `bash`) to a language id. */
export function languageForFence(tag: string | undefined): string | undefined {
  if (tag === undefined) return undefined
  const normalized = tag.trim().toLowerCase()
  if (normalized === '') return undefined
  if (normalized === 'shell') return 'shellscript'
  if (normalized === 'py') return 'python'
  if (normalized === 'js') return 'javascript'
  if (normalized === 'ts') return 'typescript'
  return LANGUAGES.get(normalized) ?? (Object.hasOwn(LANGUAGE_EXTENSIONS, normalized) ? normalized : undefined)
}

const BASE_KEYWORDS = new Set([
  'abstract', 'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'from', 'function', 'get', 'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'let',
  'new', 'null', 'of', 'package', 'private', 'protected', 'public', 'return', 'set', 'static',
  'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void',
  'while', 'with', 'yield', 'def', 'elif', 'except', 'lambda', 'nonlocal', 'pass', 'raise',
  'global', 'assert', 'del', 'and', 'or', 'not', 'is', 'None', 'True', 'False', 'match',
  'func', 'go', 'defer', 'chan', 'map', 'range', 'select', 'struct', 'type', 'fn', 'impl',
  'mod', 'pub', 'use', 'crate', 'trait', 'where', 'self', 'mut', 'ref', 'move', 'unsafe',
  'int', 'float', 'double', 'char', 'bool', 'boolean', 'byte', 'short', 'long', 'final',
  'native', 'synchronized', 'throws', 'val', 'when', 'object', 'open', 'override', 'data',
  'sealed', 'fun', 'is', 'where', 'namespace', 'using', 'readonly', 'record', 'with',
])

const LINE_COMMENT: Readonly<Record<string, string>> = {
  typescript: '//', javascript: '//', json: '//', java: '//', c: '//', cpp: '//', csharp: '//',
  kotlin: '//', swift: '//', go: '//', rust: '//', php: '//', scss: '//', less: '//',
  dart: '//', scala: '//', groovy: '//', verilog: '//', 'system-verilog': '//', proto: '//',
  shellscript: '#', fish: '#', python: '#', ruby: '#', yaml: '#', toml: '#', ini: '#',
  dotenv: '#', make: '#', perl: '#', powershell: '#', r: '#', julia: '#', hcl: '#', nix: '#',
  graphql: '#', elixir: '#', mysql: '--', sql: '--', lua: '--', haskell: '--',
  latex: '%', bibtex: '%',
}

const HTML_COMMENT_LANGUAGES = new Set(['html', 'xml', 'vue', 'svelte', 'markdown', 'mdx'])

const BLOCK_COMMENT = new Set([
  'typescript', 'javascript', 'css', 'scss', 'less', 'java', 'c', 'cpp', 'csharp', 'kotlin',
  'swift', 'go', 'rust', 'php', 'sql', 'graphql', 'proto', 'vue', 'svelte', 'dart', 'scala',
])

const STYLE = {
  keyword: 'var(--shiki-token-keyword)',
  string: 'var(--shiki-token-string)',
  comment: 'var(--shiki-token-comment)',
  constant: 'var(--shiki-token-constant)',
  function: 'var(--shiki-token-function)',
  parameter: 'var(--shiki-token-parameter)',
  punctuation: 'var(--shiki-token-punctuation)',
  plain: undefined,
} as const

function styleFor(color: string | undefined): CSSProperties {
  return color === undefined ? {} : { color }
}

function isWordStart(c: string): boolean {
  return /[A-Za-z_$]/.test(c)
}

function isWordPart(c: string): boolean {
  return /[A-Za-z0-9_$-]/.test(c)
}

function tokenizeLine(line: string, language: string, state: { block: boolean; html: boolean }): HighlightSpan[] {
  const spans: HighlightSpan[] = []
  const push = (text: string, color: string | undefined): void => {
    if (text === '') return
    const last = spans[spans.length - 1]
    if (last !== undefined && last.style.color === color) last.text += text
    else spans.push({ text, style: styleFor(color) })
  }
  const lineComment = LINE_COMMENT[language]
  const hasBlock = BLOCK_COMMENT.has(language)
  const quotes = language === 'json' ? '"' : '\'"`'
  let i = 0
  while (i < line.length) {
    if (state.html) {
      const close = line.indexOf('-->', i)
      if (close === -1) {
        push(line.slice(i), STYLE.comment)
        return spans
      }
      push(line.slice(i, close + 3), STYLE.comment)
      i = close + 3
      state.html = false
      continue
    }
    if (HTML_COMMENT_LANGUAGES.has(language) && line.startsWith('<!--', i)) {
      const close = line.indexOf('-->', i + 4)
      if (close === -1) {
        push(line.slice(i), STYLE.comment)
        state.html = true
        return spans
      }
      push(line.slice(i, close + 3), STYLE.comment)
      i = close + 3
      continue
    }
    if (state.block) {
      const close = line.indexOf('*/', i)
      if (close === -1) { push(line.slice(i), STYLE.comment); return spans }
      push(line.slice(i, close + 2), STYLE.comment)
      i = close + 2
      state.block = false
      continue
    }
    if (hasBlock && line.startsWith('/*', i)) {
      const close = line.indexOf('*/', i + 2)
      if (close === -1) { push(line.slice(i), STYLE.comment); state.block = true; return spans }
      push(line.slice(i, close + 2), STYLE.comment)
      i = close + 2
      continue
    }
    if (lineComment !== undefined && line.startsWith(lineComment, i)) {
      push(line.slice(i), STYLE.comment)
      return spans
    }
    const c = line[i]!
    if (quotes.includes(c)) {
      let j = i + 1
      while (j < line.length) {
        if (line[j] === '\\') { j += 2; continue }
        if (line[j] === c) { j += 1; break }
        j += 1
      }
      push(line.slice(i, j), STYLE.string)
      i = j
      continue
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1
      while (j < line.length && /[0-9a-fA-FxX._]/.test(line[j]!)) j += 1
      push(line.slice(i, j), STYLE.constant)
      i = j
      continue
    }
    if (isWordStart(c)) {
      let j = i + 1
      while (j < line.length && isWordPart(line[j]!)) j += 1
      const word = line.slice(i, j)
      const prev = line.slice(0, i).trimEnd()
      const next = line.slice(j).trimStart()
      const color = BASE_KEYWORDS.has(word)
        ? STYLE.keyword
        : next.startsWith('(') && !prev.endsWith('.')
          ? STYLE.function
          : prev.endsWith('.') ? STYLE.function : undefined
      push(word, color)
      i = j
      continue
    }
    if (/\s/.test(c)) {
      let j = i + 1
      while (j < line.length && /\s/.test(line[j]!)) j += 1
      push(line.slice(i, j), STYLE.plain)
      i = j
      continue
    }
    push(c, STYLE.punctuation)
    i += 1
  }
  return spans.length === 0 ? [{ text: '', style: {} }] : spans
}

export function highlightCode(code: string, language: string): HighlightSpan[][] | undefined {
  if (language === '') return undefined
  const lines = code.split('\n')
  const state = { block: false, html: false }
  return lines.map((line) => tokenizeLine(line, language, state))
}

/** Reactive highlighter contract: the returned function is stable per language. */
export function useCodeHighlighter(language: string | undefined): CodeHighlighter {
  return useCallback((code: string): HighlightSpan[][] | undefined => {
    if (language === undefined) return undefined
    return highlightCode(code, language)
  }, [language])
}
