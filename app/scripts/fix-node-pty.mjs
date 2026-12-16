// node-pty's spawn-helper must be executable. Its own post-install does this, but an install with
// --ignore-scripts (or a cache restore) loses it, and then every terminal fails with
// "posix_spawnp failed". Run after install and before packaging.
import { chmodSync, existsSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', 'node-pty', 'prebuilds')
for (const d of ['darwin-arm64', 'darwin-x64']) {
  const f = join(root, d, 'spawn-helper')
  if (existsSync(f) && (statSync(f).mode & 0o111) === 0) {
    chmodSync(f, 0o755)
    console.log('node-pty: made', d, 'spawn-helper executable')
  }
}
