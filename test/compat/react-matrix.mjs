/** Run the same suites in isolated snapshots; never overwrite another lane's fixtures. */
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import ts from 'typescript'
import { setup } from '../e2e/setup.mjs'

const DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(DIR, '../..')
const [mode = 'all', lane = 'both'] = process.argv.slice(2)
if (!['all', 'e2e', 'dev', 'hooks', 'typecheck'].includes(mode) || !['both', '18', '19'].includes(lane)) {
  throw new Error('usage: react-matrix.mjs [all|e2e|dev|hooks|typecheck] [both|18|19]')
}
if (mode === 'dev') {
  process.env.E2E_REACT_MODE = 'development'
  process.env.E2E_RUNNERS = 'react-runtime,image-load,commit-split,commit-preview,pill-follow,files-edit,find-scroll'
}

function run(args, env = process.env) {
  const child = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit', env })
  if (child.error) throw child.error
  if (child.status !== 0) throw new Error(`React lane command failed: ${args.join(' ')} (${child.status ?? child.signal})`)
}

function typecheck(reactDir, major) {
  const require = createRequire(resolve(reactDir, 'package.json'))
  const config = ts.readConfigFile(resolve(ROOT, 'tsconfig.json'), ts.sys.readFile)
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'))
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT)
  const typesRoot = dirname(dirname(require.resolve('@types/react/package.json')))
  const nodeTypesRoot = dirname(dirname(createRequire(import.meta.url).resolve('@types/node/package.json')))
  parsed.options.typeRoots = [typesRoot, nodeTypesRoot]
  parsed.options.paths = {
    ...parsed.options.paths,
    react: [resolve(typesRoot, 'react/index.d.ts')],
    'react/*': [resolve(typesRoot, 'react/*')],
    'react-dom': [resolve(typesRoot, 'react-dom/index.d.ts')],
    'react-dom/*': [resolve(typesRoot, 'react-dom/*')],
  }
  const program = ts.createProgram(parsed.fileNames, parsed.options)
  const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)]
  if (diagnostics.length) {
    console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCanonicalFileName: (name) => name, getCurrentDirectory: () => ROOT, getNewLine: () => '\n',
    }))
    throw new Error(`React ${major} typecheck failed`)
  }
  const loadedReact = program.getSourceFiles().map((file) => file.fileName.replaceAll('\\', '/'))
    .filter((name) => name.endsWith('/@types/react/index.d.ts'))
  if (loadedReact.length !== 1 || loadedReact[0] !== resolve(typesRoot, 'react/index.d.ts').replaceAll('\\', '/')) {
    throw new Error('typecheck did not load exactly the selected React declarations')
  }
  console.log(`React ${major} typecheck PASS (@types/react ${require('@types/react/package.json').version})`)
}

let failed = false
for (const major of lane === 'both' ? ['18', '19'] : [lane]) {
  const reactDir = major === '19' ? resolve(DIR, 'react19') : ROOT
  const require = createRequire(resolve(reactDir, 'package.json'))
  const manifest = JSON.parse(readFileSync(resolve(reactDir, 'package.json'), 'utf8'))
  const pins = major === '19' ? manifest.dependencies : manifest.devDependencies
  for (const name of ['react', 'react-dom', '@types/react', '@types/react-dom']) {
    if (require(`${name}/package.json`).version !== pins[name]) {
      throw new Error(`React ${major}: ${name} does not match its manifest pin; install the isolated lane dependencies`)
    }
  }
  const version = require('react/package.json').version
  if (!version.startsWith(major + '.') || require('react-dom/package.json').version !== version) {
    throw new Error(`React ${major} lane resolved mismatched runtime ${version}; install the pinned lane dependencies`)
  }
  let fixture
  try {
    if (mode === 'all' || mode === 'typecheck') typecheck(reactDir, major)
    if (mode === 'typecheck') continue
    fixture = mkdtempSync(resolve(major === '19' ? reactDir : DIR, `.fixtures-react${major}-`))
    // Keep the runners' existing ../../lib imports and relative helper paths.
    cpSync(resolve(ROOT, 'lib'), resolve(fixture, 'lib'), { recursive: true })
    cpSync(resolve(ROOT, 'test/e2e'), resolve(fixture, 'test/e2e'), { recursive: true })
    cpSync(resolve(ROOT, 'test/unit'), resolve(fixture, 'test/unit'), { recursive: true })
    if (mode === 'all' || mode === 'hooks') {
      const hooks = readdirSync(resolve(ROOT, 'test/unit')).filter((name) =>
        name.endsWith('.test.mjs') && readFileSync(resolve(ROOT, 'test/unit', name), 'utf8').includes("from './_hook-harness.mjs'"))
      run(['--test', ...hooks.map((name) => resolve(fixture, 'test/unit', name))])
    }
    if (mode === 'all' || mode === 'e2e' || mode === 'dev') {
      await setup({ dir: resolve(fixture, 'test/e2e'), libDir: resolve(fixture, 'lib'), reactDir })
      run([resolve(fixture, 'test/e2e/all.mjs')], { ...process.env, E2E_REACT_VERSION: version })
    }
  } catch (error) {
    console.error(`React ${major}: ${error.message}`)
    failed = true
  } finally {
    // mkdtemp minted this exact absolute directory; never delete a supplied path.
    if (fixture) rmSync(fixture, { recursive: true, force: true })
  }
}
if (failed) process.exitCode = 1
