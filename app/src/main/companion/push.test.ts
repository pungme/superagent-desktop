import { describe, it, expect, vi } from 'vitest'

const h = vi.hoisted(() => ({
  prefs: { done: true, needsYou: true },
  devices: [
    { id: 'a', pushToken: 'aa'.repeat(32), pushEnv: 'production' },
    { id: 'b', pushToken: 'bb'.repeat(32), pushEnv: 'sandbox' },
    { id: 'c', pushToken: null, pushEnv: 'production' }
  ]
}))
vi.mock('./devices', () => ({ devicesWithPush: () => h.devices.filter((d) => d.pushToken) }))
vi.mock('../hooks', () => ({ notifyPrefs: h.prefs }))
vi.mock('../store', () => ({
  getWorkspaceName: (id: string) => (id === 'w1' ? 'rowfill' : undefined)
}))

import { composePush, macOnlyPushDue, MAC_ONLY_PUSH_GAP_MS, pushTargets, sealPushFor } from './push'
import { openPush } from './push-crypto'

describe('push', () => {
  it('tells the phone about a request to use the Mac, with no Approve to press', () => {
    const { payload } = composePush({
      kind: 'approval',
      workspaceId: 'w1',
      chatId: 'c1',
      approvalId: 'gate-9',
      detail: 'Use this Mac: see the screen…',
      machineName: 'Studio Mac',
      macOnly: true
    })
    const aps = payload.aps as Record<string, unknown>
    expect((aps.alert as { title: string }).title).toBe('Claude wants to use your Mac')
    expect((aps.alert as { body: string }).body).toBe('Open to allow it with Face ID, or answer on your Mac.')
    // The category with the Approve and Deny buttons is not used.
    expect(aps.category).toBe('DONE')
  })

  it('a phone that can sign its answer is told to open and read, still with no button', () => {
    for (const secure of ['key', 'login'] as const) {
      const { payload } = composePush({ kind: 'approval', approvalId: 'gate-1', detail: 'Wants to use the key “x”', machineName: 'M', login: true, secure })
      const aps = payload.aps as { alert: { title: string; body: string }; category: string }
      expect(payload.sa).toMatchObject({ approvalId: 'gate-1' })
      expect(aps.alert.title).toBe(secure === 'key' ? 'Claude asks to use a key' : 'Claude asks to sign in')
      expect(aps.alert.body).toContain('Open to read it and answer.')
      expect(aps.category).toBe('DONE')
    }
  })

  it("a saved login's ask says to answer it on the Mac, with nothing to press", () => {
    const { payload } = composePush({
      kind: 'approval',
      workspaceId: 'w1',
      chatId: 'c1',
      detail: 'Sign in to acme.test with “Acme”',
      machineName: 'Studio Mac',
      login: true
    })
    const aps = payload.aps as Record<string, unknown>
    expect((aps.alert as { title: string }).title).toBe('Sign-in approval: answer on your Mac')
    expect((aps.alert as { body: string }).body).toContain('Only your Mac can answer it')
    expect(aps.category).toBe('DONE')
  })

  it('composes an approval as a time-sensitive alert with the APPROVAL category', () => {
    const { payload, collapseId } = composePush({
      kind: 'approval',
      workspaceId: 'w1',
      chatId: 'c1',
      approvalId: 'gate-3',
      detail: 'rm -rf build',
      machineName: 'Studio Mac'
    })
    const aps = payload.aps as Record<string, unknown>
    expect(aps.alert).toEqual({
      title: 'Claude wants to act',
      subtitle: 'Studio Mac · rowfill',
      body: 'rm -rf build'
    })
    expect(aps.category).toBe('APPROVAL')
    expect(aps['interruption-level']).toBe('time-sensitive')
    // One thread per project, so iOS stacks a project's pushes together.
    expect(aps['thread-id']).toBe('w1')
    expect(payload.sa).toEqual({
      kind: 'approval',
      chatId: 'c1',
      workspaceId: 'w1',
      approvalId: 'gate-3'
    })
    expect(collapseId).toBe('gate-3')
  })

  it('seals it for one phone: neutral in the clear, the real thing inside', () => {
    const key = Buffer.alloc(32, 3)
    const mid = 'ab'.repeat(32)
    const plain = composePush({
      kind: 'approval',
      workspaceId: 'w1',
      chatId: 'chat-1',
      approvalId: 'gate-3',
      detail: 'rm -rf build',
      machineName: 'Studio Mac'
    })
    const { payload, collapseId } = sealPushFor(plain, key, mid)
    // Everything but the ciphertext itself (random base64 can spell anything).
    const clear = JSON.stringify({ ...payload, sa: { ...(payload.sa as object), e: '' } })
    for (const s of [
      'rowfill',
      'Studio Mac',
      'rm -rf',
      'gate-3',
      'chat-1',
      'w1',
      'Claude',
      'APPROVAL'
    ])
      expect(clear).not.toContain(s)
    expect(collapseId).toMatch(/^[0-9a-f]{32}$/)
    expect(payload).toEqual({
      aps: {
        alert: { title: 'Superagent', body: 'An agent needs you' },
        sound: 'default',
        'mutable-content': 1
      },
      sa: { v: 1, e: expect.any(String) }
    })
    expect(openPush(key, mid, (payload.sa as { e: string }).e)).toEqual({
      title: 'Claude wants to act',
      subtitle: 'Studio Mac · rowfill',
      body: 'rm -rf build',
      category: 'APPROVAL',
      threadId: 'w1',
      interruption: 'time-sensitive',
      kind: 'approval',
      chatId: 'chat-1',
      workspaceId: 'w1',
      approvalId: 'gate-3'
    })
    // A wrong key opens nothing.
    expect(openPush(Buffer.alloc(32, 4), mid, (payload.sa as { e: string }).e)).toBeNull()
  })

  it('a project push carries its own words, its project thread and one collapse id per project', () => {
    const { payload, collapseId } = composePush({
      kind: 'needs-you',
      workspaceId: 'w1',
      chatId: 'c2',
      machineName: 'Mac',
      digest: { title: 'Needs you · 2 questions', body: 'Release 2.1.36 as a beta?\nWhich header?' }
    })
    const aps = payload.aps as Record<string, unknown>
    expect(aps.alert).toEqual({
      title: 'Needs you · 2 questions',
      subtitle: 'Mac · rowfill',
      body: 'Release 2.1.36 as a beta?\nWhich header?'
    })
    expect(aps['thread-id']).toBe('w1')
    expect(collapseId).toBe('project:w1')
    // A tap opens the chat that asked.
    expect((payload.sa as { chatId: string }).chatId).toBe('c2')
    const done = composePush({ kind: 'done', machineName: 'Mac' })
    expect((done.payload.aps as { alert: { body: string } }).alert.body).not.toMatch(/Tap to see/)
  })

  it('composes done and needs-you with sensible defaults', () => {
    const done = composePush({ kind: 'done', machineName: 'Mac', detail: 'Pushed v1.2' })
    expect((done.payload.aps as { alert: { body: string; title: string } }).alert).toMatchObject({
      title: 'Claude is done',
      body: 'Pushed v1.2'
    })
    const needs = composePush({ kind: 'needs-you', machineName: 'Mac' })
    expect((needs.payload.aps as { alert: { body: string } }).alert.body).toBe(
      'The agent is waiting for your input.'
    )
  })

  it('targets devices with a token that are not on screen, honoring the banner prefs', () => {
    expect(pushTargets('approval', new Set()).map((t) => t.deviceId)).toEqual(['a', 'b'])
    expect(pushTargets('approval', new Set(['a'])).map((t) => t.deviceId)).toEqual(['b'])
    expect(pushTargets('done', new Set()).find((t) => t.deviceId === 'b')?.env).toBe('sandbox')
    h.prefs.done = false
    expect(pushTargets('done', new Set())).toEqual([])
    h.prefs.needsYou = false
    expect(pushTargets('approval', new Set())).toEqual([])
  })

  it('composes a test banner and never fans it out', () => {
    const { payload } = composePush({ kind: 'test', machineName: 'Mac' })
    expect(payload).toMatchObject({
      aps: { alert: { title: 'Notifications are on' }, category: 'DONE' },
      sa: { kind: 'test' }
    })
    expect(pushTargets('test', new Set())).toEqual([])
  })
})

