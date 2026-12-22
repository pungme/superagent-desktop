import { describe, expect, it } from 'vitest'
import {
  createDictateAnywhere,
  type DictateDeps,
  type DictateOutcome,
  type FocusRead
} from './dictate-anywhere-core'

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function rig(over: Partial<DictateDeps> = {}, ctx: FocusRead | null = null) {
  const log = {
    said: [] as string[],
    cues: [] as string[],
    inserted: [] as [string, number | undefined][],
    prompts: [] as string[],
    outcomes: [] as DictateOutcome[],
    accessAsked: 0
  }
  const deps: DictateDeps = {
    readContext: async () =>
      ctx ?? {
        bundleId: 'com.apple.mail',
        appName: 'Mail',
        role: 'AXTextArea',
        editable: true,
        pid: 42
      },
    requestAccessibility: async () => void log.accessAsked++,
    micOk: async () => true,
    startListening: async () => true,
    stopListening: async () => 'um hi anna the invoice is attached',
    rewrite: async (p, ins) => {
      log.prompts.push(`${p}\n---\n${ins}`)
      return 'Hi Anna,\n\nThe invoice is attached.'
    },
    insert: async (t, pid) => (log.inserted.push([t, pid]), { ok: true }),
    say: (l) => void log.said.push(l),
    cue: (k) => void log.cues.push(k),
    denied: () => [],
    ...over
  }
  const d = createDictateAnywhere(deps, (o) => log.outcomes.push(o))
  return { d, log }
}

describe('dictate anywhere', () => {
  it('press, press: shaped for the place and typed into the app that had the focus', async () => {
    const { d, log } = rig()
    await d.press()
    expect(d.state()).toBe('listening')
    await d.press()
    expect(d.state()).toBe('idle')
    expect(log.inserted).toEqual([['Hi Anna,\n\nThe invoice is attached.', 42]])
    expect(log.prompts[0]).toContain('<transcript>')
    expect(log.prompts[0]).toContain('EMAIL')
    expect(log.cues).toEqual(['start', 'done'])
    expect(log.outcomes[0]).toMatchObject({ kind: 'email', how: 'model', inserted: true })
  })

  it('a text message is shaped as a text message', async () => {
    const { d, log } = rig(
      {},
      { bundleId: 'com.apple.MobileSMS', role: 'AXTextArea', editable: true, pid: 7 }
    )
    await d.press()
    await d.press()
    expect(log.prompts[0]).toContain('CHAT or TEXT MESSAGE')
  })

  it('a browser box on Gmail is an email, from the page', async () => {
    const { d, log } = rig(
      {},
      {
        bundleId: 'com.google.Chrome',
        url: 'https://mail.google.com/mail/u/0/',
        role: 'AXTextArea',
        editable: true,
        pid: 9
      }
    )
    await d.press()
    await d.press()
    expect(log.outcomes[0].kind).toBe('email')
  })

  it('with no model it tidies by rule and still types', async () => {
    const { d, log } = rig(
      { rewrite: async () => null, stopListening: async () => 'um see you at eight' },
      { bundleId: 'com.apple.MobileSMS', editable: true, pid: 1 }
    )
    await d.press()
    await d.press()
    expect(log.inserted[0][0]).toBe('See you at eight')
    expect(log.outcomes[0].how).toBe('rule')
  })

  it('a model that hangs does not hold the person: the rule answers after the timeout', async () => {
    const { d, log } = rig({
      rewrite: () => new Promise(() => {}),
      stopListening: async () => 'hello there'
    })
    await d.press()
    const t0 = Date.now()
    await d.press()
    expect(Date.now() - t0).toBeLessThan(6000)
    expect(log.inserted[0][0]).toBe('Hello there.')
  }, 8000)

  it('a password field is refused and the microphone never starts', async () => {
    let started = false
    const { d, log } = rig(
      { startListening: async () => ((started = true), true) },
      { bundleId: 'com.apple.Safari', role: 'AXSecureTextField', editable: true, pid: 3 }
    )
    await d.press()
    expect(d.state()).toBe('idle')
    expect(started).toBe(false)
    expect(log.said[0]).toMatch(/password/)
  })

  it('a password manager is refused', async () => {
    const { d, log } = rig({}, { bundleId: 'com.1password.1password', editable: true, pid: 3 })
    await d.press()
    expect(d.state()).toBe('idle')
    expect(log.said[0]).toMatch(/Not dictating/)
  })

  it('no text field in focus: says so, does not listen', async () => {
    const { d, log } = rig({}, { bundleId: 'com.apple.finder', editable: false, pid: 3 })
    await d.press()
    expect(d.state()).toBe('idle')
    expect(log.said[0]).toMatch(/text field/)
  })

  it('accessibility not allowed: asks in place (the system prompt) instead of a Settings dead end', async () => {
    const { d, log } = rig(
      {},
      { bundleId: 'com.apple.mail', untrusted: true, editable: false, pid: 3 }
    )
    await d.press()
    expect(log.accessAsked).toBe(1)
    expect(d.state()).toBe('idle')
  })

  it('no microphone: says so', async () => {
    const { d, log } = rig({ micOk: async () => false })
    await d.press()
    expect(d.state()).toBe('idle')
    expect(log.said[0]).toMatch(/microphone/)
  })

  it('is tied to the field it started in: moved to another one, nothing is typed', async () => {
    const asked: unknown[][] = []
    const { d, log } = rig(
      { insert: async (...a) => (asked.push(a), { ok: false, why: 'field changed' }) },
      { appName: 'Mail', role: 'AXTextArea', editable: true, pid: 42, field: '7@10,20', bundleId: 'com.apple.mail' }
    )
    await d.press()
    await d.press()
    expect(asked[0].slice(1)).toEqual([42, '7@10,20'])
    expect(log.said.at(-1)).toMatch(/another field/)
  })

  it('the person switched apps meanwhile: nothing typed, and it says why', async () => {
    const { d, log } = rig({ insert: async () => ({ ok: false, why: 'app changed' }) })
    await d.press()
    await d.press()
    expect(log.said.at(-1)).toMatch(/switched apps/)
    expect(log.cues.at(-1)).toBe('fail')
  })

  it('nothing heard: nothing typed', async () => {
    const { d, log } = rig({ stopListening: async () => '  ' })
    await d.press()
    await d.press()
    expect(log.inserted).toEqual([])
    expect(log.said.at(-1)).toMatch(/Heard nothing/)
  })

  it('cancel gives the microphone back and types nothing', async () => {
    const { d, log } = rig()
    await d.press()
    await d.cancel()
    expect(d.state()).toBe('idle')
    expect(log.inserted).toEqual([])
  })

  it('a start that fails leaves it idle', async () => {
    const { d, log } = rig({ startListening: async () => false })
    await d.press()
    expect(d.state()).toBe('idle')
    expect(log.cues).toEqual(['start', 'fail'])
  })
})
