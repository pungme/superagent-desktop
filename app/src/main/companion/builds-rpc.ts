import { z } from 'zod'
import type { BuildsMethod, WireBuildsProjects } from '../../shared/companion-protocol'
import { buildsNow, buildsOf, projectsWithBuilds } from '../builds'
import type { RpcResult } from './rpc'

/**
 * The Builds page on the phone, read-only: the same facts and the same rule for which projects have it as
 * the Mac's tab (shared/builds.ts). `BUILDS_LEVEL` is `WireMachine.packages.builds`; a phone without it, or
 * a Mac from before, shows nothing of it.
 */
export const BUILDS_LEVEL: number = 1

const project = z.object({ workspaceId: z.string().min(1).max(200) })

/** The answer to one of these methods, or null when the method is another's. */
export async function buildsRpc(method: string, params: unknown): Promise<RpcResult | null> {
  switch (method as BuildsMethod) {
    case 'builds.projects':
      return { ok: true, result: projectsWithBuilds() satisfies WireBuildsProjects }
    case 'builds.get': {
      const p = project.safeParse(params)
      if (!p.success) return { ok: false, error: { code: 'bad-params', message: p.error.message } }
      // What is kept comes at once, and a look starts behind it when it is old; the phone asks again.
      const page = buildsOf(p.data.workspaceId) ?? (await buildsNow(p.data.workspaceId))
      return { ok: true, result: { page } }
    }
    default:
      return null
  }
}
