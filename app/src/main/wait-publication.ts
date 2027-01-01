import { readFile } from 'fs/promises'
import { join } from 'path'
import { loadAll } from 'js-yaml'
import { desktopVersion, type DesktopPublication } from '../shared/agent-wait'

export type ReleaseRun = (cmd: string, args: string[], cwd?: string) => Promise<string | null>
const TTL = 3 * 60_000
const repositoryName = (s: unknown): s is string =>
  typeof s === 'string' && /^[\w.-]+\/[\w.-]+$/.test(s)

/** A configured GitHub download destination, not a local tag or a repository-name guess. */
export async function desktopRepository(repos: string[], run: ReleaseRun): Promise<string | null> {
  const configured = new Set<string>()
  for (const repo of repos) {
    for (const file of ['electron-builder.yml', 'app/electron-builder.yml']) {
      try {
        const docs: { publish?: unknown }[] = []
        loadAll(await readFile(join(repo, file), 'utf8'), (doc) => {
          if (doc && typeof doc === 'object') docs.push(doc as { publish?: unknown })
        })
        for (const doc of docs) {
          const entries = Array.isArray(doc?.publish) ? doc.publish : [doc?.publish]
          for (const value of entries) {
            const p = value as { provider?: string; owner?: string; repo?: string } | null
            if (
              p?.provider === 'github' &&
              typeof p.owner === 'string' &&
              typeof p.repo === 'string' &&
              repositoryName(`${p.owner}/${p.repo}`)
            )
              configured.add(`${p.owner}/${p.repo}`)
          }
        }
      } catch {
        /* No usable publication configuration. */
      }
    }
  }
  if (configured.size) return configured.size === 1 ? [...configured][0] : null
  if (repos.length !== 1) return null
  const origin = (await run('git', ['-C', repos[0], 'remote', 'get-url', 'origin']))?.trim()
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(
    origin ?? ''
  )
  return match?.[1] ?? null
}

/** Exact-tag lookups, including failures, share a bounded cache and in-flight request. */
export function publicationReader(
  run: ReleaseRun
): (
  repository: string | null,
  version: string,
  now?: number
) => Promise<DesktopPublication | null> {
  const cache = new Map<string, { at: number; value: Promise<DesktopPublication | null> }>()
  return async (repository, version, now = Date.now()) => {
    const normalized = desktopVersion(version)
    if (!repositoryName(repository) || !normalized) return null
    const key = `${repository.toLowerCase()}@${normalized}`
    const hit = cache.get(key)
    if (hit && now - hit.at >= 0 && now - hit.at < TTL) return hit.value
    const value = (async (): Promise<DesktopPublication | null> => {
      const raw = await run('gh', ['api', `repos/${repository}/releases/tags/v${normalized}`])
      if (raw == null) return null
      try {
        const r = JSON.parse(raw)
        const url = `https://github.com/${repository}/releases/tag/v${normalized}`
        if (
          r.tag_name !== `v${normalized}` ||
          r.html_url?.toLowerCase() !== url.toLowerCase() ||
          typeof r.draft !== 'boolean'
        )
          return null
        const artifact = Array.isArray(r.assets)
          ? r.assets.find(
              (a: {
                state?: string
                size?: number
                name?: string
                browser_download_url?: string
              }) =>
                a.state === 'uploaded' &&
                (a.size ?? 0) > 0 &&
                typeof a.browser_download_url === 'string' &&
                a.browser_download_url.startsWith(
                  `https://github.com/${repository}/releases/download/v${normalized}/`
                ) &&
                /\.(?:dmg|zip|exe|msi|AppImage|deb|rpm|tar\.gz)$/i.test(a.name ?? '')
            )
          : null
        const published =
          !r.draft &&
          typeof r.published_at === 'string' &&
          Number.isFinite(Date.parse(r.published_at)) &&
          artifact
        return {
          repository,
          version: normalized,
          checkedAt: now,
          state: r.draft ? 'draft' : published ? 'published' : 'unavailable',
          ...(published
            ? { artifact: artifact.browser_download_url, publishedAt: r.published_at }
            : {})
        }
      } catch {
        return null
      }
    })().catch(() => null)
    cache.delete(key)
    cache.set(key, { at: now, value })
    if (cache.size > 256) cache.delete(cache.keys().next().value!)
    return value
  }
}