describe('a run of Mac-only questions', () => {
  it('is one notice to the phone, then another only after a while', () => {
    const t = 1_000_000
    expect(macOnlyPushDue(undefined, t)).toBe(true)
    expect(macOnlyPushDue(t, t + 5_000)).toBe(false)
    expect(macOnlyPushDue(t, t + MAC_ONLY_PUSH_GAP_MS - 1)).toBe(false)
    expect(macOnlyPushDue(t, t + MAC_ONLY_PUSH_GAP_MS)).toBe(true)
  })

  it('a project push with one question carries its buttons, sealed, under the ASK category', () => {
    const ask = { question: 'Release 2.1.36 as a beta?', options: ['Release', 'Not yet'], at: 1234 }
    const plain = composePush({
      kind: 'needs-you',
      workspaceId: 'w1',
      chatId: 'c9',
      machineName: 'Mac',
      digest: { title: 'Needs you', body: 'Release 2.1.36 as a beta?', ask }
    })
    expect((plain.payload.aps as { category: string }).category).toBe('ASK')
    const key = Buffer.alloc(32, 7)
    const mid = 'cd'.repeat(32)
    const { payload } = sealPushFor(plain, key, mid)
    // Nothing of the question or its options in the clear.
    const clear = JSON.stringify({ ...payload, sa: { ...(payload.sa as object), e: '' } })
    for (const w of ['Release', 'Not yet', 'c9', 'ASK']) expect(clear).not.toContain(w)
    const opened = openPush(key, mid, (payload.sa as { e: string }).e)!
    expect(opened.category).toBe('ASK')
    expect(opened.chatId).toBe('c9')
    expect(opened.ask).toEqual(ask)
    // APNs carries 4 KB: a four-option ask with a long question still fits, sealed and in base64.
    const big = composePush({
      kind: 'needs-you',
      workspaceId: 'w1',
      chatId: 'c9',
      machineName: 'Mac',
      digest: {
        title: 'Needs you · 3 questions',
        body: 'x'.repeat(400),
        ask: {
          question: 'q'.repeat(400),
          options: ['a'.repeat(60), 'b'.repeat(60), 'c'.repeat(60), 'd'.repeat(60)],
          at: 1
        }
      }
    })
    expect(Buffer.byteLength(JSON.stringify(sealPushFor(big, key, mid).payload))).toBeLessThan(4096)
    // No question, no buttons.
    const none = composePush({
      kind: 'needs-you',
      workspaceId: 'w1',
      chatId: 'c9',
      machineName: 'Mac',
      digest: { title: 'Needs you', body: 'x' }
    })
    expect((none.payload.aps as { category: string }).category).toBe('DONE')
  })
})
