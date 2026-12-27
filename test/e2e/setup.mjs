/**
 * Bundle the selected React ESM entry points into a synchronous file:// script.
 * Both lanes use the real renderer and jsx-runtime; React 19 has no UMD build.
 */
import { copyFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'

const DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(DIR, '..', '..')

function need(path, hint) {
  if (!existsSync(path)) throw new Error(`missing ${path} — ${hint}`)
  return path
}

/**
 * `minimal` copies only `client.js` and builds `react-runtime.js`; callers that
 * mount the panel without the editor/image fixtures avoid those extra builds.
 */
export async function setup({ dir = DIR, reactDir = DIR, libDir = resolve(ROOT, 'lib'), minimal = false } = {}) {
  const require = createRequire(resolve(reactDir, 'package.json'))
  for (const name of minimal ? ['client.js'] : ['client.js', 'client.editor.js']) {
    copyFileSync(need(resolve(libDir, name), 'run `node build.mjs` first'), resolve(dir, name))
  }
  await build({
    stdin: {
      contents: [
        'import * as React from "react";',
        'import * as DOM from "react-dom";',
        'import * as Client from "react-dom/client";',
        'import * as JSX from "react/jsx-runtime";',
        'window.React = React; window.ReactDOMModule = DOM;',
        'window.ReactDOMClient = Client; window.ReactDOM = {...DOM, ...Client};',
        'window.jsxRuntime = JSX;',
      ].join('\n'),
      resolveDir: reactDir,
    },
    bundle: true, format: 'iife', platform: 'browser', target: 'es2022',
    // Match the shipped shell; opt into development mode for warning diagnosis.
    define: { 'process.env.NODE_ENV': JSON.stringify(process.env.E2E_REACT_MODE ?? 'production') },
    outfile: resolve(dir, 'react-runtime.js'),
  })
  const version = require('react/package.json').version
  if (minimal) {
    console.log(`e2e fixtures: React ${version} in ${dir}`)
    return version
  }
  await build({
    entryPoints: [resolve(ROOT, 'src/client/inert.ts')],
    bundle: true, format: 'iife', globalName: 'inertFixture', external: ['react'],
    outfile: resolve(dir, 'inert-fixture.js'),
    // The helper must consume this lane's same React, never a bundled second copy.
    banner: { js: '(function(){const require = () => window.React;' },
    footer: { js: 'window.inertFixture = inertFixture;})();' },
  })
  await build({
    entryPoints: [resolve(ROOT, 'src/client/ImageZoom.tsx')],
    bundle: true, format: 'iife', globalName: 'imageFixture', external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
    outfile: resolve(dir, 'image-fixture.js'),
    banner: { js: '(function(){const require = (id) => MOD[id];' },
    footer: { js: 'window.imageFixture = imageFixture;})();' },
  })
  console.log(`e2e fixtures: React ${version} in ${dir}`)
  return version
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await setup()
