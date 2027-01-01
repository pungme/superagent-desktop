import { app } from 'electron'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { namesIncognito } from './incognito-ids'

/**
 * A record of what agents did with the Mac: every look and every action, with
 * when, in which conversation and in which app. It is what answers "what did
 * it do while I was away?", and it is kept whether or not anyone reads it.
 *
 * What was typed is not kept, only that something was (it may have been
 * private); what a control was called is.
 */

export interface ComputerLogEntry {
  at: number
  /** The conversation (chat id, or its pane when it has none). */
  owner: string
  /** In words: "Clicked at 120, 60", "Pressed "Save"", "Looked at the screen". */
  what: string
  /** The app it was done in, when known. */
  app?: string
  /** Refused or asked about, rather than done. */
  kind?: 'did' | 'looked' | 'refused'
}

const KEEP = 2000
const INCOGNITO_WHAT = {
  did: 'An incognito chat used the Mac',
  looked: 'An incognito chat looked at the screen',
  refused: 'An incognito chat was refused something'
}

function file(): string {
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  return join(dir, 'computer-use.log.jsonl')
}

export function noteComputer(entry: Omit<ComputerLogEntry, 'at'> & { at?: number }): void {
  // The record says that the Mac was used and when; what was done there is the incognito chat's own.
  if (namesIncognito(entry.owner))
    entry = { at: entry.at, kind: entry.kind ?? 'did', owner: 'incognito', what: INCOGNITO_WHAT[entry.kind ?? 'did'] }
  if (entry.at === undefined) delete entry.at
  try {
    appendFileSync(file(), JSON.stringify({ at: Date.now(), kind: 'did', ...entry }) + '\n')
  } catch {
    // A record that cannot be written must not stop the work it records.
  }
}

/** What one action cost, in milliseconds per phase (see computer-timing.ts). Kept apart from the record above. */
export interface ComputerTimingEntry {
  at: number
  tool: string
  ms: Record<string, number>
  total: number
  settled?: string
}

const KEEP_TIMINGS = 1000

function timingFile(): string {
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  return join(dir, 'computer-timing.jsonl')
}

/** One line per action: no owner, no app, nothing typed; only the numbers. */
export function noteTiming(entry: Omit<ComputerTimingEntry, 'at'>): void {
  try {
    const path = timingFile()
    appendFileSync(path, JSON.stringify({ at: Date.now(), ...entry }) + '\n')
    if (Math.random() < 0.02 && existsSync(path)) {
      const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean)
      if (lines.length > KEEP_TIMINGS * 1.5)
        writeFileSync(path, lines.slice(-KEEP_TIMINGS).join('\n') + '\n')
    }
  } catch {
    // timing must never stop the work it times
  }
}

/** The lines of the record, oldest first; a line that is not one is skipped. */
export function parseLog(text: string): ComputerLogEntry[] {
  const out: ComputerLogEntry[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const e = JSON.parse(line) as ComputerLogEntry
      if (typeof e.at === 'number' && typeof e.what === 'string' && typeof e.owner === 'string')
        out.push(e)
    } catch {
      // half a line from a crash mid-write
    }
  }
  return out
}

/** The most recent entries, newest first. Trims the file when it has grown long. */
export function recentComputerLog(limit = 100): ComputerLogEntry[] {
  try {
    const path = file()
    if (!existsSync(path)) return []
    const all = parseLog(readFileSync(path, 'utf8'))
    if (all.length > KEEP * 1.5)
      writeFileSync(
        path,
        all
          .slice(-KEEP)
          .map((e) => JSON.stringify(e))
          .join('\n') + '\n'
      )
    return all.slice(-limit).reverse()
  } catch {
    return []
  }
}
