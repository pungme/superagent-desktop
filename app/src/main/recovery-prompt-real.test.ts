import { describe, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'

/**
 * Opt-in, on a CLONE of the real stores (COVE_PERF_DATA, never the shared copy: opening migrates it):
 * the state block each Conductor really gets for a run of messages, section by section.
 * BLOCK_OUT writes what was measured as JSON.
 */
const DATA = process.env.COVE_PERF_DATA
vi.mock('electron', () => ({
  app: { getPath: () => process.env.COVE_PERF_DATA, on: () => undefined, isPackaged: false, getVersion: () => '0' },
  ipcMain: { handle: () => undefined, on: () => undefined },
  BrowserWindow: { getAllWindows: () => [] },
  nativeTheme: {},
  shell: {},
  dialog: {}
}))
vi.mock('./util', async (o) => ({ ...(await o<object>()), broadcastToWindows: () => undefined }))

const measurements = vi.hoisted(() => [] as { before: number; after: number }[])
vi.mock('../shared/conductor-state-block', async original => {
  const actual = await original<typeof import('../shared/conductor-state-block')>()
  return { ...actual, buildStateBlock: (input: Parameters<typeof actual.buildStateBlock>[0]) => {
    const result = actual.buildStateBlock(input)
    measurements.push({ before: actual.buildStateBlock({ ...input, changesOnly: false }).text.length, after: result.text.length })
    return result
  } }
})
describe.skipIf(!DATA)('recovery prompt sizes on a data-copy clone', () => {
  it('renders', async () => {
    const store = await import('./store')
    store.initStore()
    const { conductorTurnPrefix } = await import('./conductor-tools')
    const out: Record<string, unknown> = {}
    const rows = store
      .getDb()
      .prepare('SELECT name, conductorChatId AS id FROM workspaces WHERE conductorChatId IS NOT NULL')
      .all() as { name: string; id: string }[]
    for (const w of rows) {
      measurements.length = 0
      for (const m of ['hello', 'somehow', 'why is everything super slow?', 'and the picture?', 'please answer'])
        conductorTurnPrefix(w.id, m)
      out[w.name] = [...measurements]
    }
    if (process.env.BLOCK_OUT) writeFileSync(process.env.BLOCK_OUT, JSON.stringify(out))
    expect(rows.length).toBeGreaterThan(0)
  }, 120_000)
})
