import { useSyncExternalStore } from 'react'
import type { ChoiceSpec } from '../../../shared/ask-block'
import { askSig } from '../../../shared/ask-link'

/**
 * A Needs you card's question folded to one line "for now" (2026-12-01: "option to collapse this
 * for now because it takes a lot of space"). Folding never answers or sets the question aside: the
 * agent keeps waiting and the card stays in Needs you. Remembered per question (chat + the
 * question's signature) across restarts, so a NEW question from that agent opens out again once.
 * Stored as { chatId: signature }: one folded question per agent, the newest wins.
 */
export type Folded = Record<string, string>

const KEY = 'cove.askFolded'

type Spec = Pick<ChoiceSpec, 'question' | 'options'>

/** Is this agent's current question the one that was folded? */
export function isFolded(all: Folded, chatId: string, spec: Spec | null | undefined): boolean {
  return !!spec && all[chatId] === askSig(spec)
}

/** The map with this question folded or opened. */
export function setFoldedIn(all: Folded, chatId: string, spec: Spec, folded: boolean): Folded {
  const next = { ...all }
  if (folded) next[chatId] = askSig(spec)
  else delete next[chatId]
  return next
}

/**
 * Forget folds whose question is gone: the agent asks something else, or nothing (answered). Only
 * agents in `sessions` are judged; another project's folds are left alone.
 */
export function pruneFolded(
  all: Folded,
  sessions: { chatId: string; ask?: Spec | null; status?: string }[]
): Folded {
  let next: Folded | null = null
  for (const s of sessions) {
    const sig = all[s.chatId]
    if (sig === undefined) continue
    if (s.ask && s.status !== 'closed' && askSig(s.ask) === sig) continue
    next ??= { ...all }
    delete next[s.chatId]
  }
  return next ?? all
}

/** One line for the folded row: "When should the 40 CI-only MRs be merged?". */
export function foldedLine(spec: Spec): string {
  const q = (spec.question ?? '').replace(/\s+/g, ' ').trim()
  return q || spec.options.map((o) => o.label).join(' / ')
}

let cache: Folded | null = null
const subs = new Set<() => void>()

function read(): Folded {
  if (cache) return cache
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown
    cache = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Folded) : {}
  } catch {
    cache = {}
  }
  return cache
}

function write(next: Folded): void {
  if (next === cache) return
  cache = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* storage full or off: it stays for this run */
  }
  subs.forEach((f) => f())
}

export function foldAsk(chatId: string, spec: Spec, folded: boolean): void {
  write(setFoldedIn(read(), chatId, spec, folded))
}

export function pruneAskFolds(
  sessions: { chatId: string; ask?: Spec | null; status?: string }[]
): void {
  write(pruneFolded(read(), sessions))
}

const subscribe = (f: () => void): (() => void) => {
  subs.add(f)
  return () => subs.delete(f)
}

/** Every folded question, re-rendering when one folds or opens. */
export function useAskFolds(): Folded {
  return useSyncExternalStore(subscribe, read, read)
}
