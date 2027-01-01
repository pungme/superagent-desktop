import { z } from 'zod'
import { createWorkspace, getFullTree, listSpaces } from '../store'

export const workspaceAdd = z.object({
  groupId: z.string().min(1),
  name: z.string().min(1).max(120),
  path: z.string().min(1).max(4000),
  spaceId: z.string().min(1).optional()
})

/** `dir` has already passed the RPC's folder access check. Never move an existing project. */
export function addPhoneWorkspace(
  params: z.infer<typeof workspaceAdd>,
  dir: string
): { workspaceId: string } | { error: string } {
  const tree = getFullTree()
  const existing = tree.flatMap((g) => g.workspaces).find((w) => w.path === dir)
  if (existing) return { workspaceId: existing.id }
  if (!tree.some((g) => g.id === params.groupId))
    return { error: 'That project group no longer exists. Choose a group and try again.' }
  if (params.spaceId && !listSpaces().some((s) => s.id === params.spaceId))
    return { error: 'That workspace no longer exists. Choose a workspace and try again.' }
  return {
    workspaceId: createWorkspace(params.groupId, params.name, dir, params.spaceId)
  }
}
