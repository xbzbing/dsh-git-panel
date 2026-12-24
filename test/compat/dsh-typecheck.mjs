/** Compile the plugin with each pinned target's actual platform declarations, not the legacy peers. */
import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { dshWebLanes } from './dsh-lanes.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const canonical = (name) => realpathSync.native(name).replaceAll('\\', '/')
const shim = resolve(ROOT, 'src/client/primitives.d.ts')
const config = ts.readConfigFile(resolve(ROOT, 'tsconfig.json'), ts.sys.readFile)
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'))
const args = process.argv.slice(2)
assert.ok(args.every((arg) => arg === '--self-test'), 'usage: dsh-typecheck.mjs [--self-test]')

function checkLane({ name, version }, runSelfTest) {
  const targetDir = resolve(ROOT, 'test/compat', `dsh-${name}`)
  const targetModules = resolve(targetDir, 'node_modules/@deepseek-ai')
  const target = createRequire(resolve(targetDir, 'package.json'))
  const react = createRequire(resolve(ROOT, 'test/compat/react19/package.json'))
  for (const pkg of ['dsh-subprocess-local', 'dsh-llm', 'dsh-typert-protocol', 'dsh-client-ui-primitives', 'dsh-util-code-language']) {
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
  // The cross-version ambient subset is only for the ordinary/legacy build.
  const rootNames = parsed.fileNames.filter((name) => canonical(name) !== canonical(shim))
  const program = ts.createProgram(rootNames, parsed.options)
  const targetScope = canonical(targetModules)

  function checkProgram(program) {
    const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)]
    const issues = []
    const sources = program.getSourceFiles().map((file) => canonical(file.fileName))
    if (sources.includes(canonical(shim))) issues.push('legacy ambient shim loaded: src/client/primitives.d.ts')
    for (const pkg of ['dsh-subprocess', 'dsh-llm', 'dsh-typert-protocol', 'dsh-client-ui-primitives', 'dsh-util-code-language', 'cordis', 'schemastery']) {
      const marker = canonical(dirname(target.resolve(`@deepseek-ai/${pkg}/package.json`))) + '/'
      if (!sources.some((file) => file.startsWith(marker))) issues.push(`target declarations not loaded: ${pkg}`)
      if (sources.some((file) => file.includes(`/node_modules/@deepseek-ai/${pkg}/`) && !file.startsWith(marker))) {
        issues.push(`mixed legacy declarations: ${pkg}`)
      }
    }
    const checker = program.getTypeChecker()
    let imports = 0
    let primitiveMembers = 0
    const checkOrigin = (symbol, label, requiredDirectory = targetScope) => {
      const declarations = symbol?.declarations ?? []
      const paths = declarations.map((node) => canonical(node.getSourceFile().fileName))
      // A target package may augment another target module or re-export a utility.
      if (!paths.some((name) => name.startsWith(requiredDirectory + '/')) || paths.some((name) => !name.startsWith(targetScope + '/'))) {
        issues.push(`non-target ${label} declarations: ${paths.join(', ') || '(unresolved)'}`)
      }
    }
    for (const source of program.getSourceFiles()) {
      if (source.isDeclarationFile) continue
      for (const node of source.statements) {
        if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue
        const name = node.moduleSpecifier.text
        if (!name.startsWith('@deepseek-ai/')) continue
        const pkg = name.split('/').slice(0, 2).join('/')
        const directory = canonical(dirname(target.resolve(`${pkg}/package.json`)))
        checkOrigin(checker.getSymbolAtLocation(node.moduleSpecifier), `module ${name}`, directory)
        imports++
        if (pkg !== '@deepseek-ai/dsh-client-ui-primitives') continue
        const bindings = node.importClause?.namedBindings
        if (!bindings || !ts.isNamedImports(bindings)) continue
        for (const member of bindings.elements) {
          const alias = checker.getSymbolAtLocation(member.name)
          const symbol = alias && (alias.flags & ts.SymbolFlags.Alias) ? checker.getAliasedSymbol(alias) : alias
          checkOrigin(symbol, `import ${name}.${member.propertyName?.text ?? member.name.text}`)
          primitiveMembers++
        }
      }
    }
    if (imports === 0 || primitiveMembers === 0) issues.push('platform import provenance checks did not run')
    if (diagnostics.length || issues.length) {
      throw new Error([
        ts.formatDiagnostics(diagnostics, {
          getCanonicalFileName: (name) => name, getCurrentDirectory: () => ROOT, getNewLine: () => '\n',
        }),
        ...issues,
      ].filter(Boolean).join('\n'))
    }
    return { imports, primitiveMembers }
  }

  function mutatedProgram(fileName, before, after, names = rootNames) {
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
    const mutated = ts.createProgram(names, parsed.options, host)
    assert.ok(changed, `mutation applied to real declaration: ${fileName}`)
    return mutated
  }

  function selfTest() {
    const primitives = dirname(target.resolve('@deepseek-ai/dsh-client-ui-primitives/package.json'))
    const stateDot = resolve(primitives, 'lib/types/client/StateDot.d.ts')
    const index = resolve(primitives, 'lib/types/client/index.d.ts')
    const incompatible = mutatedProgram(stateDot, 'state: StateDotState;', 'state: number;')
    assert.throws(() => checkProgram(incompatible), (error) =>
      error.message.includes('TS2769') && error.message.includes('src/client/Panel.tsx') &&
      error.message.includes("Type 'string' is not assignable to type 'number'"), 'real StateDot props must reject actual Panel call sites')
    console.log('type gate self-test PASS: incompatible real StateDot props rejected (TS2769)')
    const missingExport = mutatedProgram(index, "export { StateDot } from './StateDot.tsx';", '')
    assert.throws(() => checkProgram(missingExport), (error) =>
      error.message.includes('TS2305') && error.message.includes('src/client/Panel.tsx') &&
      error.message.includes("has no exported member 'StateDot'"), 'missing real StateDot export must reject actual imports')
    console.log('type gate self-test PASS: missing real StateDot export rejected (TS2305)')
    const shadowed = mutatedProgram(stateDot, 'state: StateDotState;', 'state: number;', [...rootNames, shim])
    assert.equal(ts.getPreEmitDiagnostics(shadowed).length, 0, 'ambient shim reproduces the diagnostic-only false green')
    assert.throws(() => checkProgram(shadowed), (error) =>
      error.message.includes('legacy ambient shim loaded') &&
      error.message.includes('non-target module @deepseek-ai/dsh-client-ui-primitives declarations') &&
      error.message.includes('src/client/primitives.d.ts'), 'same gate must reject shim pollution even with zero diagnostics')
    console.log('type gate self-test PASS: ambient shim false green rejected by declaration provenance')
  }

  const checked = checkProgram(program)
  console.log(`DSH ${version} / React 19: real platform declarations PASS (${checked.imports} module imports, ${checked.primitiveMembers} primitive members)`)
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
