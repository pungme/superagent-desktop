/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JS */
/**
 * A release on GitHub, from draft to public. release.mjs runs these; the tests run them against a
 * stand-in `gh` (src/main/release-github.test.ts).
 *
 * The files go up to a DRAFT: only people who can push see one, it has no tag, and the updater never
 * reads it. Making it public is one call, so nobody ever sees half a release. That call is in
 * `publishDraft`, and in the workflow the job that runs it needs every check to have passed.
 *
 * `gh(args)` runs the GitHub CLI and returns what it printed; it throws when gh fails.
 */

export const MIRROR_TAG = 'windows-beta'
const BOT = 'github-actions[bot]'

/** A version with a prerelease tag (1.9.0-beta.2) is a beta. */
export const isBeta = (version) => version.includes('-')

export const macFiles = (version) => [
  'latest-mac.yml',
  `SuperAgent-${version}-arm64-mac.zip`,
  `SuperAgent-${version}-arm64-mac.zip.blockmap`,
  'SuperAgent.dmg',
  'SuperAgent.dmg.blockmap'
]
export const WINDOWS_FILES = ['SuperAgent-Setup.exe', 'SuperAgent-Setup.exe.blockmap', 'latest.yml']

const REPO = 'repos/{owner}/{repo}'
const readRelease = (gh, id) => {
  if (!/^\d+$/.test(String(id ?? ''))) throw new Error('No release id was given.')
  return JSON.parse(gh(['api', `${REPO}/releases/${id}`]))
}

/** An empty draft for this version and commit; the id of it. */
export function makeDraft(gh, { version, sha, notesFile, inCi }) {
  const tag = `v${version}`
  // Two drafts for one tag, and `gh release upload` may pick either.
  const left = JSON.parse(gh(['api', `${REPO}/releases?per_page=100`])).filter(
    (r) => r.draft && r.tag_name === tag
  )
  for (const r of left) {
    // One a run of ours left behind (its machine died before it could clean up). Never a person's.
    if (!inCi || r.author?.login !== BOT)
      throw new Error(`There is already a draft for ${tag} (${r.html_url}). Delete it first.`)
    gh(['api', '-X', 'DELETE', `${REPO}/releases/${r.id}`])
  }
  const made = JSON.parse(
    gh([
      'api',
      `${REPO}/releases`,
      '-f',
      `tag_name=${tag}`,
      // The commit that is built, whichever branch it is on: left to itself GitHub tags the
      // default branch's tip, which is not what a release branch built.
      '-f',
      `target_commitish=${sha}`,
      '-f',
      `name=Superagent ${version}`,
      '-F',
      `body=@${notesFile}`,
      '-F',
      'draft=true',
      '-F',
      `prerelease=${isBeta(version)}`
    ])
  )
  if (!made.id || made.draft !== true) throw new Error('GitHub did not answer with a draft.')
  return made.id
}

/** Stops a job at its start when what it would upload to is gone, not after ten minutes of building. */
export function assertOpen(gh, id, { version, sha, draft }) {
  let r
  try {
    r = readRelease(gh, id)
  } catch {
    throw new Error(
      `The draft of v${version} is gone: it is removed when a part of the run fails. ` +
        'Use "Re-run all jobs", not "Re-run failed jobs".'
    )
  }
  if (r.tag_name !== `v${version}`)
    throw new Error(`Release ${id} is ${r.tag_name}, not v${version}.`)
  if (r.target_commitish !== sha)
    throw new Error(`The draft of v${version} is for ${r.target_commitish}, not for ${sha}.`)
  if (draft && r.draft !== true) throw new Error(`v${version} is already public.`)
  return r
}

/**
 * Every Mac file is there, whole, and the very file that was verified after notarizing (`files`: name,
 * size and sha256 of each); beside them only Windows' own.
 */
