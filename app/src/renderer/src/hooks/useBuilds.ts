import { useEffect, useState } from 'react'
import type { BuildsPage } from '../../../shared/builds'

/** The project's page as main knows it: undefined before the first answer, null while never looked at. */
export function useBuilds(workspaceId: string): BuildsPage | null | undefined {
  const [got, setGot] = useState<{ of: string; page: BuildsPage | null }>()
  useEffect(() => {
    let alive = true
    const read = (): void => {
      void window.cove.buildsGet(workspaceId).then((page) => {
        if (alive) setGot({ of: workspaceId, page })
      })
    }
    read()
    const off = window.cove.onBuildsChanged((p) => {
      if (p.workspaceId === workspaceId) read()
    })
    // Asking is what makes main look again once its answer is old (main/builds.ts).
    const t = setInterval(read, 30_000)
    return () => {
      alive = false
      off()
      clearInterval(t)
    }
  }, [workspaceId])
  return got?.of === workspaceId ? got.page : undefined
}
