import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import {
  addSpend,
  summarize,
  turnSpend,
  type ProcessTotals,
  type SpendStore,
  type SpendSummary
} from '../shared/key-spend'

/**
 * The spend of API-key accounts, from Superagent's own turns (shared/key-spend.ts says why).
 * Kept in `<userData>/key-spend.json`: numbers only, never a key. No Electron here: the folder and
 * the "changed" signal are handed in (`setupKeySpend`), so it is tested with a temp folder.
 */
let folder: string | null = null
let changed: () => void = () => {}
let store: SpendStore | null = null
/** Each agent process's running totals at its last result. */
const processes = new Map<string, ProcessTotals>()
let pending: ReturnType<typeof setTimeout> | null = null

export function setupKeySpend(dir: string, onChange: () => void): void {
  folder = dir
  changed = onChange
  store = null
}

function file(): string | null {
  return folder ? join(folder, 'key-spend.json') : null
}

function load(): SpendStore {
  if (store) return store
  const f = file()
  try {
    store = f ? (JSON.parse(readFileSync(f, 'utf8')) as SpendStore) : {}
  } catch {
    store = {}
  }
  return store!
}

function save(): void {
  const f = file()
  if (!f || !store) return
  try {
    mkdirSync(dirname(f), { recursive: true })
    writeFileSync(f, JSON.stringify(store), { mode: 0o600 })
  } catch {
    // Not worth failing a turn over.
  }
}

/** A Claude event of a process running on API-key account `accountId`. */
export function recordKeyTurn(
  accountId: string,
  processId: string,
  event: Record<string, unknown>,
  at = Date.now()
): void {
  const turn = turnSpend(event, processes.get(processId) ?? null)
  if (!turn) return
  processes.set(processId, turn.totals)
  if (!turn.tokens && !turn.costUsd) return
  store = addSpend(load(), accountId, at, turn.tokens, turn.costUsd)
  save()
  // Every window's Account lists read the new numbers; at most once every 2 s.
  if (!pending)
    pending = setTimeout(() => {
      pending = null
      changed()
    }, 2000)
}

/** The process ended: its totals start again from nothing in the next one. */
export function forgetKeyProcess(processId: string): void {
  processes.delete(processId)
}

export function keySpendOf(accountId: string, now = Date.now()): SpendSummary {
  return summarize(load(), accountId, now)
}

/** The account was removed: its numbers go with it. */
export function dropKeySpend(accountId: string): void {
  const s = load()
  if (!s[accountId]) return
  const { [accountId]: _gone, ...rest } = s
  store = rest
  save()
}
