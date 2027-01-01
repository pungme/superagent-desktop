import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { desktopRepository, publicationReader } from './wait-publication'

const version = '2.1.39-beta.1'
const repository = 'owner/desktop'
const raw = {
  tag_name: `v${version}`,
  html_url: `https://github.com/${repository}/releases/tag/v${version}`,
  draft: false,
  published_at: '2027-01-01T10:00:00Z',
  assets: [
    {
      name: 'app.dmg',
      size: 20,
      state: 'uploaded',
      browser_download_url: `https://github.com/${repository}/releases/download/v${version}/app.dmg`
    }
  ]
}

describe('exact GitHub publication evidence', () => {
  it.each([
    ['draft', { ...raw, draft: true }, 'draft'],
    ['published', raw, 'published'],
    ['tag only / missing', null, undefined],
    ['offline', null, undefined],
    ['lower', { ...raw, tag_name: 'v2.1.38' }, undefined],
    ['higher', { ...raw, tag_name: 'v3.0.0-beta.1' }, undefined],
    ['no download', { ...raw, assets: [] }, 'unavailable'],
    ['no date', { ...raw, published_at: null }, 'unavailable'],
    [
      'different repo',
      { ...raw, html_url: 'https://github.com/other/app/releases/tag/v2.1.39-beta.1' },
      undefined
    ],
    ['malformed', 'oops', undefined]
  ])('%s', async (_label, payload, state) => {
    const run = vi.fn(async () => (payload === null ? null : JSON.stringify(payload)))
    const read = publicationReader(run)
    expect((await read(repository, version, 1_000))?.state).toBe(state)
    expect(run).toHaveBeenCalledExactlyOnceWith('gh', [
      'api',
      `repos/${repository}/releases/tags/v${version}`
    ])
  })
  it('deduplicates concurrent and cached lookups, including failures; expires and isolates repositories', async () => {
    const run = vi.fn(async () => null)
    const read = publicationReader(run)
    await Promise.all(Array.from({ length: 20 }, () => read(repository, version, 1_000)))
    await read(repository, version, 179_000)
    expect(run).toHaveBeenCalledTimes(1)
    await read(repository, version, 181_000)
    await read('other/desktop', version, 181_000)
    expect(run).toHaveBeenCalledTimes(3)
  })
  it('does not request ambiguous versions or repositories', async () => {
    const run = vi.fn(async () => null)
    const read = publicationReader(run)
    expect(await read(repository, 'beta.1')).toBeNull()
    expect(await read(null, version)).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })
  it('does not combine repositories or pick one by its tags', async () => {
    const run = vi.fn(async () => 'git@github.com:owner/desktop.git\n')
    expect(await desktopRepository(['/missing/one', '/missing/two'], run)).toBeNull()
    expect(run).not.toHaveBeenCalled()
    expect(await desktopRepository(['/missing/one'], run)).toBe(repository)
  })
})

it('selects the configured desktop download repository among several repos; ambiguity is unknown', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wait-repos-'))
  const run = vi.fn(async () => null)
  try {
    const desktop = join(root, 'desktop')
    const other = join(root, 'other')
    await mkdir(join(desktop, 'app'), { recursive: true })
    await mkdir(other)
    await writeFile(
      join(desktop, 'app/electron-builder.yml'),
      'publish:\n  provider: github\n  owner: owner\n  repo: downloads\n'
    )
    expect(await desktopRepository([desktop, other], run)).toBe('owner/downloads')
    await writeFile(
      join(other, 'electron-builder.yml'),
      'publish:\n  provider: github\n  owner: other\n  repo: downloads\n'
    )
    expect(await desktopRepository([desktop, other], run)).toBeNull()
    await writeFile(join(desktop, 'app/electron-builder.yml'), 'publish:\n  provider: github\n')
    expect(await desktopRepository([desktop], run)).toBeNull()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
