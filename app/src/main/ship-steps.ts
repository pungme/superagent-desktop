import { SHIP_CHECK_ID } from '../shared/ship-check'
import { registerAppSteps } from './user-app-steps'

/** What Ship check does itself around a start (docs/agent-notes/ship-check.md). The work is in ship-check.ts, loaded when it is needed. */
export function registerShipSteps(): void {
  registerAppSteps(SHIP_CHECK_ID, {
    begin: async (a, given) => (await import('./ship-check')).beginShipCheck(a.id, given),
    apart: async (id, item) => (await import('./ship-check')).fixShipProblem(id, item),
    lines: async (paths) => (await import('./ship-check')).shipTiles(paths)
  })
}
