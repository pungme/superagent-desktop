#!/usr/bin/env node
/**
 * Cut a Mac release. The only supported way to do it.
 *
 * This exists because the release has two steps that FAIL BY SUCCEEDING, and a
 * README note did not stop either of them happening:
 *
 *   1. Missing notarization credentials do not fail the build. electron-builder
 *      logs "skipped macOS notarization" and exits 0, handing you a signed-but-
 *      un-notarized DMG. It passes spctl on the machine that built it and is
 *      blocked by Gatekeeper on every other Mac. You find out from users.
 *
 *   2. A release uploaded without GitHub's "latest" flag is invisible to the
 *      updater. electron-updater asks for the latest release; if GitHub still
 *      points at an older tag, every user is told they are up to date. v1.7.23
 *      and v1.7.24 both shipped this way and nobody received either.
 *
 * So: every check is a hard failure, the credentials are loaded here rather
 * than relied on from the shell, and nothing is uploaded until the artifacts on
 * disk have been verified to be what they claim.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createReadStream, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(APP, 'dist')

const die = (msg, fix) => {
  console.error(`\n  RELEASE STOPPED\n\n  ${msg}\n${fix ? `\n  Fix: ${fix}\n` : ''}`)
  process.exit(1)
}
const step = (msg) => console.log(`\n▸ ${msg}`)
const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { cwd: APP, encoding: 'utf8', stdio: 'pipe', ...opts })
const runLoud = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { cwd: APP, stdio: 'inherit', ...opts })

// ---------------------------------------------------------------- preflight

/**
 * Load .env ourselves. The documented incantation was
 * `set -a && source .env && set +a && npm run build:mac`, and forgetting the
 * source half is exactly what produces an un-notarized build — so it is no
 * longer something anyone has to remember.
 */
function loadEnv() {
  const file = join(APP, '.env')
  if (!existsSync(file)) {
    // CI has no .env: the same credentials arrive as repo secrets, already in
    // the environment. Only a machine with neither is actually stuck.
    if (
      process.env.APPLE_ID &&
      process.env.APPLE_APP_SPECIFIC_PASSWORD &&
      process.env.APPLE_TEAM_ID
    )
      return
    die('app/.env is missing.', 'copy app/.env.example to app/.env and fill it in')
  }
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/)
    if (m) process.env[m[1]] ??= m[2].trim().replace(/^["']|["']$/g, '')
  }
}

function checkCredentials() {
  const { APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID } = process.env
  if (!APPLE_ID)
    die('APPLE_ID is not set (app/.env, or the APPLE_ID secret in CI).', 'your Apple ID email')
  if (!APPLE_APP_SPECIFIC_PASSWORD)
    die(
      'APPLE_APP_SPECIFIC_PASSWORD is not set (app/.env, or the secret of that name in CI).',
      'generate one at appleid.apple.com → Sign-In and Security → App-Specific Passwords'
    )
  if (!APPLE_TEAM_ID) die('APPLE_TEAM_ID is not set (app/.env, or the secret of that name in CI).')
  // An app-specific password is xxxx-xxxx-xxxx-xxxx. A regular Apple ID
  // password here fails at the notarization step, minutes into the build.
  if (!/^[a-z]{4}(-[a-z]{4}){3}$/i.test(APPLE_APP_SPECIFIC_PASSWORD))
    die(
      'APPLE_APP_SPECIFIC_PASSWORD is not in xxxx-xxxx-xxxx-xxxx form — that looks like a regular Apple ID password.',
      'app-specific passwords come from appleid.apple.com'
    )
}

function checkGh() {
  try {
    run('gh', ['auth', 'status'])
  } catch {
    die('gh is not installed or not logged in.', 'brew install gh && gh auth login')
  }
}

/** The branch this release is cut from: the workflow's ref in CI, the checkout's here. */
function releaseBranch() {
  const ref = process.env.GITHUB_REF_NAME
  if (ref && process.env.GITHUB_REF_TYPE !== 'tag') return ref
  const here = run('git', ['rev-parse', '--abbrev-ref', 'HEAD']).trim()
  return here && here !== 'HEAD' ? here : 'main'
}

function checkGitClean() {
  const dirty = run('git', ['status', '--porcelain']).trim()
  if (dirty) die(`the working tree has uncommitted changes:\n\n${dirty}`, 'commit or stash first')
  // `gh release create` tags whatever the REMOTE's default branch points at, so
  // releasing with unpushed commits attaches a correct DMG to a tag holding the
  // PREVIOUS release's source. It succeeds, and the only symptom is that the tag
  // is a lie. Caught by hand once, seconds before it happened.
  run('git', ['fetch', 'origin', '--quiet'])
  // Against the branch being released, which is main unless a release branch
  // is (2.0.0 was cut from one, to keep its betas off main until it was ready).
  const branch = releaseBranch()
  const ahead = run('git', ['log', '--oneline', `origin/${branch}..HEAD`]).trim()
  if (ahead)
    die(`these commits are not on origin/${branch} yet:\n\n${ahead}`, `git push origin ${branch}`)
}

