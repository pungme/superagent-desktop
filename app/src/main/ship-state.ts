/**
 * What main knows of each conversation's running Ship check: what it is about, what the person allowed, and
 * whether it was stopped. The limits are judged by this and never by what the app's page or its agent says.
 */
import type { WebContents } from 'electron'
import type { Bound } from '../shared/ship-limits'
import { kvGet, kvSet } from './store'

export interface ShipState extends Bound {
  check: string
  appId: string
  /** What kind of app main took it for. */
  kind?: string
  /** The name on the cards. */
  name: string
  /** The project's folder, and the app's own in it. */
  folder?: string
  at?: string
  /** The one start command, read from package.json by main, and the script it runs. */
  run?: string
  runs?: string
  /** The start command when it runs more than the app: the person is asked, and told what. */
  asksRun?: string
  /** Files with keys or passwords are in git: what git shows of files is asked for. */
  secrets?: boolean
  /** The address that was given, without what stands after ?. */
  start?: string
  // From here on only while Superagent runs.
  /** The address as it was given. */
  full?: string
  partition: string
  running: boolean
  stopped: boolean
  /** One higher each time it ends: what began before stops at its next step. */
  round: number
  cut: AbortController
  asking?: Promise<void>
  /** Time spent waiting for the person's answers, in ms. */
  waited: number
  /** The person's answer for pressing in the simulator: a yes of its own. */
  simYes?: boolean
  /** Nobody can tell whose program answers at the address, so the card names the address and not the project. */
  unsure?: boolean
  /** The project that other programs on this Mac have to belong to, to be read from. */
  home?: string
  /** The start address is being opened: it may send on to the app's real one. */
  opening?: boolean
  wc?: WebContents
  /** Hosts the open page gets data from, seen by the session. */
  hosts: Set<string>
  /** The last answer for the page itself. */
  doc?: { url: string; status: number }
  /** What was held back, since when. */
  held: { ts: number; what: string; host: string; kind: 'other' | 'own' | 'socket' | 'near' | 'page' | 'file' | 'window' }[]
  told: number
  plain: Set<string>
  /** Said under "Not checked" already. */
  named: Set<string>
  /** Buttons seen on the opened pages, and those that were pressed. */
  buttons: Set<string>
  pressed: Set<string>
  /** The button a call that is under way presses. */
  pressing?: string
}
const states = new Map<string, ShipState>()
const KEPT = ['check', 'appId', 'name', 'kind', 'live', 'origin', 'folder', 'at', 'run', 'runs', 'asksRun', 'secrets', 'start'] as const
let visitor = 0

export function newShipState(chatId: string, s: Pick<ShipState, 'check' | 'appId' | 'name' | 'live'> & Partial<ShipState>): ShipState {
  const now: ShipState = { partition: `ship-check-${++visitor}`, running: false, stopped: false, waited: 0, round: 0, cut: new AbortController(), hosts: new Set(), held: [], told: 0, plain: new Set(), named: new Set(), buttons: new Set(), pressed: new Set(), ...s }
  states.set(chatId, now)
  keepShipState(chatId, now)
  return now
}
export function keepShipState(chatId: string, s: ShipState): void {
  try {
    kvSet(`shipCheck.${chatId}`, JSON.stringify(Object.fromEntries(KEPT.map((k) => [k, s[k]]))))
  } catch {
    // After a restart the check is begun again, then.
  }
}
/** After a restart what it is about is known still; a yes to sending is not. */
export function shipState(chatId: string): ShipState | undefined {
  const have = states.get(chatId)
  if (have) return have
  try {
    const k = JSON.parse(kvGet(`shipCheck.${chatId}`) ?? 'null') as ShipState | null
    return k?.check && k.appId ? newShipState(chatId, k) : undefined
  } catch {
    return undefined
  }
}
