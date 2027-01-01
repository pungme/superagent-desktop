import { expect, it, vi } from 'vitest'
import type { Session } from 'electron'
import { onPageRequest } from './page-requests'

it('keeps later blocking rules after an asynchronous permission and removes only its own rule', async () => {
  let listener: ((d: Electron.OnBeforeRequestListenerDetails, cb: (v: { cancel?: boolean }) => void) => void) | null = null
  const ses = { webRequest: { onBeforeRequest: (fn: typeof listener) => { listener = fn } } } as unknown as Session
  const removeAsync = onPageRequest(ses, async () => false)
  const removeBlock = onPageRequest(ses, () => true)
  const request = (): Promise<{ cancel?: boolean }> => new Promise((resolve) => listener!({} as Electron.OnBeforeRequestListenerDetails, resolve))
  expect(await request()).toEqual({ cancel: true })
  removeAsync()
  expect(await request()).toEqual({ cancel: true })
  removeBlock()
  expect(listener).toBeNull()
})

it('fails closed on an asynchronous error without calling later rules', async () => {
  let listener: ((d: Electron.OnBeforeRequestListenerDetails, cb: (v: { cancel?: boolean }) => void) => void) | null = null
  const ses = { webRequest: { onBeforeRequest: (fn: typeof listener) => { listener = fn } } } as unknown as Session
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const later = vi.fn(() => false)
  const a = onPageRequest(ses, async () => { throw new Error('test') })
  const b = onPageRequest(ses, later)
  expect(await new Promise((resolve) => listener!({} as Electron.OnBeforeRequestListenerDetails, resolve))).toEqual({ cancel: true })
  expect(later).not.toHaveBeenCalled()
  a(); b(); log.mockRestore()
})
