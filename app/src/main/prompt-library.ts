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
  parsePrompt,
  promptProblem,
  sortLibrary,
  suggestName,
  tidyText,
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

/** Adds a prompt, or changes the one with this id. The same text twice stays one prompt. */
export function savePrompt(input: PromptInput, now = Date.now()): SaveResult {
  const text = tidyText(String(input.text ?? ''))
  const error = promptProblem({ name: '', text })
  if (error) return { ok: false, error }
  const name =
    String(input.name ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_NAME) || suggestName(text)
  const old = input.id ? read(input.id) : null
  if (!old) {
    const same = listPrompts().find((p) => p.text.trim() === text.trim())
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
