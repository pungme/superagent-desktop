import { createContext, useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { settingDef, settingTitle, type SettingId } from './settings-index'

/** What the search was after when its row is not drawn now: said on the row that brings it back. */
export const AbsentSetting = createContext<{ at: string | null; text: string } | null>(null)

/** A row that only some states draw gets this long to load before the note says why it is not there. */
const ABSENT_AFTER = 900
/** A slow page (Statistics reads the whole history) is still waited for this long. */
const GIVE_UP = 30_000
/** Pages load their parts one by one and push the row down: it is kept in place this long. */
const SETTLE = 1600
/** The second half of a double-click on a result must not press what the page then shows there. */
const HOLD = 450
const FOUND = 2200
const MOVES_ON = ['wheel', 'pointerdown', 'keydown'] as const

/** Scroll the page so the row is in the middle, or its top near the top when it is taller. */
function place(page: HTMLElement, el: HTMLElement): void {
  const p = page.getBoundingClientRect()
  const r = el.getBoundingClientRect()
  const above = r.height < p.height * 0.7 ? (p.height - r.height) / 2 : 20
  const by = r.top - p.top - above
  if (Math.abs(by) > 1) page.scrollTop += by
}

/**
 * Opens at one setting: finds its row on the page just shown, scrolls to it and marks it for a moment.
 * It only looks: the row gets the focus, never its control, so Return cannot change the setting.
 */
export function useSettingLanding(): {
  /** For the element that scrolls the page. */
  page: RefObject<HTMLDivElement | null>
  land: (id: SettingId | null) => void
  absent: { at: SettingId | null; text: string } | null
} {
  const page = useRef<HTMLDivElement>(null)
  const [target, setTarget] = useState<{ id: SettingId } | null>(null)
  const [absent, setAbsent] = useState<{ at: SettingId | null; text: string } | null>(null)

  const land = useCallback((id: SettingId | null): void => {
    setAbsent(null)
    setTarget(id && { id })
    const el = page.current
    if (!el) return
    el.setAttribute('data-landing', '')
    setTimeout(() => el.removeAttribute('data-landing'), HOLD)
  }, [])

  useEffect(() => {
    const root = page.current
    if (!target || !root) return
    const { id } = target
    const why = settingDef(id).absent
    const find = (x: string): HTMLElement | null =>
      root.querySelector<HTMLElement>(`[data-setting="${x}"]`)
    const t0 = performance.now()
    let shown: HTMLElement | null = null
    let shownAt = 0
    let said = false
    let unmark: (() => void) | undefined
    const show = (el: HTMLElement): void => {
      unmark?.()
      shown = el
      shownAt = performance.now()
      el.setAttribute('data-found', '')
      const t = setTimeout(() => el.removeAttribute('data-found'), FOUND)
      unmark = () => {
        clearTimeout(t)
        el.removeAttribute('data-found')
      }
      if (!el.hasAttribute('tabindex')) el.tabIndex = -1
      el.focus({ preventScroll: true })
    }
    const look = (): void => {
      const now = performance.now()
      const el = find(id)
      if (el && el !== shown) {
        if (said) setAbsent(null)
        show(el)
      } else if (!el && !said && why && now - t0 > ABSENT_AFTER) {
        const at = why.at ? find(why.at) : null
        // The row that brings it back may itself still be loading.
        if (!why.at || at) {
          said = true
          setAbsent({ at: (why.at as SettingId) ?? null, text: `“${settingTitle(id)}” ${why.say}` })
          if (at) show(at)
          else {
            root.scrollTop = 0
            shownAt = now
          }
        }
      }
      if (shown?.isConnected) place(root, shown)
      if ((shownAt && now - shownAt > SETTLE) || now - t0 > GIVE_UP) stop()
    }
    const timer = setInterval(look, 80)
    const stop = (): void => {
      clearInterval(timer)
      for (const type of MOVES_ON) window.removeEventListener(type, movedOn)
    }
    // The person moves on: leave the page where they put it. The Return that chose the result is still
    // on its way to the window when this starts, and is not that.
    const movedOn = (e: Event): void => {
      if (e.timeStamp > t0 && !(e as KeyboardEvent).repeat) stop()
    }
    for (const type of MOVES_ON) window.addEventListener(type, movedOn, { passive: true })
    look()
    return () => {
      stop()
      unmark?.()
    }
  }, [target])

  return { page, land, absent }
}
