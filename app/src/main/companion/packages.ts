import type { WirePackages } from '../../shared/companion-protocol'
import { AGENTS_LEVEL } from './agents-rpc'
import { APPS_LEVEL } from './apps-rpc'
import { BUILDS_LEVEL } from './builds-rpc'
import { HISTORY_LEVEL } from './history-rpc'
import { LISTS_LEVEL } from './lists-rpc'
import { PANELS_LEVEL } from './panels-rpc'
import { MAC_SETTINGS_LEVEL } from './mac-settings-rpc'

/** The packages with something to answer, for WireMachine; undefined while there are none. */
export function packageLevels(): WirePackages | undefined {
  const levels: WirePackages = {
    agents: AGENTS_LEVEL,
    history: HISTORY_LEVEL,
    lists: LISTS_LEVEL,
    panels: PANELS_LEVEL,
    macSettings: MAC_SETTINGS_LEVEL,
    builds: BUILDS_LEVEL,
    apps: APPS_LEVEL
  }
  const on = Object.entries(levels).filter(([, level]) => level > 0)
  return on.length ? Object.fromEntries(on) : undefined
}
