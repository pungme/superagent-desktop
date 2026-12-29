import { randomUUID } from 'crypto'
import type { MacAskWords, WireMacAsk } from '../../shared/mac-asks'

/**
 * The Mac's own questions on the phones, and what comes back (shared/mac-asks.ts has the words). No
 * Electron here. An answer is for one id, and an id is one wording: when what it is about changes, the
 * old id finds nothing and the phone gets the question as it reads now. Each id is used up by its first
 * answer. Nothing happens without one: a question that runs out, or a phone that leaves, changes nothing.
 */
export interface MacAskPut {
  words: MacAskWords
  /** Looks again itself before it does anything. `next`: it reads differently now, ask that instead. */
  act: (button: string, ids: string[]) => Promise<MacAskEnd>
}
export interface MacAskEnd {
  text?: string
  next?: MacAskPut
}
export type MacAskAnswer = 'gone' | 'bad' | { text?: string; ask?: WireMacAsk }

export const OWN_MS = 10 * 60_000
const OWN_MAX = 8

export class MacAsks {
  /** Asked by one phone (it wants to close or delete an agent): only that phone may answer. */
  private own = new Map<string, { deviceId: string; put: MacAskPut; until: number }>()
  /** Up on the Mac and on every phone. */
  private shared = new Map<string, { id: string; json: string; put: MacAskPut }>()
  private sources = new Map<string, () => MacAskPut | null>()

  constructor(
    private tell: (asks: WireMacAsk[]) => void,
    private now: () => number = Date.now
  ) {}

  open(deviceId: string, put: MacAskPut): WireMacAsk {
    for (const [id, o] of this.own) if (o.until <= this.now()) this.own.delete(id)
    const mine = [...this.own].filter(([, o]) => o.deviceId === deviceId)
    for (const [id] of mine.slice(0, Math.max(0, mine.length - OWN_MAX + 1))) this.own.delete(id)
    const id = `mac-${randomUUID()}`
    this.own.set(id, { deviceId, put, until: this.now() + OWN_MS })
    return { id, ...put.words }
  }

  /** A question the Mac shows by itself: `read` says what is up now, `changed` when to look again. */
  source(name: string, read: () => MacAskPut | null): void {
    this.sources.set(name, read)
    this.changed(name)
  }

  changed(name: string): void {
    let put: MacAskPut | null = null
    try {
      put = this.sources.get(name)?.() ?? null
    } catch {
      // the store is gone (quitting)
    }
    const was = this.shared.get(name)
    const json = put ? JSON.stringify(put.words) : ''
    if (json === (was?.json ?? '')) return
    if (put) this.shared.set(name, { id: `mac-${randomUUID()}`, json, put })
    else this.shared.delete(name)
    this.tell(this.snapshot())
  }

  private look(): void {
    for (const name of this.sources.keys()) this.changed(name)
  }

  /** For a phone that just connected. */
  current(): WireMacAsk[] {
    this.look()
    return this.snapshot()
  }

  snapshot(): WireMacAsk[] {
    return [...this.shared.values()].map((s) => ({ id: s.id, ...s.put.words }))
  }

  async answer(deviceId: string, id: string, button: string, ids: string[]): Promise<MacAskAnswer> {
    // What the Mac shows this very moment, not what it showed when it last said so.
    this.look()
    const own = this.own.get(id)
    const shared = [...this.shared].find(([, s]) => s.id === id)
    const put = own ? own.put : shared?.[1].put
    if (!put) return 'gone'
    if (own && own.deviceId !== deviceId) return 'gone'
    if (own && own.until <= this.now()) {
      this.own.delete(id)
      return 'gone'
    }
    const { buttons, menu, items, pick } = put.words
    const b = buttons.find((x) => x.id === button)
    if (!b && !menu?.options.some((o) => o.id === button)) return 'bad'
    const may = new Set(pick ? items?.map((i) => i.id) : [])
    if (ids.some((i) => !may.has(i)) || (b?.needsItems && !ids.length)) return 'bad'
    // Used up before anything is awaited: a second answer, from anywhere, finds nothing.
    if (own) this.own.delete(id)
    else this.shared.delete(shared![0])
    let end: MacAskEnd
    try {
      end = await put.act(button, [...new Set(ids)])
    } catch {
      end = { text: 'Something went wrong on your Mac. Look there before you try again.' }
    }
    if (shared) {
      this.changed(shared[0])
      this.tell(this.snapshot())
    }
    return {
      ...(end.text ? { text: end.text } : {}),
      ...(end.next ? { ask: this.open(deviceId, end.next) } : {})
    }
  }
}