function readVersion() {
  const v = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')).version
  if (!existsSync(join(APP, `notes-${v}.md`)))
    die(`app/notes-${v}.md is missing — every release has notes.`, `write app/notes-${v}.md`)
  const tags = run('git', ['tag', '--list', `v${v}`]).trim()
  if (tags) die(`tag v${v} already exists — the version was not bumped.`)
  return v
}

// ------------------------------------------------------------ verification

const sha512 = (file) =>
  new Promise((resolve, reject) => {
    const h = createHash('sha512')
    createReadStream(file)
      .on('error', reject)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('base64')))
  })

/**
 * The check that would have caught the un-notarized build. A stapled ticket and
 * "Notarized Developer ID" — plain "Developer ID" means signed only, which is
 * what a silently skipped notarization leaves behind.
 */
function assertNotarized(target) {
  // `stapler validate` confirms the ticket with Apple over the network, and that
  // lookup drops now and then: 2.0.0-beta.63 and beta.68 both died here a
  // moment after "The staple and validate action worked!", and the re-run
  // passed. A missing ticket fails the same way three times.
  let validated = false
  for (let attempt = 1; attempt <= 3 && !validated; attempt++) {
    try {
      run('xcrun', ['stapler', 'validate', target])
      validated = true
    } catch {
      if (attempt < 3) {
        console.error(`  stapler validate failed (attempt ${attempt} of 3) — trying again in 15s`)
        spawnSync('sleep', ['15'])
      }
    }
  }
  if (!validated) {
    die(
      `${target} has no stapled notarization ticket.\n  electron-builder logged success but did not notarize.`,
      'check the credentials in app/.env'
    )
  }
  // A DMG here is an unsigned disk image — it carries only the stapled
  // notarization ticket, which is exactly what Gatekeeper reads when it is
  // mounted (the app inside is separately signed and notarized). spctl looks
  // for a code signature and so reports "no usable signature" for any DMG;
  // the stapler validation above is the authoritative proof for a disk image.
  if (target.endsWith('.dmg')) return
  // spctl writes its assessment ("source=Notarized Developer ID") to STDERR,
  // not stdout, and exits 0 when accepted — so reading only stdout gave an
  // empty string and this check aborted every genuinely-notarized release.
  // Capture both streams with spawnSync (execFileSync only returns stdout).
  const r = spawnSync('spctl', ['-a', '-vvv', '-t', 'exec', target], {
    cwd: APP,
    encoding: 'utf8'
  })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`
  if (!/source=Notarized Developer ID/.test(out))
    die(`${target} is signed but NOT notarized:\n\n${out.trim()}`)
}

/**
 * Stapling rewrites the DMG, so any hash taken before it is wrong — and a wrong
 * sha512 in latest-mac.yml fails the updater's integrity check AFTER the user
 * has downloaded 226 MB. Recompute both entries from what is actually on disk.
 */
async function rewriteLatestYml(version) {
  const yml = join(DIST, 'latest-mac.yml')
  if (!existsSync(yml))
    die('dist/latest-mac.yml is missing — the build did not produce an update feed.')
  let text = readFileSync(yml, 'utf8')
  for (const name of [`SuperAgent-${version}-arm64-mac.zip`, 'SuperAgent.dmg']) {
    const file = join(DIST, name)
    if (!existsSync(file)) die(`dist/${name} is missing.`)
    const hash = await sha512(file)
    const size = statSync(file).size
    const block = new RegExp(
      `(- url: ${name.replace(/\./g, '\\.')}\\n\\s+sha512: )[^\\n]+(\\n\\s+size: )\\d+`
    )
    if (!block.test(text)) die(`could not find ${name} in latest-mac.yml to update its hash.`)
    text = text.replace(block, `$1${hash}$2${size}`)
    // The top-level sha512/path point at the zip, which is what MacUpdater installs.
    if (name.endsWith('.zip')) {
      text = text.replace(/^sha512: .+$/m, `sha512: ${hash}`)
    }
  }
  writeFileSync(yml, text)
  return yml
}

// ------------------------------------------------------------------- main

loadEnv()
step('Checking credentials, gh and the working tree')
/** Dictation loads these from beside the page; without them it cannot start. */
function assertSpeechEngine() {
  const dir = join(APP, 'out', 'renderer', 'ort')
  const need = ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']
  const missing = need.filter((f) => !existsSync(join(dir, f)))
  if (missing.length)
    die(
      `The build has no speech engine (out/renderer/ort is missing ${missing.join(', ')}).`,
      'run `npm run copy-ort` before building'
    )
}

checkCredentials()
checkGh()
checkGitClean()
const version = readVersion()
console.log(`  releasing ${version}`)

step('Building (notarization is a round-trip to Apple — several minutes)')
runLoud('npm', ['run', 'build:native'])
// The speech engine's files, which `npm run build` copies in its prebuild and
// this script, calling electron-vite itself, did not. They are not committed,
// so a clean checkout built without them — every CI release — and dictation
// failed in the shipped app with "no available backend found".
runLoud('npm', ['run', 'copy-ort'])
runLoud('npx', ['electron-vite', 'build'])
assertSpeechEngine()
/**
 * electron-builder, tried up to three times.
 *
 * Its last step staples the notarization ticket, which means fetching it from
 * Apple's CloudKit — and that fetch dropped ("The network connection was
 * lost", stapler code 68) on four releases in two days, each time after the
 * app had notarized fine, each time stopping the release until someone pressed
 * re-run, which then went through. A run that fails for a real reason fails the
 * same way three times, so this only costs time when something is broken.
 */
function buildApp() {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      runLoud('npx', ['electron-builder', '--mac', '--publish', 'never'])
      return
    } catch (err) {
      if (attempt === 3) throw err
      console.error(`\n  electron-builder failed (attempt ${attempt} of 3) — trying again in 30s`)
      spawnSync('sleep', ['30'])
    }
  }
}
buildApp()

step('Verifying the app was really notarized')
assertNotarized(join(DIST, 'mac-arm64', 'SuperAgent.app'))
console.log('  app: Notarized Developer ID ✓')

step('Notarizing and stapling the DMG (notarize: true covers the app, not the DMG)')
const dmg = join(DIST, 'SuperAgent.dmg')
/**
 * Submit the DMG, and do it without ever letting the password reach an error.
 *
 * execFileSync puts the whole command line into the Error it throws, so a
 * failure here printed `--password xxxx-xxxx-xxxx-xxxx` into the build log in
 * plaintext. That happened. spawnSync reports status instead of throwing, so
 * nothing formats the arguments for us.
 *
 * The retry is not defensive padding: this is a 226 MB multipart upload to
 * Apple's S3 and it died on `HTTPClientError.connectTimeout` partway through,
 * after the app had already notarized. Failing the whole release — twenty
 * minutes of build — over one dropped connection is the wrong trade.
 */
function notarizeDmg() {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = spawnSync(
      'xcrun',
      [
        'notarytool',
        'submit',
        dmg,
        '--apple-id',
        process.env.APPLE_ID,
        '--password',
        process.env.APPLE_APP_SPECIFIC_PASSWORD,
        '--team-id',
        process.env.APPLE_TEAM_ID,
        '--wait'
      ],
      { cwd: APP, encoding: 'utf8' }
    )
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`
    if (r.status === 0) {
      console.log(out.trim().split('\n').slice(-3).join('\n'))
      return
    }
    // Never print `out` on the failing path without scrubbing: notarytool
    // echoes nothing sensitive itself, but be certain rather than hopeful.
    const safe = out.replaceAll(process.env.APPLE_APP_SPECIFIC_PASSWORD, '<redacted>')
    const transient = /connectTimeout|abortedUpload|timed out|connection/i.test(safe)
    console.error(`  attempt ${attempt} failed${transient ? ' (transient)' : ''}`)
    if (attempt === 3 || !transient) {
      die(`notarizing the DMG failed:\n\n${safe.trim().slice(0, 2000)}`)
    }
  }
}
notarizeDmg()
/**
 * Stapling fetches the ticket from the same Apple service validation asks, and
 * the runner's connection to it drops the same way (code 68, "The network
 * connection was lost"): beta.68's third run died exactly here, after the app
 * itself had notarized and stapled fine.
 */
