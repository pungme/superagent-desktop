import { expect, it } from 'vitest'
import { SOFT_RECHECK_MS, checkWait, waitAction, type WaitFacts } from './agent-wait'

it('a draft and unrelated higher tag do not publish the wanted version', () => {
  const facts = {
    now: 1_000,
    agent: () => 'working',
    desktopTags: ['v3.0.0-beta.1', 'v2.1.38'],
    desktopRepository: 'owner/desktop',
    desktopRelease: {
      repository: 'owner/desktop',
      version: '2.1.39-beta.1',
      state: 'draft',
      checkedAt: 1_000
    },
    testflight: null,
    installed: '2.1.38'
  } as WaitFacts
  expect(
    checkWait({ kind: 'release', product: 'desktop', version: '2.1.39-beta.1' }, facts)
  ).toEqual({ status: 'open' })
})

const version = '2.1.39-beta.1'
const release = { kind: 'release', product: 'desktop', version } as const
const base: WaitFacts = {
  now: 1_000,
  agent: () => 'working',
  installed: null,
  testflight: null,
  desktopRepository: 'owner/desktop'
}
const published = {
  repository: 'owner/desktop',
  version,
  state: 'published' as const,
  checkedAt: 1_000,
  publishedAt: '2027-01-01T10:00:00Z',
  artifact: 'https://github.com/owner/desktop/releases/download/v2.1.39-beta.1/app.dmg'
}

it('only exact publication clears the wait and says published, not installed', () => {
  expect(checkWait(release, { ...base, desktopRelease: published })).toEqual({
    status: 'met',
    what: `${version} was published in owner/desktop (verified 1970-01-01T00:00:01.000Z; ${published.artifact})`
  })
})
it.each(['2.1.38', '2.1.40-beta.1', '3.0.0-beta.1', '2.1.39'])(
  'publication of %s is not publication of the wanted version',
  (other) => {
    expect(
      checkWait(release, { ...base, desktopRelease: { ...published, version: other } })
    ).toEqual({ status: 'unknown' })
  }
)
it.each([null, undefined])('offline or tag-only evidence is unknown', (desktopRelease) => {
  expect(checkWait(release, { ...base, desktopTags: [`v${version}`], desktopRelease })).toEqual({
    status: 'unknown'
  })
})
it('installed-only never proves publication; exact install clears only an install wait', () => {
  const facts = { ...base, installed: version }
  expect(checkWait(release, facts)).toEqual({ status: 'unknown' })
  expect(checkWait({ kind: 'person_action', what: 'install', version }, facts)).toEqual({
    status: 'met',
    what: `this Mac runs ${version}`
  })
  expect(
    checkWait(
      { kind: 'person_action', what: 'install', version },
      { ...facts, installed: '2.1.38' }
    )
  ).toEqual({ status: 'open' })
})
it.each(['3.0.0-beta.1', '2.1.39', '2.1.39-beta.2'])(
  'running %s, past the wanted version, is unknown: the agent is asked, never told it happened',
  (installed) => {
    const spec = { kind: 'person_action', what: 'install', version } as const
    const check = checkWait(spec, { ...base, installed })
    expect(check).toEqual({ status: 'unknown' })
    expect(waitAction({ spec, text: 'install', since: 0 }, check, SOFT_RECHECK_MS)).toBe('ask')
  }
)
it('wrong repository, ambiguous bare beta, or expired evidence stays unknown', () => {
  for (const facts of [
    { ...base, desktopRepository: 'other/desktop', desktopRelease: published },
    { ...base, now: 200_000, desktopRelease: published }
  ])
    expect(checkWait(release, facts)).toEqual({ status: 'unknown' })
  expect(
    checkWait({ ...release, version: 'beta.1' }, { ...base, desktopRelease: published })
  ).toEqual({ status: 'unknown' })
})
it('a working agent and iOS waits retain their behavior', () => {
  expect(checkWait({ kind: 'agent', agent: '17' }, base)).toEqual({ status: 'open' })
  expect(
    checkWait(
      { kind: 'release', product: 'ios', version: '233' },
      { ...base, testflight: 240, testflightBuilt: [240, 233] }
    )
  ).toEqual({ status: 'met', what: 'Xcode Cloud finished TestFlight build 233' })
})
