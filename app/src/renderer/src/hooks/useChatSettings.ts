import { namesIncognito } from '../lib/incognito-storage'
import { useEffect, useState } from 'react'
import type { BrowserChoice } from '../../../preload'
import { UNTIL_DONE_OFF, type UntilDoneState } from '../../../shared/keep-until-done'
import { useChatBrowser } from './useChatBrowser'

/** The state behind the settings button under the message box (components/ChatSettings.tsx). */

/** How this Conductor routes and whether it answers obvious questions; null in any other chat. */
export function useConductorSettings(
  workspaceId: string,
  chatId: string,
  conductorMain: boolean
): {
  routing: 'confirm' | 'auto' | null
  selfAnswer: boolean | null
  pickRouting: (mode: 'confirm' | 'auto') => void
  pickSelfAnswer: (on: boolean) => void
} {
  const [routing, setRouting] = useState<'confirm' | 'auto' | null>(null)
  const [selfAnswer, setSelfAnswer] = useState<boolean | null>(null)
  useEffect(() => {
    if (!conductorMain) return
    let alive = true
    const load = (): void => {
      void window.cove
        .conductorGet(workspaceId)
        .then((c) => alive && setRouting(c && c.chatId === chatId ? c.routing : null))
        .catch(() => undefined)
      void window.cove
        .conductorSelfAnswerGet?.(workspaceId)
        .then((v) => alive && setSelfAnswer(v === true))
        .catch(() => undefined)
    }
    load()
    const off = window.cove.onConductorChanged((p) => p.workspaceId === workspaceId && load())
    return () => {
      alive = false
      off()
    }
  }, [workspaceId, chatId, conductorMain])
  return {
    routing: conductorMain ? routing : null,
    selfAnswer: conductorMain ? selfAnswer : null,
    pickRouting: (mode) => {
      setRouting(mode)
      void window.cove.conductorSetRouting(workspaceId, mode)
    },
    pickSelfAnswer: (on) => {
      setSelfAnswer(on)
      void window.cove.conductorSelfAnswerSet(workspaceId, on)
    }
  }
}

/** The old switch ("Auto", then "Keep going") kept its opt-in in the window, per chat. */
const OLD_KEY = 'cove.auto:'

/**
 * "Until done" of this chat. Main holds it (shared/keep-until-done.ts), so it works with the chat
 * closed and after a restart. An opt-in of the old switch is carried over once, as on, starting with
 * the person's next message.
 */
export function useUntilDone(chatId: string | undefined): [UntilDoneState, (on: boolean) => void] {
  const [state, setState] = useState<{ chatId?: string; s: UntilDoneState }>({ s: UNTIL_DONE_OFF })
  useEffect(() => {
    if (!chatId) return
    let alive = true
    let pushed = false
    const off = window.cove.onUntilDoneChanged?.((p) => {
      if (p.chatId !== chatId) return
      pushed = true
      setState({ chatId, s: p.state })
    })
    const load = async (): Promise<void> => {
      let s = await window.cove.untilDoneGet(chatId)
      if (localStorage.getItem(OLD_KEY + chatId) === '1') {
        if (!s.on) s = await window.cove.untilDoneSet(chatId, true, true)
        if (s.on) localStorage.removeItem(OLD_KEY + chatId)
      }
      if (alive && !pushed) setState({ chatId, s })
    }
    void load().catch(() => undefined)
    return () => {
      alive = false
      off?.()
    }
  }, [chatId])
  return [
    state.chatId === chatId ? state.s : UNTIL_DONE_OFF,
    (on) => {
      if (chatId) void window.cove.untilDoneSet(chatId, on).then((s) => setState({ chatId, s }))
    }
  ]
}

type BrowserOption = { id: BrowserChoice; name: string; icon?: string }

/** Which browser this chat's agent uses. No options when there is only the built-in one. */
export function useBrowserSetting(
  workspaceId: string,
  chatId: string,
  offered: boolean
): {
  current: BrowserChoice
  options: BrowserOption[]
  /** The person's own browser by name, when the agent uses that one. */
  ownName: string | null
  error: string | null
  pick: (id: BrowserChoice) => void
  /** Open the page this chat is on without the agent, for the person to sign in. */
  signInYourself: () => void
} {
  const current = useChatBrowser(workspaceId, chatId)
  const [options, setOptions] = useState<BrowserOption[]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (offered) void window.cove.browsersList?.().then(setOptions)
  }, [offered])
  // An incognito chat has its own browser and no other (main refuses it too).
  const shown = offered && options.length > 1 && !namesIncognito(chatId) ? options : []
  return {
    current,
    options: shown,
    ownName:
      current !== 'builtin' && shown.length
        ? (shown.find((o) => o.id === current)?.name ?? null)
        : null,
    error,
    pick: (id) => {
      setError(null)
      // This conversation only.
      void window.cove.browsersSet(`${workspaceId}::${chatId}`, id).then((res) => {
        if (!res.ok) setError(res.error ?? 'Could not switch browsers')
      })
    },
    signInYourself: () => void window.cove.browsersSignIn(current, `${workspaceId}::${chatId}`)
  }
}
