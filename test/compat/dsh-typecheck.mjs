/** Compile the plugin with each pinned target's actual platform declarations, not the legacy peers. */
import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { dshWebLanes } from './dsh-lanes.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
// A declaration file the self-test injects into the program does not exist on
// disk; `realpathSync` would throw for it, so fall back to the normalized path
// (which the injected files are built from anyway).
const canonical = (name) => {
  try {
    return realpathSync.native(name).replaceAll('\\', '/')
  } catch {
    return name.replaceAll('\\', '/')
  }
}
const config = ts.readConfigFile(resolve(ROOT, 'tsconfig.json'), ts.sys.readFile)
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'))
const args = process.argv.slice(2)
assert.ok(args.every((arg) => arg === '--self-test'), 'usage: dsh-typecheck.mjs [--self-test]')

const HOST_PACKAGES = ['dsh-subprocess', 'dsh-llm', 'dsh-typert-protocol', 'cordis', 'schemastery']
/** Harness Client packages: the only `@deepseek-ai/*` a file outside `src/client`
 * may never mention. The client half is stricter — see `banFor`. */
const HARNESS_CLIENT_RE = /^@deepseek-ai\/(?:dsh-client-|dsh-experimental-client-ui-|dsh-experimental-client-)/
const SRC_ROOT = canonical(resolve(ROOT, 'src')) + '/'
const CLIENT_ROOT = `${SRC_ROOT}client/`
/** Issue prefixes the self-test pins; both must stay readable in gate output. */
const HARNESS_BAN = 'forbidden Harness Client package import'
const CLIENT_BAN = 'forbidden @deepseek-ai module import in client source'
/** Package the self-test writes into a real client source file. */
const SELF_TEST_PACKAGE = '@deepseek-ai/dsh-client-ui-primitives'

/**
 * AGENTS.md's package rule in one place: the client half may not module-import
 * any `@deepseek-ai/*` package (host-provided or not, type-only or not), while
 * the host/shared halves keep their own `@deepseek-ai/*` contract imports and
 * only lose the Harness Client packages.
 * @returns the issue prefix for a banned bare specifier, or '' when allowed.
 */
function banFor(specifier, isClient) {
  if (isClient) return specifier.startsWith('@deepseek-ai/') ? CLIENT_BAN : ''
  return HARNESS_CLIENT_RE.test(specifier) ? HARNESS_BAN : ''
}

/**
 * Every banned bare specifier one file mentions, in source order: static
 * `import` / `export … from`, `require(…)`, dynamic `import(…)` and
 * `import x = require(…)`, at any nesting depth — a namespace or function body
 * hides the last two from a statement-only scan, and a `.d.ts` hiding behind
 * `skipLibCheck` produces no diagnostic at all.
 * @returns the banned specifiers, deduplicated by first occurrence.
 */
function bannedSpecifiers(source, isClient) {
  const banned = []
  const note = (name) => {
    if (banFor(name, isClient) && !banned.includes(name)) banned.push(name)
  }
  const visit = (node) => {
    if (ts.isImportEqualsDeclaration(node)) {
      const reference = node.moduleReference
      if (ts.isExternalModuleReference(reference) && reference.expression !== undefined
        && ts.isStringLiteralLike(reference.expression)) {
        note(reference.expression.text)
      }
    }
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier !== undefined && ts.isStringLiteralLike(node.moduleSpecifier)) {
      note(node.moduleSpecifier.text)
    }
    if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const expression = node.expression
      const isRequire = ts.isIdentifier(expression) && expression.text === 'require'
      const isDynamicImport = expression.kind === ts.SyntaxKind.ImportKeyword
      const first = node.arguments[0]
      if ((isRequire || isDynamicImport) && first !== undefined && ts.isStringLiteralLike(first)) note(first.text)
    }
    node.forEachChild(visit)
  }
  source.forEachChild(visit)
  return banned
}

