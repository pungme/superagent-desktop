import { useEffect, useState } from 'react'

export type SimHolders = Record<string, { udid: string; name: string; model?: string }>

/**
 * Which conversation holds which running simulator, for the Conductor's cards. ONE poll for the whole
 * window however many cards ask (every 6 s, only while a card is mounted and the page is visible);
 * main answers from a 5 s cache, so 17+ cards cost one call, not 17.
 */
let holders: SimHolders = {}
const subs = new Set<(h: SimHolders) => void>()
let timer: ReturnType<typeof setInterval> | null = null

const same = (a: SimHolders, b: SimHolders): boolean => {
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) => b[k] && b[k].udid === a[k].udid && b[k].name === a[k].name)
}

async function pull(): Promise<void> {
  if (document.hidden) return
  const h = await window.cove.simHolders?.()
  if (!h || same(h, holders)) return
  holders = h
  for (const f of subs) f(h)
}

export function useSimHolders(): SimHolders {
  const [h, setH] = useState<SimHolders>(holders)
  useEffect(() => {
    subs.add(setH)
    if (!timer) {
      void pull()
      timer = setInterval(() => void pull(), 4000)
    }
    return () => {
      subs.delete(setH)
      if (!subs.size && timer) {
        clearInterval(timer)
        timer = null
      }
    }
  }, [])
  return h
}

/** Open the simulator modal for a conversation's device (the Conductor's SimModalHost listens). */
export function openSimModal(chatId: string): void {
  window.dispatchEvent(new CustomEvent('cove:sim-modal', { detail: { chatId } }))
}

/** Which conversation's simulator the Conductor's floating panel shows now (null: none). */
let panelChat: string | null = null
export const simPanelChat = (): string | null => panelChat
/** The Conductor's panel opened or closed: cards pause their stills, the desk's own float steps aside. */
export function setSimPanelChat(chatId: string | null): void {
  panelChat = chatId
  window.dispatchEvent(new CustomEvent('cove:sim-modal-state', { detail: { open: chatId } }))
}
