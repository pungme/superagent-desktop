import { execFile } from 'child_process'
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { ipcMain } from 'electron'
import { nextOffList, offListPlist, type OffList } from '../shared/sim-light'
import { onStarting } from './sim-gate'
import { kvGet, kvSet } from './store'
import { healthLog } from './health'

/**
 * Keeps simulators light (shared/sim-light.ts says what stays off and why). A simulator's own launchd runs on the
 * Mac and reads its switched-off services from a file beside its log when it boots, so writing that file before the
 * boot costs nothing and needs no second boot. The folder is emptied when the Mac restarts, and the file with it: it
 * is written before every boot that goes through Superagent (its tools, the pane, an agent's own `simctl boot`).
 * One that is running is never touched: its launchd would write its own copy over ours.
 */
const ON_KEY = 'sim.light'
const MINE_KEY = 'sim.light.mine'
const UDID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/

export const lightOn = (): boolean => kvGet(ON_KEY) !== '0'

function mineAll(): Record<string, string[]> {
  try {
    return (JSON.parse(kvGet(MINE_KEY) ?? '{}') as Record<string, string[]>) ?? {}
  } catch {
    return {}
  }
}

/** The file as it is; null when it is there but cannot be read (then it is left alone). */
function readList(file: string): Promise<OffList | null> {
  if (!existsSync(file)) return Promise.resolve({})
  return new Promise((resolve) =>
    execFile('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { timeout: 5000 }, (e, out) => {
      try {
        const v = e ? null : (JSON.parse(String(out)) as OffList)
        resolve(v && Object.values(v).every((x) => typeof x === 'boolean') ? v : null)
      } catch {
        resolve(null)
      }
    })
  )
}

/** Before a boot. Never throws: a simulator that stays heavy is better than one that does not start. */
export async function lighten(udid: string, root = '/private/var/tmp'): Promise<void> {
  const id = udid.toUpperCase()
  if (process.platform !== 'darwin' || !UDID.test(id)) return
  try {
    const dir = join(root, `com.apple.CoreSimulator.SimDevice.${id}`)
    const file = join(dir, 'disabled.plist')
    const all = mineAll()
    // After a restart of the Mac the file is gone and nothing in it is ours any more.
    const now = await readList(file)
    if (!now) return
    const mine = (all[id] ?? []).filter((l) => l in now)
    const next = nextOffList(now, mine, lightOn())
    if (next.changed) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const tmp = `${file}.superagent`
      writeFileSync(tmp, offListPlist(next.list), { mode: 0o644 })
      renameSync(tmp, file)
    }
    if (next.mine.join() !== (all[id] ?? []).join()) {
      if (next.mine.length) all[id] = next.mine
      else delete all[id]
      kvSet(MINE_KEY, JSON.stringify(all))
    }
  } catch (e) {
    healthLog(`simulator ${id.slice(0, 8)}: could not be made light: ${String(e).slice(0, 120)}`)
  }
}

export function registerSimLight(): void {
  onStarting(lighten)
  ipcMain.handle('sim:light', () => lightOn())
  ipcMain.handle('sim:light-set', (_e, on: unknown) => {
    kvSet(ON_KEY, on ? '1' : '0')
    return lightOn()
  })
}