/** One real-source mutation per ban branch of the scanner. */
const SELF_TEST_STATEMENTS = [
  ['static import', `import { StateDot } from '${SELF_TEST_PACKAGE}'`],
  ['export * from', `export * from '${SELF_TEST_PACKAGE}'`],
  ['require(…)', `export const typeGateProbeRequire = require('${SELF_TEST_PACKAGE}')`],
  ['dynamic import(…)', `void import('${SELF_TEST_PACKAGE}')`],
  ['import … = require(…)', `import typeGateProbeImportEquals = require('${SELF_TEST_PACKAGE}')`],
]

function checkLane({ name, version }, runSelfTest) {
  const targetDir = resolve(ROOT, 'test/compat', `dsh-${name}`)
  const targetModules = resolve(targetDir, 'node_modules/@deepseek-ai')
  const target = createRequire(resolve(targetDir, 'package.json'))
  const react = createRequire(resolve(ROOT, 'test/compat/react19/package.json'))
  for (const pkg of ['dsh-subprocess-local', 'dsh-llm', 'dsh-typert-protocol']) {
    assert.equal(target(`@deepseek-ai/${pkg}/package.json`).version, version)
  }
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT)
  const reactTypes = dirname(dirname(react.resolve('@types/react/package.json')))
  const nodeTypes = dirname(dirname(createRequire(import.meta.url).resolve('@types/node/package.json')))
  parsed.options.typeRoots = [reactTypes, nodeTypes]
  parsed.options.paths = {
    '@deepseek-ai/*': [resolve(targetModules, '*')],
    react: [resolve(reactTypes, 'react/index.d.ts')],
    'react/*': [resolve(reactTypes, 'react/*')],
    'react-dom': [resolve(reactTypes, 'react-dom/index.d.ts')],
    'react-dom/*': [resolve(reactTypes, 'react-dom/*')],
  }
  const rootNames = parsed.fileNames
  const program = ts.createProgram(rootNames, parsed.options)
  const targetScope = canonical(targetModules)

  function checkProgram(program) {
    const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)]
    const issues = []
    const sourceFiles = program.getSourceFiles()
    const sources = sourceFiles.map((file) => canonical(file.fileName))
    for (const pkg of HOST_PACKAGES) {
      const marker = canonical(dirname(target.resolve(`@deepseek-ai/${pkg}/package.json`))) + '/'
      if (!sources.some((file) => file.startsWith(marker))) issues.push(`target declarations not loaded: ${pkg}`)
      if (sources.some((file) => file.includes(`/node_modules/@deepseek-ai/${pkg}/`) && !file.startsWith(marker))) {
        issues.push(`mixed legacy declarations: ${pkg}`)
      }
    }
    const checker = program.getTypeChecker()
    let imports = 0
    const banned = new Map()
    const checkOrigin = (symbol, label, requiredDirectory = targetScope) => {
      const declarations = symbol?.declarations ?? []
      const paths = declarations.map((node) => canonical(node.getSourceFile().fileName))
      // A target package may augment another target module or re-export a utility.
      if (!paths.some((name) => name.startsWith(requiredDirectory + '/')) || paths.some((name) => !name.startsWith(targetScope + '/'))) {
        issues.push(`non-target ${label} declarations: ${paths.join(', ') || '(unresolved)'}`)
      }
    }
    for (const [index, source] of sourceFiles.entries()) {
      const file = sources[index]
      // `skipLibCheck` silences diagnostics inside declarations, so a reintroduced
      // `src/client/*.d.ts` that re-exports the platform would compile green and
      // never be looked at. The project's own declaration files therefore go
      // through the same ban scan as the implementation files.
      if (source.isDeclarationFile && !file.startsWith(SRC_ROOT)) continue
      const isClient = file.startsWith(CLIENT_ROOT)
      for (const name of bannedSpecifiers(source, isClient)) {
        const ban = banFor(name, isClient)
        if (ban === '') continue
        if (!banned.has(ban)) banned.set(ban, new Set())
        banned.get(ban).add(name)
      }
      // Provenance only applies to files that emit code: a declaration file
      // cannot prove where a symbol came from, only where it is mentioned.
      if (source.isDeclarationFile) continue
      for (const node of source.statements) {
        if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue
        const name = node.moduleSpecifier.text
        if (!name.startsWith('@deepseek-ai/')) continue
        if (banFor(name, isClient) !== '') continue // already reported by the ban scan
        const pkg = name.split('/').slice(0, 2).join('/')
        const directory = canonical(dirname(target.resolve(`${pkg}/package.json`)))
        checkOrigin(checker.getSymbolAtLocation(node.moduleSpecifier), `module ${name}`, directory)
        imports++
      }
    }
    if (imports === 0) issues.push('platform import provenance checks did not run')
    for (const [ban, names] of banned) issues.push(`${ban}: ${[...names].join(', ')}`)
    if (diagnostics.length || issues.length) {
      throw new Error([
        ts.formatDiagnostics(diagnostics, {
          getCanonicalFileName: (name) => name, getCurrentDirectory: () => ROOT, getNewLine: () => '\n',
        }),
        ...issues,
      ].filter(Boolean).join('\n'))
    }
    return { imports }
  }

  function mutatedProgram(fileName, before, after) {
    const host = ts.createCompilerHost(parsed.options)
    const getSourceFile = host.getSourceFile.bind(host)
    let changed = false
    host.getSourceFile = (...args) => {
      const source = getSourceFile(...args)
      if (!source || canonical(args[0]) !== canonical(fileName)) return source
      assert.equal(source.text.split(before).length, 2, `mutation must match exactly once: ${fileName}`)
      changed = true
      return ts.createSourceFile(source.fileName, source.text.replace(before, after), source.languageVersion, true, source.scriptKind)
    }
    const mutated = ts.createProgram(rootNames, parsed.options, host)
    assert.ok(changed, `mutation applied to real source: ${fileName}`)
    return mutated
  }

  /**
   * A program that additionally compiles files the repository does not have:
   * the gate serves them from the compiler host, so no fixture is written to
   * disk and no other agent's files are touched.
   * @param {Array<[string, string]>} entries `[path, source]` pairs
   */
  function programWithInjectedFiles(entries) {
    const host = ts.createCompilerHost(parsed.options)
    const getSourceFile = host.getSourceFile.bind(host)
    const injected = new Map(entries.map(([name, text]) => [canonical(name), text]))
    const served = new Set()
    host.getSourceFile = (...args) => {
      const text = injected.get(canonical(args[0]))
      if (text === undefined) return getSourceFile(...args)
      served.add(canonical(args[0]))
      return ts.createSourceFile(args[0], text, ts.ScriptTarget.Latest, true)
    }
    const compiled = ts.createProgram([...rootNames, ...entries.map(([name]) => name)], parsed.options, host)
    assert.deepEqual([...served], entries.map(([name]) => canonical(name)), 'every injected file must be compiled')
    return compiled
  }

  function selfTest() {
    // Synthetic inputs pin every branch of the scanner itself: deleting one of
    // them turns this red even when the program-level mutations below are
    // reworked away.
    const parse = (text) => ts.createSourceFile('synthetic.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const scan = (text, isClient) => bannedSpecifiers(parse(text), isClient)
    const probe = SELF_TEST_PACKAGE
    assert.deepEqual(scan(`import x from '${probe}'`, true), [probe], 'client static import')
    assert.deepEqual(scan(`export * from '${probe}'`, true), [probe], 'client export * from')
    assert.deepEqual(scan(`export { x } from '${probe}'`, true), [probe], 'client export {…} from')
    assert.deepEqual(scan(`const x = require('${probe}')`, true), [probe], 'client require(…)')
    assert.deepEqual(scan(`void import('${probe}')`, true), [probe], 'client dynamic import(…)')
    assert.deepEqual(scan(`import x = require('${probe}')`, true), [probe], 'client import … = require(…)')
    assert.deepEqual(scan(`function f() { return import('${probe}') }`, true), [probe], 'nested dynamic import(…)')
    assert.deepEqual(scan(`namespace n { export import x = require('${probe}') }`, true), [probe], 'nested import … = require(…)')
    assert.deepEqual(scan(`import type { T } from '${probe}'`, true), [probe], 'client type-only import')
    assert.deepEqual(scan(`import forge from '@deepseek-ai/dsh-experimental-forge-bundle'`, true),
      ['@deepseek-ai/dsh-experimental-forge-bundle'], 'client name the old HARNESS_CLIENT_RE missed')
    assert.deepEqual(scan(`import llm from '@deepseek-ai/dsh-llm'`, true), ['@deepseek-ai/dsh-llm'],
      'client host-contract package')
    assert.deepEqual(scan(`import { createElement as h } from 'react'`, true), [], 'react stays allowed in client')
    assert.deepEqual(scan(`import { x } from '${probe}'`, false), [probe], 'host Harness Client import')
    assert.deepEqual(scan(`import type { GenerateOptions } from '@deepseek-ai/dsh-llm'`, false), [], 'host type-only platform import')
    assert.deepEqual(scan(`import { Remote } from '@deepseek-ai/dsh-typert-protocol'`, false), [], 'host protocol import')
    assert.deepEqual(scan(`import { placeTooltip } from './tooltip-placement.js'`, true), [], 'relative import stays allowed')

    // End to end: each form must also be caught when it appears in a real
    // client source file compiled by the lane under test.
    const entry = resolve(ROOT, 'src/client/index.ts')
    const anchor = "import { createElement as h } from 'react'"
    for (const [label, statement] of SELF_TEST_STATEMENTS) {
      const mutated = mutatedProgram(entry, anchor, `${anchor}\n${statement}`)
      assert.throws(() => checkProgram(mutated), (error) =>
        error.message.includes(`${CLIENT_BAN}: ${SELF_TEST_PACKAGE}`),
        `the type gate must reject a ${label} of a Harness package in client source`)
    }

    // The false-green fix: declaration files are not exempt, because
    // `skipLibCheck` would otherwise let a reintroduced `src/client/*.d.ts`
    // re-export the platform without a single diagnostic. The same source in a
    // third-party declaration stays out of the scan, or the gate would drown in
    // the platform's own mentions of its client packages.
    const declarations = programWithInjectedFiles([
      [`${SRC_ROOT}client/primitives.d.ts`, `export * from '${SELF_TEST_PACKAGE}'`],
      [canonical(resolve(targetDir, 'node_modules/@deepseek-ai/dsh-llm/gate-probe.d.ts')),
        `export * from '${SELF_TEST_PACKAGE}'`],
    ])
    assert.throws(() => checkProgram(declarations), (error) => {
      assert.ok(error.message.includes(`${CLIENT_BAN}: ${SELF_TEST_PACKAGE}`),
        'a src/client declaration file must go through the ban scan')
      assert.ok(!error.message.includes(`${HARNESS_BAN}:`),
        'third-party declaration files must stay out of the ban scan')
      return true
    }, 'the type gate must reject a Harness package re-exported from a src/client .d.ts')

    console.log(`type gate self-test PASS: ${SELF_TEST_STATEMENTS.length} import forms rejected, both declaration scopes pinned`)
  }

  const checked = checkProgram(program)
  console.log(`DSH ${version} / React 19: real platform declarations PASS (${checked.imports} module imports, no banned package import)`)
  if (runSelfTest) selfTest()
}

try {
  for (const lane of dshWebLanes) {
    checkLane(lane, args.includes('--self-test'))
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
