/**
 * File-type classifier: extension/name coverage for the tree and properties
 * glyphs (mirrors the platform primitive's coarse categories).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyFileType } from '../../lib/testkit.mjs'

test('maps common code and configuration extensions to code', () => {
  for (const name of [
    'index.ts', 'App.tsx', 'main.js', 'view.jsx', 'esm.mjs', 'cjs.cjs', 'data.json',
    'style.css', 'theme.scss', 'vars.less', 'app.py', 'main.go', 'lib.rs', 'Main.java',
    'Screen.kt', 'main.c', 'lib.cpp', 'head.h', 'Program.cs', 'config.rb', 'index.php',
    'deploy.sh', 'ci.yml', 'app.yaml', 'Cargo.toml', 'pom.xml', 'schema.sql',
    'App.vue', 'Page.svelte', 'Dockerfile', 'Makefile', 'package.json',
  ]) {
    assert.equal(classifyFileType(name), 'code', name)
  }
})

test('maps office, media, web and document extensions', () => {
  const cases = {
    'notes.md': 'markdown',
    'page.mdx': 'markdown',
    'README.md': 'markdown',
    'index.html': 'html',
    'legacy.htm': 'html',
    'photo.png': 'image',
    'logo.svg': 'image',
    'icon.webp': 'image',
    'scan.heic': 'image',
    'paper.pdf': 'pdf',
    'report.docx': 'word',
    'letter.rtf': 'word',
    'booklet.pages': 'word',
    'budget.xlsx': 'excel',
    'export.csv': 'excel',
    'sheet.numbers': 'excel',
    'deck.pptx': 'ppt',
    'slides.key': 'ppt',
    'clip.mp4': 'video',
    'movie.mov': 'video',
    'short.webm': 'video',
  }
  for (const [name, expected] of Object.entries(cases)) {
    assert.equal(classifyFileType(name), expected, name)
  }
})

test('matches extensions case-insensitively', () => {
  assert.equal(classifyFileType('SRC/INDEX.TS'), 'code')
  assert.equal(classifyFileType('Photo.PNG'), 'image')
  assert.equal(classifyFileType('Report.PDF'), 'pdf')
  assert.equal(classifyFileType('Notes.MD'), 'markdown')
  assert.equal(classifyFileType('Page.HTML'), 'html')
  assert.equal(classifyFileType('Deck.PPTX'), 'ppt')
  assert.equal(classifyFileType('Sheet.XLSX'), 'excel')
  assert.equal(classifyFileType('Doc.DOCX'), 'word')
  assert.equal(classifyFileType('Clip.MP4'), 'video')
  assert.equal(classifyFileType('README'), 'markdown')
})

test('handles Windows and mixed path separators using the basename', () => {
  assert.equal(classifyFileType('C:\\repo\\src\\index.ts'), 'code')
  assert.equal(classifyFileType('C:\\repo\\diagram.png'), 'image')
  assert.equal(classifyFileType('C:\\repo\\README'), 'markdown')
  assert.equal(classifyFileType('C:\\repo\\notes.md'), 'markdown')
  assert.equal(classifyFileType('C:/repo\\src\\app.tsx'), 'code')
  assert.equal(classifyFileType('folder.ts/readme'), 'markdown')
  assert.equal(classifyFileType('folder.png/file.unknown'), 'other')
})

test('readme/changelog/contributing without extension are markdown', () => {
  assert.equal(classifyFileType('readme'), 'markdown')
  assert.equal(classifyFileType('docs/Changelog'), 'markdown')
  assert.equal(classifyFileType('C:\\repo\\CONTRIBUTING'), 'markdown')
  assert.equal(classifyFileType('readme.md'), 'markdown')
})

test('dotfiles follow the code/other mapping', () => {
  assert.equal(classifyFileType('.gitignore'), 'code')
  assert.equal(classifyFileType('.env'), 'code')
  assert.equal(classifyFileType('.env.local'), 'code')
  assert.equal(classifyFileType('.bashrc'), 'code')
  assert.equal(classifyFileType('repo/.gitattributes'), 'code')
  assert.equal(classifyFileType('.unknown'), 'other')
  assert.equal(classifyFileType('.'), 'other')
})

test('unknown, missing and extensionless files fall back to other', () => {
  assert.equal(classifyFileType('archive.bin'), 'other')
  assert.equal(classifyFileType('LICENSE'), 'other')
  assert.equal(classifyFileType('notes'), 'other')
  assert.equal(classifyFileType('file.'), 'other')
  assert.equal(classifyFileType('src/'), 'other')
  assert.equal(classifyFileType(''), 'other')
})

test('prototype keys never resolve as categories', () => {
  for (const name of [
    'constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty',
    'src/constructor', 'file.constructor', 'file.__proto__', 'file.toString',
    'C:\\repo\\__proto__',
  ]) {
    assert.equal(classifyFileType(name), 'other', name)
  }
})
