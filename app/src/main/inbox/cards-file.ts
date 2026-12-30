import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { EMPTY, type Kept } from './engine'

export interface Seal {
  seal: (text: string) => Buffer
  open: (bytes: Buffer) => string | null
}
/**
 * The one file the cards are kept in, sealed. One that cannot be opened (cut off, another key, no key right now) is
 * said (`lost`) and never written over: the first save moves it aside, beside the new one. Until then it stays where
 * it is, so a start that finds the key again finds the cards too.
 */
export function cardsFile(path: string, cipher: () => Seal | null): { load: () => Kept; keep: (k: Kept) => void } {
  let closed = false
  return {
    load: () => {
      if (!existsSync(path)) return structuredClone(EMPTY)
      try {
        const k = JSON.parse(cipher()?.open(readFileSync(path)) ?? 'null') as Kept | null
        if (Array.isArray(k?.cards)) return { ...structuredClone(EMPTY), ...k }
      } catch {
        // Not what was written: the same as not opened.
      }
      closed = true
      console.error('[inbox] the card file could not be opened')
      return { ...structuredClone(EMPTY), lost: Date.now() }
    },
    keep: (k) => {
      try {
        // No key on this Mac to seal them with: they last until Superagent quits, and are never written in the open.
        const c = cipher()
        if (!c) return
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
        writeFileSync(`${path}.tmp`, c.seal(JSON.stringify(k)), { mode: 0o600 })
        if (closed) {
          let aside = `${path}.not-opened-${Date.now()}`
          while (existsSync(aside)) aside += '-'
          renameSync(path, aside)
          closed = false
        }
        renameSync(`${path}.tmp`, path)
      } catch (e) {
        console.error('[inbox] could not be saved', e)
      }
    }
  }
}
