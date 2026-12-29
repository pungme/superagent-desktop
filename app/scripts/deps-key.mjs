/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JS */
/**
 * Prints `hash=…`: what app/node_modules depends on, for the caches in .github. That is the lockfile
 * without the app's own version (it is in there twice, and changes with every release, so a release
 * never found the modules of the push before it), package.json's postinstall line and the script it runs.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

export function depsHash(lockText, packageText, ptyScript) {
  const lock = JSON.parse(lockText)
  delete lock.version
  if (lock.packages?.['']) delete lock.packages[''].version
  return createHash('sha256')
    .update(
      JSON.stringify([
        lock,
        JSON.parse(packageText).scripts?.postinstall ?? '',
        // Windows checks out with CRLF.
        ptyScript.replace(/\r\n/g, '\n')
      ])
    )
    .digest('hex')
    .slice(0, 32)
}

if (process.argv[1]?.endsWith('deps-key.mjs')) {
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8')
  console.log(
    `hash=${depsHash(read('../package-lock.json'), read('../package.json'), read('./fix-node-pty.mjs'))}`
  )
}
