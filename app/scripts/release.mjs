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
 *
 * `npm run release` does all of it, in a row, on this Mac. The workflow
 * (.github/workflows/release.yml) does the same parts in jobs side by side:
 *
 *   draft            the checks that need no build, and an empty draft release
 *   build            build, sign, notarize, staple, verify (the only part with Apple's secrets)
 *   check-draft      is the draft still there? (before a long build)
 *   upload           the Mac files into the draft
 *   upload-windows   the Windows files, into the draft or the release
 *   publish          the draft becomes public; runs only after every check passed
 *   mirror           the Mac update feed on "windows-beta"
 *   discard          remove the draft of a run that failed
 *
 * What they do on GitHub is in release-github.mjs.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, createReadStream, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MIRROR_TAG,
  assertOpen,
  discardDraft,
  isBeta,
  macFiles,
  makeDraft,
  publishDraft,
  uploadMac,
  uploadWindows
} from './release-github.mjs'

const APP = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(APP, 'dist')
const dmg = join(DIST, 'SuperAgent.dmg')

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

/** `tagged`: a tag is fine when it is on this commit (publishing again after a lost connection). */
function readVersion({ tagged = false } = {}) {
  const v = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')).version
  if (!existsSync(join(APP, `notes-${v}.md`)))
    die(`app/notes-${v}.md is missing — every release has notes.`, `write app/notes-${v}.md`)
  const tags = run('git', ['tag', '--list', `v${v}`]).trim()
  if (tags && !(tagged && run('git', ['rev-list', '-n', '1', `v${v}`]).trim() === head()))
    die(`tag v${v} already exists — the version was not bumped.`)
  return v
}

// ------------------------------------------------------------ verification

const hashOf = (file, kind, as) =>
  new Promise((resolve, reject) => {
    const h = createHash(kind)
    createReadStream(file)
      .on('error', reject)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest(as)))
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

/** macOS 13, by its kernel's number. Goes up when Electron drops another macOS (its Info.plist says which). */
const MIN_DARWIN = '22.0.0'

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
    const hash = await hashOf(file, 'sha512', 'base64')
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
  // The engine needs macOS 13, and the updater compares Darwin's number (22 is macOS 13). Without this a
  // Mac on macOS 12 would replace a working app with one that cannot open.
  text = `${text.replace(/^minimumSystemVersion: .+\n?/m, '').trimEnd()}\nminimumSystemVersion: ${MIN_DARWIN}\n`
  writeFileSync(yml, text)
  return yml
}

// ------------------------------------------------------------------- main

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

/** Everything up to files that may ship; name, size and sha256 of each. */
async function build(version) {
  step('Building (notarization is a round-trip to Apple — several minutes)')
  runLoud('npm', ['run', 'build:native'])
  // The speech engine's files, which `npm run build` copies in its prebuild and
  // this script, calling electron-vite itself, did not. They are not committed,
  // so a clean checkout built without them — every CI release — and dictation
  // failed in the shipped app with "no available backend found".
  runLoud('npm', ['run', 'copy-ort'])
  runLoud('npx', ['electron-vite', 'build'])
  assertSpeechEngine()
  buildApp()

  step('Verifying the app was really notarized')
  assertNotarized(join(DIST, 'mac-arm64', 'SuperAgent.app'))
  console.log('  app: Notarized Developer ID ✓')

  step('Notarizing and stapling the DMG (notarize: true covers the app, not the DMG)')
  notarizeDmg()
  stapleDmg()
  assertNotarized(dmg)
  console.log('  dmg: stapled ✓')

  step('Rewriting latest-mac.yml against the stapled files')
  await rewriteLatestYml(version)

  const files = []
  for (const name of macFiles(version)) {
    const file = join(DIST, name)
    if (!existsSync(file)) die(`dist/${name} is missing.`)
    files.push({ name, size: statSync(file).size, sha256: await hashOf(file, 'sha256', 'hex') })
  }
  return files
}

// ----------------------------------------------------------------- GitHub

/** gh, quietly. Uploads take a while and say nothing. */
const gh = (args) => run('gh', args, { maxBuffer: 64 << 20 })
const head = () => run('git', ['rev-parse', 'HEAD']).trim()
const packageVersion = () => JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')).version

