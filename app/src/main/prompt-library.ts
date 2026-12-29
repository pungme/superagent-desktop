import { randomUUID } from 'crypto'
import { EventEmitter } from 'events'
import { ipcMain } from 'electron'
import { kvByPrefix, kvDel, kvGet, kvSet } from './store'
import { broadcastToWindows } from './util'
import {
  EXAMPLES,
  LIBRARY_PREFIX,
  LIBRARY_SEEDED,
  MAX_NAME,
  MAX_PROMPTS,
  parsePrompt,
  promptProblem,
  promptTextKey,
  sortLibrary,
  suggestName,
  tidyText,
  type BatchAddEntry,
  type BatchAddResult,
  type LibraryPrompt,
  type PromptInput,
  type SaveResult
} from '../shared/prompt-library'

/**
 * The prompt library's store (shared/prompt-library.ts): one row per prompt in the kv table, which
 * only main writes (shared/kv-owned.ts). Every change goes through the functions here, tells the
 * windows and `promptLibraryBus`, which is where the phone link can listen.
 */
export const promptLibraryBus = new EventEmitter()

const read = (id: string): LibraryPrompt | null => parsePrompt(kvGet(LIBRARY_PREFIX + id))
export const getPrompt = (id: string): LibraryPrompt | null => read(id)
const write = (p: LibraryPrompt): void => kvSet(LIBRARY_PREFIX + p.id, JSON.stringify(p))

function changed(): LibraryPrompt[] {
  const list = listPrompts()
  broadcastToWindows('prompt-library:changed', list)
  promptLibraryBus.emit('changed', list)
  return list
}

function addExamples(now: number): void {
  EXAMPLES.forEach((e, i) => {
    if (!read(e.id)) write({ ...e, createdAt: now + i, updatedAt: now + i, example: true })
  })
}

/** The whole library, in the order it is shown. The first ever read puts our examples in, once. */
export function listPrompts(): LibraryPrompt[] {
  if (!kvGet(LIBRARY_SEEDED)) {
    addExamples(Date.now())
    kvSet(LIBRARY_SEEDED, '1')
  }
  return sortLibrary(
    [...kvByPrefix(LIBRARY_PREFIX).values()].flatMap((json) => parsePrompt(json) ?? [])
  )
}

const normalizeName = (name: string | undefined, text: string): string =>
  String(name ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME) || suggestName(text)

/** Adds a prompt, or changes the one with this id. The same text twice stays one prompt. */
export function savePrompt(input: PromptInput, now = Date.now()): SaveResult {
  const text = tidyText(String(input.text ?? ''))
  const error = promptProblem({ name: '', text })
  if (error) return { ok: false, error }
  const name = normalizeName(input.name, text)
  const old = input.id ? read(input.id) : null
  if (!old) {
    const key = promptTextKey(text)
    const same = listPrompts().find((p) => promptTextKey(p.text) === key)
    if (same) return { ok: true, prompt: same, list: listPrompts(), existed: true }
  }
  const prompt: LibraryPrompt = {
    id: old?.id ?? randomUUID(),
    name,
    text,
    createdAt: old?.createdAt ?? now,
    updatedAt: now,
    ...(old?.usedAt ? { usedAt: old.usedAt } : {})
  }
  write(prompt)
  return { ok: true, prompt, list: changed() }
}

/**
 * Adds one or many named prompts at once, reusing the same validation, deduplication and change
 * notifications as savePrompt. Never modifies or removes existing prompts; validates every item
 * before writing any, skips duplicates (against the library or earlier in the same batch), and
 * broadcasts one change notification when at least one new prompt is added.
 */
export function addPrompts(
  inputs: readonly Omit<PromptInput, 'id'>[],
  now = Date.now()
): BatchAddResult {
  if (!inputs.length) return { ok: false, error: 'Give at least one prompt to add.' }

  const existing = listPrompts()
  const prepared: { name: string; text: string; key: string }[] = []
  for (let i = 0; i < inputs.length; i++) {
    const raw = inputs[i]
    const text = tidyText(String(raw?.text ?? ''))
    const error = promptProblem({ name: '', text })
    if (error) {
      const label = String(raw?.name ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 40)
      return {
        ok: false,
        error:
          inputs.length === 1 ? error : `Prompt ${i + 1}${label ? ` ("${label}")` : ''}: ${error}`
      }
    }
    prepared.push({ name: normalizeName(raw?.name, text), text, key: promptTextKey(text) })
  }

  const byKey = new Map<string, LibraryPrompt>()
  for (const p of existing) {
    const key = promptTextKey(p.text)
    if (!byKey.has(key)) byKey.set(key, p)
  }

  // Count distinct new entries before writing so capacity failures stay atomic.
  const seenNew = new Set<string>()
  for (const item of prepared) {
    if (!byKey.has(item.key)) seenNew.add(item.key)
  }
  if (existing.length + seenNew.size > MAX_PROMPTS) {
    return {
      ok: false,
      error: `The library holds at most ${MAX_PROMPTS.toLocaleString('en-US')} prompts (currently ${existing.length}, adding ${seenNew.size}). Delete some first.`
    }
  }

  const added: LibraryPrompt[] = []
  const existed: LibraryPrompt[] = []
  const entries: BatchAddEntry[] = []
  const totalNew = seenNew.size
  let newIndex = 0
  for (const item of prepared) {
    const same = byKey.get(item.key)
    if (same) {
      existed.push(same)
      entries.push({ prompt: same, existed: true })
      continue
    }
    // Descending timestamps within the batch keep the caller's order at the top of sortLibrary.
    const at = now + (totalNew - 1 - newIndex++)
    const prompt: LibraryPrompt = {
      id: randomUUID(),
      name: item.name,
      text: item.text,
      createdAt: at,
      updatedAt: at
    }
    write(prompt)
    byKey.set(item.key, prompt)
    added.push(prompt)
    entries.push({ prompt })
  }

  const list = added.length ? changed() : existing
  return { ok: true, added, existed, entries, list }
}

/** Deletes these and hands them back, for Undo. */
export function removePrompts(ids: string[]): LibraryPrompt[] {
  const gone = ids.flatMap((id) => read(id) ?? [])
  for (const p of gone) kvDel(LIBRARY_PREFIX + p.id)
  if (gone.length) changed()
  return gone
}

/** Undo: puts deleted prompts back as they were. One that exists again is left as it is. */
export function restorePrompts(prompts: LibraryPrompt[]): LibraryPrompt[] {
  for (const p of prompts) {
    const ok = parsePrompt(JSON.stringify(p))
    if (ok && !promptProblem(ok) && !read(ok.id)) write(ok)
  }
  return changed()
}

export function restoreExamples(now = Date.now()): LibraryPrompt[] {
  addExamples(now)
  return changed()
}

/** It was put into a message box: it moves to the top of the list. */
export function notePromptUsed(id: string, now = Date.now()): void {
  const p = read(id)
  if (!p) return
  write({ ...p, usedAt: now })
  changed()
}

export function registerPromptLibraryIpc(): void {
  ipcMain.handle('prompt-library:list', () => listPrompts())
  ipcMain.handle('prompt-library:save', (_e, input: PromptInput) => savePrompt(input))
  ipcMain.handle('prompt-library:remove', (_e, ids: string[]) => removePrompts(ids.map(String)))
  ipcMain.handle('prompt-library:restore', (_e, prompts: LibraryPrompt[]) =>
    restorePrompts(prompts)
  )
  ipcMain.handle('prompt-library:examples', () => restoreExamples())
  ipcMain.on('prompt-library:used', (_e, id: string) => notePromptUsed(String(id)))
}
