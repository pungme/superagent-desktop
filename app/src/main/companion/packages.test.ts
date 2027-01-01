import { describe, expect, it, vi } from 'vitest'
vi.mock('./rpc', () => ({}))
import { agentsRpc } from './agents-rpc'
import { appsRpc } from './apps-rpc'
import { buildsRpc } from './builds-rpc'
import { historyRpc } from './history-rpc'
import { listsRpc } from './lists-rpc'
import { macSettingsRpc } from './mac-settings-rpc'
import { panelsRpc } from './panels-rpc'
import { packageLevels } from './packages'

describe('the phone work packages', () => {
  it('leaves every method that is not its own to the rest of rpc.ts', async () => {
    for (const answer of [agentsRpc, historyRpc, listsRpc, panelsRpc, macSettingsRpc, buildsRpc, (m: string, p: unknown) => appsRpc(m, p, 'x')])
      expect(await answer('tree.list', undefined)).toBeNull()
  })
  it('tells the phone only of packages that answer something', () => {
    for (const level of Object.values(packageLevels() ?? {})) expect(level).toBeGreaterThan(0)
  })
})
