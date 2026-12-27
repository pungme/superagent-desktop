import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ARMED_MS, PERSON_MS, ChooserWatch, foreignHost, type PendingChooser } from './file-chooser'

type Sent = [string, Record<string, unknown> | undefined, string | undefined]

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function setup(frames: { id: string; url: string; type?: string }[] = []) {
  const sent: Sent[] = []
  const opened: PendingChooser[] = []
  let emit: (m: string, p: Record<string, unknown>, s?: string) => void = () => {}
  const watch = new ChooserWatch(
    {
      on: (fn) => void (emit = fn),
      send: async (m, p, s) => {
        sent.push([m, p, s])
        if (m === 'Target.setAutoAttach' && p?.autoAttach && !s)
          for (const f of frames)
            emit('Target.attachedToTarget', {
              sessionId: f.id,
              targetInfo: { type: f.type ?? 'iframe', url: f.url }
            })
        if (m === 'DOM.resolveNode') return { object: { objectId: 'obj' } }
        if (m === 'Page.getFrameTree')
          return s
            ? {
                frameTree: {
                  frame: { id: s, url: 'https://up.test/x', securityOrigin: 'https://up.test' }
                }
              }
            : {
                frameTree: {
                  frame: { id: 'top', url: 'https://a.test/', securityOrigin: 'https://a.test' }
                }
              }
        return {}
      }
    },
    (p) => opened.push(p)
  )
  const catching = (s?: string): unknown =>
    sent.filter((x) => x[0] === 'Page.setInterceptFileChooserDialog' && x[2] === s).at(-1)?.[1]
      ?.enabled
  return { watch, sent, opened, catching, emit: (...a: Parameters<typeof emit>) => emit(...a) }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('file windows held back while the agent presses', () => {
  it('holds one, says so, and hands the files to the input that asked', async () => {
    const t = setup()
    await t.watch.arm()
    expect(t.catching()).toBe(true)
    t.emit('Page.fileChooserOpened', { frameId: 'top', mode: 'selectSingle', backendNodeId: 7 })
    await t.watch.settled()
    expect(t.opened).toEqual([
      { sessionId: undefined, objectId: 'obj', multiple: false, foreign: '' }
    ])
    await t.watch.give(t.watch.pending!, ['/x/a.txt'])
    expect(t.sent.at(-1)).toEqual([
      'DOM.setFileInputFiles',
      { files: ['/x/a.txt'], objectId: 'obj' },
      undefined
    ])
    expect(t.watch.pending).toBeNull()
  })

  it('gives the person their file window back a few seconds after the last press', async () => {
    const t = setup()
    await t.watch.arm()
    await vi.advanceTimersByTimeAsync(ARMED_MS - 1000)
    await t.watch.arm()
    await vi.advanceTimersByTimeAsync(ARMED_MS - 1000)
    expect(t.catching()).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.catching()).toBe(false)
    await t.watch.arm()
    expect(t.catching()).toBe(true)
  })

  it('names the site of a frame that asked, and keeps that frame until it is answered', async () => {
    const t = setup([{ id: 'F', url: 'https://up.test/x' }])
    await t.watch.arm()
    expect(t.catching('F')).toBe(true)
    t.emit(
      'Page.fileChooserOpened',
      { frameId: 'F', mode: 'selectMultiple', backendNodeId: 7 },
      'F'
    )
    await t.watch.settled()
    expect(t.watch.pending).toMatchObject({ sessionId: 'F', multiple: true, foreign: 'up.test' })
    await t.watch.disarm()
    expect(t.catching('F')).toBe(false)
    expect(t.sent.some(([m, p]) => m === 'Target.setAutoAttach' && p?.autoAttach === false)).toBe(
      false
    )
    t.emit('Target.detachedFromTarget', { sessionId: 'F' })
    expect(t.watch.pending).toBeNull()
  })

  it('sends nothing to a human check or a Google sign-in frame', async () => {
    const t = setup([
      { id: 'C', url: 'https://challenges.cloudflare.com/turnstile/v0' },
      { id: 'G', url: 'https://accounts.google.com/gsi/iframe' },
      { id: 'R', url: 'https://www.google.com/recaptcha/api2/anchor' }
    ])
    await t.watch.arm()
    expect(t.sent.filter((x) => x[2])).toEqual([])
  })

  it('a page that never answers does not hold up the press', async () => {
    const watch = new ChooserWatch({ on: () => {}, send: () => new Promise(() => {}) }, () => {})
    const armed = watch.arm()
    await vi.advanceTimersByTimeAsync(2000)
    await armed
  })
})

describe("the person's own press", () => {
  const ask = { frameId: 'top', mode: 'selectSingle', backendNodeId: 7 }
  const reopened = (t: ReturnType<typeof setup>): number =>
    t.sent.filter((x) => x[0] === 'Runtime.callFunctionOn' && x[1]?.userGesture === true).length

  it('ends the holding at once, and nothing is held for a while after', async () => {
    const t = setup()
    await t.watch.arm()
    t.watch.saw('pointerdown')
    expect(t.catching()).toBe(false)
    expect(await t.watch.arm()).toBe(false)
    expect(t.catching()).toBe(false)
    await vi.advanceTimersByTimeAsync(PERSON_MS)
    expect(await t.watch.arm()).toBe(true)
  })

  it('a request caught all the same is handed back, never kept for the agent', async () => {
    const t = setup()
    await t.watch.arm()
    t.watch.saw('pointerup')
    t.emit('Page.fileChooserOpened', ask)
    await t.watch.settled()
    expect(t.watch.pending).toBeNull()
    expect(t.opened).toEqual([])
    expect(reopened(t)).toBe(1)
  })

  it("the agent's own press is not taken for one, a second press under way is", async () => {
    const t = setup()
    await t.watch.arm()
    const answered = t.watch.expect(['pointerdown'])
    t.watch.saw('pointerdown')
    t.emit('Page.fileChooserOpened', ask)
    await t.watch.settled()
    expect(t.watch.pending).not.toBeNull()
    t.watch.saw('pointerdown')
    answered()
    expect(t.watch.personActing).toBe(true)
    expect(t.catching()).toBe(false)
  })

  it("an agent's press the page never got does not excuse a later one", async () => {
    const t = setup()
    await t.watch.arm()
    t.watch.expect(['pointerdown'])()
    await vi.advanceTimersByTimeAsync(500)
    t.watch.saw('pointerdown')
    expect(t.watch.personActing).toBe(true)
  })
})

describe('foreignHost', () => {
  const top = { url: 'https://a.test/', securityOrigin: 'https://a.test' }
  it('is empty only for the very same origin', () => {
    expect(foreignHost(top, { url: 'about:blank', securityOrigin: 'https://a.test' })).toBe('')
    expect(foreignHost(top, { url: 'https://b.test/', securityOrigin: 'https://b.test' })).toBe(
      'b.test'
    )
    expect(foreignHost(top, { url: 'https://a.test/s', securityOrigin: '://' })).toBe('a.test')
    expect(foreignHost(top, undefined)).toBe('unknown')
    expect(
      foreignHost(
        { url: 'about:blank', securityOrigin: '://' },
        { url: 'about:blank', securityOrigin: '://' }
      )
    ).toBe('unknown')
  })
})
