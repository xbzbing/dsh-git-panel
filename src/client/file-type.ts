/**
 * Coarse file-type classification for the file-tree and properties icons.
 * Pure data and rules only: no React, no DOM, so `node --test` reaches it
 * through the testkit barrel.
 */

/** Presentation categories with distinct glyphs. Folders are handled by kind in the component. */
export type FileCategory =
  | 'code'
  | 'excel'
  | 'html'
  | 'image'
  | 'markdown'
  | 'other'
  | 'pdf'
  | 'ppt'
  | 'video'
  | 'word'

// Maps, not objects: a basename or extension equal to an `Object.prototype`
// key (`constructor`, `__proto__`, `toString`) must miss and fall back to
// `other` instead of resolving an inherited member.
const NAME_TYPES: ReadonlyMap<string, FileCategory> = new Map([
  // Markdown conventions without an extension.
  ['changelog', 'markdown'],
  ['contributing', 'markdown'],
  ['readme', 'markdown'],
  // Code/configuration filenames that do not carry a code extension.
  ['.bash_profile', 'code'],
  ['.bashrc', 'code'],
  ['.env', 'code'],
  ['.gitattributes', 'code'],
  ['.gitconfig', 'code'],
  ['.gitignore', 'code'],
  ['.gitmodules', 'code'],
  ['.mailmap', 'code'],
  ['.profile', 'code'],
  ['.zprofile', 'code'],
  ['.zshrc', 'code'],
  ['bsdmakefile', 'code'],
  ['cmakelists.txt', 'code'],
  ['commit_editmsg', 'code'],
  ['compose.yaml', 'code'],
  ['compose.yml', 'code'],
  ['docker-compose.yaml', 'code'],
  ['docker-compose.yml', 'code'],
  ['dockerfile', 'code'],
  ['gemfile', 'code'],
  ['gnumakefile', 'code'],
  ['guardfile', 'code'],
  ['makefile', 'code'],
  ['npm-shrinkwrap.json', 'code'],
  ['package-lock.json', 'code'],
  ['package.json', 'code'],
  ['podfile', 'code'],
  ['rakefile', 'code'],
])

const NAME_PREFIX_TYPES: ReadonlyArray<readonly [string, FileCategory]> = [
  ['dockerfile.', 'code'],
  ['.env.', 'code'],
]

