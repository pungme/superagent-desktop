import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sendFirst } from './send-first'

type Detail = { chatId: string; text: string; taken: boolean }
const w = globalThis as unknown as Record<string, unknown>
let box: ((d: Detail) => void) | null = null
const asked: string[] = []
const main = vi.fn()
const draft = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  box = null
  asked.length = 0
  main.mockReset().mockResolvedValue({ ok: true })
  draft.mockReset()
  w.CustomEvent = class {
    detail: unknown
    constructor(_t: string, init?: { detail?: unknown }) {
      this.detail = init?.detail
    }
  }
  w.window = {
    cove: { chatSendFirst: main, draftSet: draft },
    dispatchEvent: (e: { detail: Detail }) => {
      asked.push(e.detail.chatId)
      box?.(e.detail)
    }
  }
})
afterEach(() => vi.useRealTimers())

describe('the start screen’s words', () => {
  it('the chat’s own message box sends them, and nobody else', async () => {
    sendFirst('c1', 'hi')
    box = (d) => (d.taken = true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(asked).toEqual(['c1'])
    expect(main).not.toHaveBeenCalled()
  })
  it('a chat that never comes on screen gets them from main, once', async () => {
    sendFirst('c1', 'hi')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(main.mock.calls).toEqual([['c1', 'hi']])
    expect(draft).not.toHaveBeenCalled()
  })
  it('refused by main: they wait in that chat’s message box', async () => {
    main.mockResolvedValue({ ok: false })
    sendFirst('c1', 'hi')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(draft).toHaveBeenCalledWith('c1', 'hi')
  })
})