/** For the jobs after this one. */
function output(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`)
}

/** Runs a part that talks to GitHub; whatever goes wrong there stops the release, with gh's own words. */
function onGithub(what) {
  try {
    return what()
  } catch (e) {
    return die(`${e.message}${e.stderr ? `\n\n${String(e.stderr).trim()}` : ''}`)
  }
}

const draftFor = (version) =>
  onGithub(() =>
    makeDraft(gh, {
      version,
      sha: head(),
      notesFile: join(APP, `notes-${version}.md`),
      inCi: !!process.env.GITHUB_ACTIONS
    })
  )

function upload(id, version, files) {
  step('Uploading to the draft (nobody but the maintainers can see it)')
  const paths = files.map((f) => join(DIST, f.name))
  onGithub(() => uploadMac(gh, id, { version, sha: head(), paths, files }))
  console.log(`  ${files.length} files, checked ✓`)
}

function publish(id, version, files) {
  step(`Publishing${isBeta(version) ? ' (prerelease / beta channel)' : ''}`)
  const latest = onGithub(() =>
    publishDraft(gh, id, { version, sha: head(), files, wait: () => spawnSync('sleep', ['10']) })
  )
  console.log(
    isBeta(version)
      ? `\n  Released ${version} to the beta channel (prerelease). Latest is still ${latest}.\n`
      : `\n  Released ${version}, notarized and flagged latest.\n`
  )
}

/**
 * Mirror the Mac update feed onto the "windows-beta" release. That release only
 * hosts SuperAgent-Setup.exe for the landing page, but GitHub lists it FIRST in
 * releases.atom, and installs up to 2.1.6 (no non-version tag filter) with beta
 * updates on take the first entry as "the newest release". Without a current
 * latest-mac.yml there they either fail with a 404 or are told an old version is
 * the newest (2026-12-11/12). The .exe is never touched.
 *
 * It is public, so only ever after `publish`.
 */
function mirror(version, { download }) {
  try {
    gh(['release', 'view', MIRROR_TAG, '--json', 'assets'])
  } catch {
    console.log(`  (no ${MIRROR_TAG} release — nothing to mirror)`)
    return
  }
  step(`Mirroring the Mac update feed onto ${MIRROR_TAG}`)
  const names = macFiles(version)
  const patterns = names.flatMap((n) => ['--pattern', n])
  if (download)
    runLoud('gh', ['release', 'download', `v${version}`, '--dir', DIST, '--clobber', ...patterns])
  // The feed last: it must never name a zip that is not there yet.
  const [feed, ...rest] = names.map((n) => join(DIST, n))
  runLoud('gh', ['release', 'upload', MIRROR_TAG, ...rest, '--clobber'])
  runLoud('gh', ['release', 'upload', MIRROR_TAG, feed, '--clobber'])
  // Keep older versioned downloads: publishing a new feed must not remove
  // assets belonging to an earlier release.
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

// ------------------------------------------------------------------- main

function preflight({ credentials, tagged }) {
  step(`Checking ${credentials ? 'credentials and ' : ''}the working tree`)
  if (credentials) {
    loadEnv()
    checkCredentials()
  }
  checkGitClean()
  const version = readVersion({ tagged })
  console.log(`  releasing ${version}`)
  return version
}

const id = process.env.RELEASE_ID
const builtFiles = () => {
  try {
    return JSON.parse(process.env.MAC_FILES ?? '')
  } catch {
    return die('MAC_FILES is not the list the build wrote.')
  }
}

const parts = {
  draft() {
    const version = packageVersion()
    output('version', version)
    run('git', ['fetch', 'origin', '--tags', '--quiet'])
    if (run('git', ['tag', '--list', `v${version}`]).trim()) {
      console.log(`v${version} is already tagged — nothing to release.`)
      output('skip', 'true')
      return
    }
    preflight({ credentials: false })
    output('release-id', draftFor(version))
    console.log('  empty draft made ✓')
  },
  async build() {
    const files = await build(preflight({ credentials: true }))
    output('files', JSON.stringify(files))
    for (const f of files) console.log(`  ${f.sha256}  ${f.name} (${f.size})`)
  },
  'check-draft'() {
    const version = packageVersion()
    onGithub(() =>
      assertOpen(gh, id, { version, sha: head(), draft: process.argv[3] !== 'or-public' })
    )
  },
  upload: () => upload(id, packageVersion(), builtFiles()),
  'upload-windows'() {
    const version = packageVersion()
    const pathOf = (n) => join(DIST, n)
    onGithub(() => uploadWindows(gh, id, { version, sha: head(), pathOf }))
    console.log('  Windows installer added ✓')
  },
  publish: () => publish(id, preflight({ credentials: false, tagged: true }), builtFiles()),
  mirror: () => mirror(packageVersion(), { download: true }),
  discard() {
    const was = onGithub(() => discardDraft(gh, id))
    console.log(`  draft: ${was}`)
    // The one failure "Re-run all jobs" cannot repair: it would find the tag and skip everything.
    if (was === 'public')
      console.log('  The release is out. Use "Re-run failed jobs" for the rest.')
  },

  /** `npm run release`: the whole thing on this Mac. Nothing is on GitHub before the files are verified. */
  async all() {
    checkGh()
    const version = preflight({ credentials: true })
    const files = await build(version)
    const draft = draftFor(version)
    // `die` exits, wherever it is called: do not leave the draft behind.
    process.on('exit', (code) => {
      if (code) console.error(`  draft: ${discardDraft(gh, draft)}`)
    })
    upload(draft, version, files)
    publish(draft, version, files)
    mirror(version, { download: false })
  }
}

const part = process.argv[2] ?? 'all'
if (!Object.hasOwn(parts, part)) die(`There is no part "${part}".`, Object.keys(parts).join(', '))
await parts[part]()
