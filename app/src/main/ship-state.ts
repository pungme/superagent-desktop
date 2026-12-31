/**
 * What main knows of each conversation's running Ship check: what it is about, what the person allowed, and
 * whether it was stopped. The limits are judged by this and never by what the app's page or its agent says.
 */
import type { WebContents } from 'electron'
import type { Bound } from '../shared/ship-limits'
import { newLedger, type Ledger, type Shown, type Target } from './ship-ledger'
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
  /** Requests that are being judged: whose program is there, and what the person says. */
  judging: Set<Promise<unknown>>
  /** What the open page asked for and has no answer to yet, by request. */
  flying: Map<number, string>
  /** What once took longer than the wait, such as an answer that never ends: not waited for again. */
  slow: Set<string>
  /** Time spent waiting for the person's answers, in ms. */
  waited: number
  /** The person's answer for pressing in the simulator: a yes of its own. */
  simYes?: boolean
  /** Nobody can tell whose program answers at the address, so the card names the address and not the project. */
  unsure?: boolean
  /** The project that other programs on this Mac have to belong to, to be read from. */
  home?: string
  /** It read from a program that could be another one on this Mac. */
  mayHaveRead?: boolean
  /** Elements that listen for a press, on the page as it was last seen. */
  heard?: string[]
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
  /** What its browser showed, what of it was tried, and every error (ship-ledger.ts). */
  ledger: Ledger
  /** Of the call that is under way: what it presses, and the page before it. */
  pressing?: Target
  /** What has the focus is a link: Return follows it as the key goes down. */
  link?: boolean
  shown?: Shown
  /** Problems main found while the agent went on, by what they are: how often tried and seen. */
  found: Map<string, { id: string; seen: number }>
  /** How many of them are only doubts, for "Not checked". */
  doubts: number
  acts: Map<string, number>
  /** The last tool, for what goes wrong after it. */
  last?: { ts: number; key: string; name: string; steps: string[]; pressed: boolean; guessed: boolean }
  /** Begun before Superagent was started again: what was seen then is not known any more. */
  again?: boolean
  /** Handed in as over. What is opened after it takes the verdict back. */
  whole?: boolean
}
const states = new Map<string, ShipState>()
const KEPT = ['check', 'appId', 'name', 'kind', 'live', 'origin', 'folder', 'at', 'run', 'runs', 'asksRun', 'dev', 'secrets', 'start'] as const
let visitor = 0

export function newShipState(chatId: string, s: Pick<ShipState, 'check' | 'appId' | 'name' | 'live'> & Partial<ShipState>): ShipState {
  const now: ShipState = { partition: `ship-check-${++visitor}`, running: false, stopped: false, waited: 0, round: 0, cut: new AbortController(), hosts: new Set(), held: [], told: 0, plain: new Set(), named: new Set(), judging: new Set(), flying: new Map(), slow: new Set(), ledger: newLedger(), found: new Map(), doubts: 0, acts: new Map(), ...s }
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
    return k?.check && k.appId ? newShipState(chatId, { ...k, again: true }) : undefined
  } catch {
    return undefined
  }
}