function stapleDmg() {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      runLoud('xcrun', ['stapler', 'staple', dmg])
      return
    } catch (err) {
      if (attempt === 3) throw err
      console.error(`  stapler staple failed (attempt ${attempt} of 3) — trying again in 30s`)
      spawnSync('sleep', ['30'])
    }
  }
}
stapleDmg()
assertNotarized(dmg)
console.log('  dmg: stapled ✓')

step('Rewriting latest-mac.yml against the stapled files')
const yml = await rewriteLatestYml(version)

// A version with a prerelease tag (1.9.0-beta.2) ships to the beta channel:
// marked prerelease, NOT latest, so only clients with allowPrerelease pick it
// up and everyone on stable stays where they are. A plain version is a normal
// latest release.
const isPrerelease = version.includes('-')

step(`Publishing${isPrerelease ? ' (prerelease / beta channel)' : ''}`)
const assets = [
  yml,
  join(DIST, `SuperAgent-${version}-arm64-mac.zip`),
  join(DIST, `SuperAgent-${version}-arm64-mac.zip.blockmap`),
  dmg,
  join(DIST, 'SuperAgent.dmg.blockmap')
]
runLoud('gh', [
  'release',
  'create',
  `v${version}`,
  ...assets,
  '--title',
  `Superagent ${version}`,
  '--notes-file',
  join(APP, `notes-${version}.md`),
  // The commit that was built, whichever branch it is on: left to itself gh
  // tags the default branch's tip, which is not what a release branch built.
  '--target',
  run('git', ['rev-parse', 'HEAD']).trim(),
  // A beta is --prerelease (never latest). A stable release must be --latest,
  // or the updater asks GitHub for the latest release, is told an older tag,
  // and reaches nobody — how 1.7.23 and 1.7.24 shipped to no one.
  isPrerelease ? '--prerelease' : '--latest'
])

