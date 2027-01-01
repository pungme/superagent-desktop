// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ExternalBrowserPane } from './ExternalBrowserPane'
vi.mock('./BrowserSourceMenu', () => ({ BrowserSourceMenu: () => null }))
let root: Root | undefined
let container: HTMLDivElement | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  vi.unstubAllGlobals()
})
it.each(['requested', 'manual'])(
  'Done belongs to the originating chat for a %s sign-in',
  async (mode) => {
    let notify!: Parameters<typeof window.cove.onBrowsersSigningIn>[0]
    const done = vi.fn().mockResolvedValue(true)
    const api = {
      onBrowsersSigningIn: vi.fn((fn) => {
        notify = fn
        return () => {}
      }),
      browsersSignInDone: done
    }
    Object.defineProperty(window, 'cove', { value: api, configurable: true })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    const render = async (paneId: string) =>
      act(async () =>
        root!.render(
          createElement(ExternalBrowserPane, {
            paneId,
            browserId: 'brave',
            browserName: 'Brave',
            visible: false,
            onClose: () => {}
          })
        )
      )
    await render('p::other::tab')
    await act(async () =>
      notify({
        name: 'Brave',
        windowId: 'exact-window',
        on: true,
        doneScope: 'p::owner',
        requestedByScope: mode === 'requested' ? 'p::owner' : undefined,
        byHand: true
      })
    )
    expect(container.textContent).toContain('another chat')
    expect(
      [...container.querySelectorAll('button')].some((b) => b.textContent === 'I’m signed in')
    ).toBe(false)
    await render('p::owner::tab')
    const button = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'I’m signed in'
    )!
    expect(button).toBeTruthy()
    await act(async () => button.click())
    expect(done).toHaveBeenCalledExactlyOnceWith('brave', 'exact-window', 'p::owner::tab')
    await render('p::other::tab')
    expect(
      [...container.querySelectorAll('button')].some((b) => b.textContent === 'I’m signed in')
    ).toBe(false)
  }
)
