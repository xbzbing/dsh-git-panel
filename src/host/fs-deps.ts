/**
 * Filesystem face of `SnapshotDeps`, built in one place so the host service and
 * the unit-test harness consume the same wiring: a mirrored copy can silently
 * drift from production, and a drifted harness then asserts the wrong behavior.
 */
import { constants } from 'node:fs'
import fsPromises from 'node:fs/promises'
import type { SnapshotDeps } from './core.js'

export function createFsDeps(): SnapshotDeps['fs'] {
  // Resolve bridged methods at call time. Plugins such as dsh-ssh-workspace
  // replace properties on the mutable fs/promises default export after this
  // module loads; named imports can keep the pre-bridge functions and make
  // every canonical ssh:// operation fail until the plugin is reloaded.
  return {
    realpath: (p) => fsPromises.realpath(p),
    stat: async (p) => fsPromises.stat(p),
    lstat: async (p) => fsPromises.lstat(p),
    readFile: (p) => fsPromises.readFile(p),
    symlinkTarget: async (p) => {
      // A missing path or a non-link is `null`, not an error: the caller falls
      // back to reading the file itself.
      try { return (await fsPromises.lstat(p)).isSymbolicLink() ? await fsPromises.readlink(p) : null } catch { return null }
    },
    readdir: async (p) => (await fsPromises.readdir(p, { withFileTypes: true })).map((e) => ({ name: e.name, isDirectory: e.isDirectory() })),
    // Untracked entries include whole directories (porcelain collapses `?? dir/`
    // into one entry) and a plain `rm` fails EISDIR on them; the caller
    // realpath-contains every target inside the repo root before removing.
    remove: async (p) => { await fsPromises.rm(p, { recursive: true, force: true }) },
    writeExclusive: async (p, data, mode) => {
      const handle = await fsPromises.open(p, 'wx', mode)
      try {
        await handle.writeFile(data)
        // `open`'s mode is masked by the process umask; chmod sets it exactly.
        await handle.chmod(mode)
      } finally {
        await handle.close()
      }
    },
    rename: (from, to) => fsPromises.rename(from, to),
    unlink: (p) => fsPromises.unlink(p),
    writable: async (p) => {
      try { await fsPromises.access(p, constants.W_OK); return true } catch { return false }
    },
  }
}