const expectedAssets = assets.map((file) => basename(file)).sort()
const uploadedAssets = JSON.parse(
  run('gh', ['release', 'view', `v${version}`, '--json', 'assets', '-q', '[.assets[].name]'])
).sort()
if (JSON.stringify(uploadedAssets) !== JSON.stringify(expectedAssets)) {
  die(
    `v${version} has the wrong assets:\n\n  expected: ${expectedAssets.join(', ')}\n  uploaded: ${uploadedAssets.join(', ')}`
  )
}

// gh's `release view --json isLatest` field doesn't exist on older gh builds;
// ask the API which release GitHub actually serves as latest instead.
step('Confirming the release is served correctly')
const latestTag = run('gh', [
  'api',
  'repos/{owner}/{repo}/releases/latest',
  '-q',
  '.tag_name'
]).trim()
if (isPrerelease) {
  if (latestTag === `v${version}`)
    die(
      `v${version} is a beta but GitHub marked it latest — stable users would be pushed a prerelease.`,
      `gh release edit v${version} --prerelease --latest=false`
    )
  console.log(
    `\n  Released ${version} to the beta channel (prerelease). Latest is still ${latestTag}.\n`
  )
} else {
  if (latestTag !== `v${version}`)
    die(
      `v${version} was uploaded but GitHub did not mark it latest (latest=${latestTag}) — users will not be offered it.`,
      `gh release edit v${version} --latest`
    )
  console.log(`\n  Released ${version}, notarized and flagged latest.\n`)
}

// Mirror the Mac update feed onto the "windows-beta" release. That release only
// hosts SuperAgent-Setup.exe for the landing page, but GitHub lists it FIRST in
// releases.atom, and installs up to 2.1.6 (no non-version tag filter) with beta
// updates on take the first entry as "the newest release". Without a current
// latest-mac.yml there they either fail with a 404 or are told an old version is
// the newest (2026-12-11/12). The .exe is never touched.
const MIRROR_TAG = 'windows-beta'
let mirrorAssets = null
try {
  mirrorAssets = JSON.parse(
    run('gh', ['release', 'view', MIRROR_TAG, '--json', 'assets', '-q', '[.assets[].name]'])
  )
} catch {
  console.log(`  (no ${MIRROR_TAG} release — nothing to mirror)`)
}
if (mirrorAssets) {
  step(`Mirroring the Mac update feed onto ${MIRROR_TAG}`)
  runLoud('gh', ['release', 'upload', MIRROR_TAG, ...assets, '--clobber'])
  const keep = new Set(assets.map((file) => basename(file)))
  for (const name of mirrorAssets) {
    if (/^SuperAgent-.+-arm64-mac\.zip(\.blockmap)?$/.test(name) && !keep.has(name))
      run('gh', ['release', 'delete-asset', MIRROR_TAG, name, '--yes'])
  }
  const mirrored = run('curl', [
    '-sL',
    `https://github.com/pungme/superagent-desktop/releases/download/${MIRROR_TAG}/latest-mac.yml`
  ])
  if (!mirrored.includes(`version: ${version}`))
    die(
      `${MIRROR_TAG}/latest-mac.yml does not say ${version} — beta Macs on 2.1.6 or older will not see this release.`,
      `gh release upload ${MIRROR_TAG} dist/latest-mac.yml dist/SuperAgent-${version}-arm64-mac.zip* dist/SuperAgent.dmg* --clobber`
    )
  console.log(`  ${MIRROR_TAG}: Mac feed now ${version} ✓`)
}
