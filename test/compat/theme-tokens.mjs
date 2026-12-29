/**
 * Pin the host design tokens the local UI sheet relies on.
 *
 * `controls.ts` styles the plugin-owned replacements for the platform
 * primitives, so every host token it references has to exist in each supported
 * DSH release. The lanes ship the platform component packages (not just their
 * declarations); their official CSS is the per-release evidence that a token
 * belongs to that host's vocabulary. A token missing from a lane's official CSS
 * would silently fall through in that release, so the gate fails instead of
 * letting a link colour, radius or shadow disappear.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dshWebLanes } from './dsh-lanes.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const sheet = readFileSync(resolve(ROOT, 'src/client/css/controls.ts'), 'utf8')
const tokens = [...new Set([...sheet.matchAll(/var\((--(?:dsw|ds)-[a-z0-9-]+)/g)].map((match) => match[1]))].sort()
assert.ok(tokens.length > 20, 'controls.ts must still reference the host design tokens')

/** All CSS shipped by the platform packages pinned in one lane. */
function officialCss(lane) {
  const require = createRequire(resolve(ROOT, 'test/compat', `dsh-${lane.name}`, 'package.json'))
  const scope = dirname(dirname(require.resolve('@deepseek-ai/cordis/package.json')))
  const texts = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.css')) texts.push(readFileSync(path, 'utf8'))
    }
  }
  walk(scope)
  return texts.join('\n')
}

for (const lane of dshWebLanes) {
  const css = officialCss(lane)
  const missing = tokens.filter((token) => !css.includes(token))
  assert.deepEqual(missing, [], `DSH ${lane.version}: official CSS must define every host token controls.ts uses`)
  console.log(`DSH ${lane.version}: ${tokens.length} host design tokens for the local UI sheet exist in official CSS PASS`)
}
