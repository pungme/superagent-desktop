import { beforeEach, expect, it, vi } from 'vitest'

/** The one question of a check: whose it is, how long its answer lasts, and that a Stop leaves none behind. */
const h = vi.hoisted(() => ({ cards: [] as { text: string; signal: AbortSignal; say: (a: string) => void }[], owner: 'project' }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./automation', () => ({}))
vi.mock('./browser', () => ({ destroyBrowserPane: () => undefined, getPaneWebContents: () => undefined }))
vi.mock('./store', () => ({ DESKTOP_WORKSPACE_ID: 'd', kvGet: () => null, kvSet: () => undefined }))
vi.mock('./user-app-lock', () => ({ TAKE_OUT: '' }))
vi.mock('./ship-owner', () => ({ ownerOf: async () => h.owner, folderBehind: async () => undefined, homeOf: (f: string) => f, mayRead: async () => 'yes' }))
vi.mock('./hooks', () => ({
  requestApprovalOutcome: (...a: unknown[]) =>
    new Promise((say) => {
      const signal = a[7] as AbortSignal
      h.cards.push({ text: String(a[3]), signal, say })
      signal.addEventListener('abort', () => say('expired'))
    })
}))
import { askOnce, dropAddress, endShipRound, endYes, stillOurs } from './ship-session'
import { newShipState, type ShipState } from './ship-state'

let s: ShipState
let n = 0
let chat = ''
beforeEach(() => {
  h.cards = []
  h.owner = 'project'
  chat = `chat-${++n}`
  s = newShipState(chat, { check: 'c-1', appId: 'a', name: 'Corner Cafe', live: false, origin: 'http://localhost:4173', folder: '/work/shop' })
})
const ask = async (yes: boolean, sim = false): Promise<void> => {
  const p = askOnce(chat, s, 'POST http://localhost:4173/a', sim)
  await vi.waitFor(() => expect(h.cards.length).toBeGreaterThan(0))
  h.cards.at(-1)!.say(yes ? 'yes' : 'no')
  await p
}

it('is asked once, and the answer ends with the check, with Stop and with its address', async () => {
  for (const end of [() => endYes(s), () => endShipRound(chat, true), () => endShipRound(chat, false), () => dropAddress(chat, s)]) {
    await ask(true)
    expect(s.yes).toBe(true)
    const cards = h.cards.length
    await askOnce(chat, s, 'again')
    expect(h.cards).toHaveLength(cards)
    end()
    expect([s.yes, s.simYes]).toEqual([undefined, undefined])
  }
  expect(s.origin).toBeUndefined()
})
it('a card that a Stop took away leaves no answer, and not one for the next question', async () => {
  const first = askOnce(chat, s, 'POST x')
  await vi.waitFor(() => expect(h.cards).toHaveLength(1))
  endShipRound(chat, true)
  h.cards[0].say('yes')
  await first
  expect(s.yes).toBeUndefined()
  expect(s.asking).toBeUndefined()
})
it('pressing in the simulator is a question of its own', async () => {
  await ask(true)
  expect(s.simYes).toBeUndefined()
  await ask(false, true)
  expect([s.yes, s.simYes]).toEqual([true, false])
  expect(h.cards.map((c) => c.text.split('\n')[0])).toEqual(['Let Corner Cafe save and send while it is checked', 'Press and type in Corner Cafe in the simulator while it is checked'])
})
it('says the project’s name only when the program is known to be the project’s', async () => {
  h.owner = 'unknown'
  expect(await stillOurs(s)).toBe(true)
  void askOnce(chat, s, 'POST x')
  await vi.waitFor(() => expect(h.cards).toHaveLength(1))
  expect(h.cards[0].text).toMatch(/^Let localhost:4173 save and send/)
  expect(h.cards[0].text).toContain('could not tell whether this program belongs to your project')
  endYes(s)
})
it('another program at the address is not the app, and before sending it is looked at anew', async () => {
  expect(await stillOurs(s)).toBe(true)
  h.owner = 'other'
  // Three seconds old is good enough to look, never to send.
  expect(await stillOurs(s)).toBe(true)
  expect(await stillOurs(s, true)).toBe(false)
})