const EXTENSION_TYPES: ReadonlyMap<string, FileCategory> = new Map([
  // Code and configuration.
  ['astro', 'code'],
  ['bash', 'code'],
  ['bat', 'code'],
  ['c', 'code'],
  ['c++', 'code'],
  ['cc', 'code'],
  ['cfg', 'code'],
  ['cjs', 'code'],
  ['clj', 'code'],
  ['cljc', 'code'],
  ['cljs', 'code'],
  ['cmake', 'code'],
  ['cmd', 'code'],
  ['cpp', 'code'],
  ['cs', 'code'],
  ['csh', 'code'],
  ['css', 'code'],
  ['csx', 'code'],
  ['cts', 'code'],
  ['cxx', 'code'],
  ['dart', 'code'],
  ['dockerfile', 'code'],
  ['dtd', 'code'],
  ['edn', 'code'],
  ['env', 'code'],
  ['erl', 'code'],
  ['es6', 'code'],
  ['escript', 'code'],
  ['ex', 'code'],
  ['exs', 'code'],
  ['fish', 'code'],
  ['gemspec', 'code'],
  ['go', 'code'],
  ['gql', 'code'],
  ['graphql', 'code'],
  ['h', 'code'],
  ['h++', 'code'],
  ['hh', 'code'],
  ['hpp', 'code'],
  ['hrl', 'code'],
  ['hs', 'code'],
  ['hxx', 'code'],
  ['ini', 'code'],
  ['ipp', 'code'],
  ['java', 'code'],
  ['js', 'code'],
  ['json', 'code'],
  ['json5', 'code'],
  ['jsonc', 'code'],
  ['jsx', 'code'],
  ['ksh', 'code'],
  ['kt', 'code'],
  ['kts', 'code'],
  ['less', 'code'],
  ['lhs', 'code'],
  ['lua', 'code'],
  ['m', 'code'],
  ['mak', 'code'],
  ['mjs', 'code'],
  ['mk', 'code'],
  ['mm', 'code'],
  ['mts', 'code'],
  ['node', 'code'],
  ['pch', 'code'],
  ['php', 'code'],
  ['php3', 'code'],
  ['php4', 'code'],
  ['php5', 'code'],
  ['phps', 'code'],
  ['phtml', 'code'],
  ['pl', 'code'],
  ['plist', 'code'],
  ['pm', 'code'],
  ['pod', 'code'],
  ['proto', 'code'],
  ['ps1', 'code'],
  ['psd1', 'code'],
  ['psm1', 'code'],
  ['py', 'code'],
  ['pyi', 'code'],
  ['pyw', 'code'],
  ['pyx', 'code'],
  ['r', 'code'],
  ['rake', 'code'],
  ['rb', 'code'],
  ['rmd', 'code'],
  ['rs', 'code'],
  ['sass', 'code'],
  ['sc', 'code'],
  ['scala', 'code'],
  ['scss', 'code'],
  ['sh', 'code'],
  ['sol', 'code'],
  ['sql', 'code'],
  ['svelte', 'code'],
  ['swift', 'code'],
  ['t', 'code'],
  ['tcsh', 'code'],
  ['toml', 'code'],
  ['tpp', 'code'],
  ['ts', 'code'],
  ['tsx', 'code'],
  ['vue', 'code'],
  ['wasm', 'code'],
  ['wast', 'code'],
  ['wat', 'code'],
  ['xml', 'code'],
  ['xsd', 'code'],
  ['xsl', 'code'],
  ['xslt', 'code'],
  ['yaml', 'code'],
  ['yml', 'code'],
  ['zig', 'code'],
  ['zsh', 'code'],
  // Office and media.
  ['avi', 'video'],
  ['avif', 'image'],
  ['bmp', 'image'],
  ['csv', 'excel'],
  ['doc', 'word'],
  ['docx', 'word'],
  ['fods', 'excel'],
  ['gif', 'image'],
  ['heic', 'image'],
  ['heif', 'image'],
  ['htm', 'html'],
  ['html', 'html'],
  ['ico', 'image'],
  ['jpeg', 'image'],
  ['jpg', 'image'],
  ['key', 'ppt'],
  ['m4v', 'video'],
  ['markdown', 'markdown'],
  ['md', 'markdown'],
  ['mdx', 'markdown'],
  ['mpeg', 'video'],
  ['mpg', 'video'],
  ['mp4', 'video'],
  ['mov', 'video'],
  ['mkv', 'video'],
  ['numbers', 'excel'],
  ['odt', 'word'],
  ['ods', 'excel'],
  ['ots', 'excel'],
  ['pages', 'word'],
  ['pdf', 'pdf'],
  ['png', 'image'],
  ['ppt', 'ppt'],
  ['pptx', 'ppt'],
  ['rtf', 'word'],
  ['svg', 'image'],
  ['tif', 'image'],
  ['tiff', 'image'],
  ['tsv', 'excel'],
  ['webm', 'video'],
  ['webp', 'image'],
  ['xls', 'excel'],
  ['xlsb', 'excel'],
  ['xlsm', 'excel'],
  ['xlsx', 'excel'],
  ['xlt', 'excel'],
  ['xltm', 'excel'],
  ['xltx', 'excel'],
])

function basename(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
}

/**
 * Classify a file path or name for file-tree and properties presentation.
 * Matching is case-insensitive on the basename; unknown names fall back to
 * `other`. A leading dot belongs to the final suffix, so `.env` and
 * `.gitignore` are resolved by their dotfile name while `name.` has no
 * extension.
 */
export function classifyFileType(path: string): FileCategory {
  const name = basename(path).toLowerCase()
  const exact = NAME_TYPES.get(name)
  if (exact !== undefined) return exact
  for (const [prefix, category] of NAME_PREFIX_TYPES) {
    if (name.startsWith(prefix)) return category
  }
  const dot = name.lastIndexOf('.')
  const extension = dot < 0 ? '' : name.slice(dot + 1)
  return EXTENSION_TYPES.get(extension) ?? 'other'
}
