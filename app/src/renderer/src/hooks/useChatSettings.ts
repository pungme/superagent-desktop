import { useEffect, useState } from 'react'
import type { BrowserChoice } from '../../../preload'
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
} {
  const current = useChatBrowser(workspaceId, chatId)
  const [options, setOptions] = useState<BrowserOption[]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (offered) void window.cove.browsersList?.().then(setOptions)
  }, [offered])
  const shown = offered && options.length > 1 ? options : []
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
    }
  }
}