export function assertMacFiles(release, version, files) {
  const want = macFiles(version)
  const names = (files ?? []).map((f) => f.name)
  if (JSON.stringify([...names].sort()) !== JSON.stringify([...want].sort()))
    throw new Error(`The build named the wrong files: ${names.join(', ') || 'none'}.`)
  for (const f of files) {
    const a = release.assets.find((x) => x.name === f.name)
    if (!a) throw new Error(`${f.name} is missing from the draft.`)
    if (a.state !== 'uploaded' || a.size !== f.size)
      throw new Error(`${f.name} is not whole: ${a.size} of ${f.size} bytes, ${a.state}.`)
    if (a.digest && a.digest !== `sha256:${f.sha256}`)
      throw new Error(`${f.name} is not the file that was built: ${a.digest}.`)
  }
  const known = [...want, ...WINDOWS_FILES]
  const extra = release.assets.map((a) => a.name).filter((n) => !known.includes(n))
  if (extra.length) throw new Error(`Files that do not belong in the release: ${extra.join(', ')}.`)
}

/** The Mac files into the draft (`paths` in any order), and a look that they arrived. */
export function uploadMac(gh, id, { version, sha, paths, files }) {
  assertOpen(gh, id, { version, sha, draft: true })
  gh(['release', 'upload', `v${version}`, ...paths, '--clobber'])
  assertMacFiles(readRelease(gh, id), version, files)
}

/** The Windows files, into the draft or the release it has become. The feed goes last: an installed
 *  app that reads it finds the installer it names. */
export function uploadWindows(gh, id, { version, sha, pathOf }) {
  assertOpen(gh, id, { version, sha, draft: false })
  const tag = `v${version}`
  gh(['release', 'upload', tag, ...WINDOWS_FILES.slice(0, 2).map(pathOf), '--clobber'])
  gh(['release', 'upload', tag, pathOf('latest.yml'), '--clobber'])
}

/** GitHub drops a connection now and then; asking again changes nothing. */
function readAgain(read, wait) {
  for (let attempt = 1; ; attempt++) {
    try {
      return read()
    } catch (e) {
      if (attempt === 3) throw e
      wait()
    }
  }
}

/**
 * Public. The only place that makes a release public.
 *
 * A release that is public already, for this very commit and with these files, is only checked again:
 * the run before this one got that far and lost its connection, and what comes after it (the feed for
 * older betas, the site's Windows link) still has to run. "Re-run failed jobs" does that.
 *
 * A beta is a prerelease, never latest, so only clients with allowPrerelease pick it up. A stable
 * release must be latest, or the updater asks GitHub for the latest release, is told an older tag,
 * and reaches nobody: how 1.7.23 and 1.7.24 shipped to no one.
 */
export function publishDraft(gh, id, { version, sha, files, wait = () => {} }) {
  const open = assertOpen(gh, id, { version, sha, draft: false })
  assertMacFiles(open, version, files)
  const beta = isBeta(version)
  if (open.draft)
    gh([
      'api',
      '-X',
      'PATCH',
      `${REPO}/releases/${id}`,
      '-F',
      'draft=false',
      '-F',
      `prerelease=${beta}`,
      '-f',
      `make_latest=${!beta}`
    ])
  const r = readAgain(() => readRelease(gh, id), wait)
  if (r.draft || r.prerelease !== beta || r.tag_name !== `v${version}`)
    throw new Error(
      `v${version} is not published as it should be: ${JSON.stringify({ draft: r.draft, prerelease: r.prerelease, tag: r.tag_name })}`
    )
  // gh's `release view --json isLatest` field doesn't exist on older gh builds;
  // ask the API which release GitHub actually serves as latest instead.
  const latest = readAgain(
    () => gh(['api', `${REPO}/releases/latest`, '-q', '.tag_name']).trim(),
    wait
  )
  if (beta && latest === `v${version}`)
    throw new Error(
      `v${version} is a beta but GitHub marked it latest: stable users would be pushed a prerelease.\n` +
        `  Fix: gh release edit v${version} --prerelease --latest=false`
    )
  if (!beta && latest !== `v${version}`)
    throw new Error(
      `v${version} is public but GitHub did not mark it latest (latest=${latest}): users will not be offered it.\n` +
        `  Fix: gh release edit v${version} --latest`
    )
  return latest
}

/** The draft of a run that did not make it. A public release is never touched. */
export function discardDraft(gh, id) {
  let r
  try {
    r = readRelease(gh, id)
  } catch (e) {
    if (/404|not found/i.test(`${e.message}${e.stderr ?? ''}`)) return 'gone'
    throw e
  }
  if (r.draft !== true) return 'public'
  gh(['api', '-X', 'DELETE', `${REPO}/releases/${id}`])
  return 'removed'
}
