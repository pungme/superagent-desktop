import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const s = vi.hoisted(() => ({
  project: '',
  copy: '',
  did: [] as unknown[][],
  images: ['/data/card-images/k1/1-a.png'] as string[],
  browser: null as string | null,
  page: null as null | { url: string },
  contact: null as null | Record<string, unknown>,
  owner: null as string | null,
  open: [] as { chatId: string; udid: string }[],
  bootFails: false,
  kv: {} as Record<string, string>
}))

vi.mock('electron', () => {
  const img = (ok: boolean): unknown => ({
    isEmpty: () => !ok,
    getSize: () => ({ width: 700, height: 500 }),
    resize: () => img(ok),
    toJPEG: () => Buffer.from('jpeg')
  })
  return {
    nativeImage: {
      createFromPath: () => img(true),
      createFromBuffer: (b: Buffer) => img(b.toString() !== 'not a picture')
    }
  }
})
vi.mock('../store', () => ({
  kvGet: (k: string) => s.kv[k],
  kvSet: (k: string, v: string) => (s.kv[k] = v),
  announceBoard: (ws: string) => s.did.push(['announce', ws]),
  chatCwd: (id: string) => (id === 'c2' ? s.copy : s.project),
  getCard: (id: string) => (id === 'k1' ? { id, workspaceId: 'w1', images: s.images } : undefined),
  getChat: (id: string) =>
    ({
      c1: { id, workspaceId: 'w1' },
      c2: { id, workspaceId: 'w1' },
      x: { id, workspaceId: 'w2' }
    })[id],
  getWorkspace: (id: string) => (id === 'w1' ? { id } : undefined),
  getWorkspacePath: (id: string) => (id === 'w1' ? s.project : undefined),
  removeCardAndTell: (id: string) => s.did.push(['removeCard', id]),
  removeCardImage: (id: string, p: string) => s.did.push(['removeImage', id, p]),
  saveCardImage: (id: string, name: string) =>
    id === 'k1' ? (s.did.push(['image', name]), '/x') : null
}))
const tidy = (o: object): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]))
vi.mock('../contacts', () => ({
  // Kept trimmed, as the real ones are.
  addContact: (ws: string, set: Record<string, unknown>) => {
    if (!set.name) return null
    s.did.push(['add', set.name])
    const { fields: f, ...plain } = tidy(set)
    return (s.contact = {
      ...{ org: '', email: '', channel: '', ask: '', status: 'not_sent', followUp: '', notes: '' },
      ...{ id: 'new', workspaceId: ws, history: [] },
      ...plain,
      fields: { budget: (f as Record<string, string>)?.Budget ?? '' }
    })
  },
  deleteContact: (id: string) => s.did.push(['removeContact', id]),
  getContact: () => s.contact,
  listContacts: () => [s.contact],
  listFields: () => [{ key: 'budget', label: 'Budget', type: 'number' }],
  updateContact: (id: string, set: object, by: string, note?: string) => {
    s.did.push(['update', id, set, by, note])
    const { fields: f, ...plain } = tidy(set)
    const old = s.contact!.fields as Record<string, string>
    return (s.contact = {
      ...s.contact,
      ...plain,
      fields: { budget: (f as Record<string, string>)?.Budget ?? old.budget }
    })
  }
}))
vi.mock('../external-browser', () => ({
  browserName: () => 'Brave',
  externalBrowserForPane: () => s.browser
}))
vi.mock('../agent-page', () => ({
  agentPagePicture: async () =>
    s.page && { jpeg: Buffer.from('jpeg'), url: s.page.url, title: 'T', app: 'Brave' }
}))
vi.mock('../automation', () => ({ snap: async () => Buffer.from('jpeg') }))
vi.mock('../simulator', () => ({
  bootDevice: async (u: string) => {
    if (s.bootFails) throw new Error('no')
    s.did.push(['boot', u])
  },
  listDevices: async () => [
    { udid: 'P', name: 'iPhone 17', runtime: 'iOS 27 0', state: 'Shutdown' },
    { udid: 'W', name: 'Apple Watch', runtime: 'watchOS 27 0', state: 'Shutdown' }
  ],
  noteSimulatorOpen: (chatId: string, udid: string) => s.open.push({ chatId, udid }),
  openSimulators: () => s.open,
  simFamily: (d: { name: string }) => (d.name.startsWith('iPhone') ? 'iphone' : 'other'),
  simOwners: { takenBy: () => new Set(s.owner ? ['P'] : []) },
  touchSimulator: (id: string) => s.did.push(['touch', id])
}))
vi.mock('../sim-handoff', () => ({
  reservationOver: () => {},
  reserveSimulator: () => !s.owner,
  holderOf: async () => (s.owner ? { chatId: 'c9', name: '#9', kind: s.owner } : null),
  waitForSimulator: async () => {
    s.did.push(['handedOver'])
    s.owner = null
    return { took: true }
  }
}))
vi.mock('../sim-cleanup', () => ({ makeRoomForBoot: async () => '' }))

import { panelsRpc } from './panels-rpc'

const ask = async (m: string, p: unknown): Promise<Record<string, unknown>> => {
  const r = await panelsRpc(m, p)
  if (!r) throw new Error('not answered')
  return (
    r.ok ? { ...(r.result as object) } : { error: r.error.code, message: r.error.message }
  ) as never
}

beforeEach(() => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sa-panels-')))
  s.project = join(root, 'project')
  s.copy = join(root, 'copy')
  for (const [d, t] of [
    [s.project, 'main\n'],
    [s.copy, 'copy\n']
  ] as const) {
    mkdirSync(d)
    writeFileSync(join(d, 'a.txt'), t)
  }
  writeFileSync(join(root, 'secret'), 'no')
  Object.assign(s, { did: [], browser: null, page: null, owner: null, open: [], bootFails: false })
  s.kv = {}
  s.contact = {
    id: 'p1',
    workspaceId: 'w1',
    name: 'Ana',
    notes: 'old',
    fields: { budget: '10' },
    history: Array.from({ length: 40 }, (_, i) => ({ at: i }))
  }
})

describe('files', () => {
  it('opens and saves the copy the chat works in', async () => {
    const a = await ask('panels.fileOpen', { workspaceId: 'w1', path: 'a.txt', chatId: 'c2' })
    expect(a.text).toBe('copy\n')
    expect(
      await ask('panels.fileWrite', {
        workspaceId: 'w1',
        path: 'a.txt',
        chatId: 'c2',
        rev: a.rev,
        text: 'new\n'
      })
    ).toMatchObject({ saved: true })
    expect(readFileSync(join(s.copy, 'a.txt'), 'utf8')).toBe('new\n')
    expect(readFileSync(join(s.project, 'a.txt'), 'utf8')).toBe('main\n')
  })
  it('says the file changed instead of replacing it', async () => {
    const a = await ask('panels.fileOpen', { workspaceId: 'w1', path: 'a.txt' })
    writeFileSync(join(s.project, 'a.txt'), 'an agent’s\n')
    expect(
      await ask('panels.fileWrite', { workspaceId: 'w1', path: 'a.txt', rev: a.rev, text: 'mine' })
    ).toEqual({ saved: false, reason: 'changed' })
    expect(readFileSync(join(s.project, 'a.txt'), 'utf8')).toBe('an agent’s\n')
  })
  it('stays in the project, whatever chat is named', async () => {
    expect(await ask('panels.fileOpen', { workspaceId: 'w1', path: '../secret' })).toMatchObject({
      ok: false
    })
    expect(
      await ask('panels.fileWrite', { workspaceId: 'w1', path: '../secret', rev: 'x', text: 'y' })
    ).toMatchObject({ error: 'not-found' })
    // Another project's chat does not lend its folder.
    const a = await ask('panels.fileOpen', { workspaceId: 'w2', path: 'a.txt', chatId: 'c2' })
    expect(a.ok).toBe(false)
  })
})

describe('contacts', () => {
  it('lists them with the end of their history', async () => {
    const r = await ask('panels.contacts', { workspaceId: 'w1' })
    expect((r.contacts as { history: unknown[] }[])[0].history).toHaveLength(12)
    expect(r.fields).toHaveLength(1)
  })
  it('changes only what was asked, as the person', async () => {
    const r = await ask('panels.contactSave', {
      workspaceId: 'w1',
      id: 'p1',
      set: { status: 'yes' },
      note: 'Called'
    })
    expect(r.saved).toBe(true)
    expect(s.did).toEqual([['update', 'p1', { status: 'yes' }, 'you', 'Called']])
  })
  it('does not write over what changed on the Mac meanwhile', async () => {
    for (const p of [
      { set: { notes: 'mine' }, was: { notes: 'older' } },
      { set: { fields: { Budget: '5' } }, was: { fields: { Budget: '7' } } }
    ])
      expect(await ask('panels.contactSave', { workspaceId: 'w1', id: 'p1', ...p })).toMatchObject({
        saved: false,
        contact: { notes: 'old' }
      })
    expect(s.did).toEqual([])
    expect(
      await ask('panels.contactSave', {
        workspaceId: 'w1',
        id: 'p1',
        set: { fields: { Budget: '5' } },
        was: { fields: { Budget: '10' } }
      })
    ).toMatchObject({ saved: true })
  })
  it('needs a name, and says when one is gone', async () => {
    expect(await ask('panels.contactSave', { workspaceId: 'w1', set: { org: 'x' } })).toMatchObject(
      { error: 'bad-params' }
    )
    s.contact = null
    expect(
      await ask('panels.contactSave', { workspaceId: 'w1', id: 'p1', set: { org: 'x' } })
    ).toMatchObject({ error: 'not-found' })
  })
})

describe('a contact save sent again because its answer got lost', () => {
  const save = (p: object): Promise<Record<string, unknown>> =>
    ask('panels.contactSave', { workspaceId: 'w1', key: 'one', ...p })

  it('makes one contact, also with the name changed in between', async () => {
    const a = await save({ set: { name: ' Mei ', org: 'Tern' } })
    expect(await save({ set: { name: ' Mei ', org: 'Tern' } })).toEqual(a)
    expect(await save({ set: { name: 'Mei Lin' } })).toMatchObject({
      saved: true,
      contact: { id: 'new', name: 'Mei Lin', org: '' }
    })
    expect(s.did.filter((d) => d[0] === 'add')).toHaveLength(1)
    // Another sheet, another contact.
    await save({ set: { name: 'Mei' }, key: 'two' })
    expect(s.did.filter((d) => d[0] === 'add')).toHaveLength(2)
  })
  it('writes the note once, and is not mistaken for a change on the Mac', async () => {
    const p = { id: 'p1', set: { notes: 'new ' }, was: { notes: 'old' }, note: 'Called' }
    await save(p)
    expect(await save(p)).toMatchObject({ saved: true, contact: { notes: 'new' } })
    expect(s.did).toEqual([['update', 'p1', { notes: 'new ' }, 'you', 'Called']])
    // With one thing more, only that is written.
    const f = { fields: { Budget: '5' } }
    await save({ ...p, set: { ...p.set, ...f }, was: { ...p.was, fields: { Budget: '10' } } })
    expect(s.did.slice(1)).toEqual([['update', 'p1', f, 'you', undefined]])
    // Taken back: what it was comes back.
    await save({ ...p, set: f, was: { fields: { Budget: '10' } } })
    expect(s.contact).toMatchObject({ notes: 'old', fields: { budget: '5' } })
  })
  it('still does not write over what changed on the Mac since', async () => {
    const p = { id: 'p1', set: { notes: 'mine' }, was: { notes: 'old' }, note: 'Called' }
    await save(p)
    s.contact = { ...s.contact, notes: 'the Mac’s' }
    // Nothing new from the phone: it was saved, and the Mac's later change stays.
    expect(await save(p)).toMatchObject({ saved: true, contact: { notes: 'the Mac’s' } })
    expect(await save({ ...p, set: { notes: 'mine 2' } })).toMatchObject({ saved: false })
    expect(s.did).toHaveLength(1)
    // Shown the Mac's, the person saves again.
    expect(
      await save({ ...p, set: { notes: 'mine 2' }, was: { notes: 'the Mac’s' } })
    ).toMatchObject({ saved: true, contact: { notes: 'mine 2' } })
    expect(s.did.slice(1)).toEqual([['update', 'p1', { notes: 'mine 2' }, 'you', undefined]])
  })
  it('says so when it was removed meanwhile', async () => {
    await save({ set: { name: 'Mei' } })
    s.contact = null
    expect(await save({ set: { name: 'Mei' } })).toMatchObject({ error: 'not-found' })
  })
})

describe('board', () => {
  it('reads and deletes only pictures the card names', async () => {
    expect(await ask('panels.cardImage', { id: 'k1', path: '/etc/passwd' })).toMatchObject({
      error: 'not-found'
    })
    expect(await ask('panels.cardImage', { id: 'k1', path: s.images[0] })).toMatchObject({
      data: expect.any(String)
    })
    await ask('panels.cardImageRemove', { id: 'k1', path: '/etc/passwd' })
    expect(s.did.some((d) => d[0] === 'removeImage')).toBe(false)
    await ask('panels.cardImageRemove', { id: 'k1', path: s.images[0] })
    expect(s.did).toContainEqual(['removeImage', 'k1', s.images[0]])
  })
  it('takes a picture and nothing else', async () => {
    const data = (t: string): string => Buffer.from(t).toString('base64')
    expect(
      await ask('panels.cardImageAdd', { id: 'k1', name: 'a.jpg', data: data('not a picture') })
    ).toMatchObject({ error: 'bad-params' })
    expect(
      await ask('panels.cardImageAdd', { id: 'k1', name: 'a.jpg', data: data('fine') })
    ).toMatchObject({ id: 'k1' })
    expect(s.did).toEqual([
      ['image', 'a.jpg'],
      ['announce', 'w1']
    ])
  })
  it('deletes a card', async () => {
    await ask('panels.cardRemove', { id: 'k1' })
    expect(s.did).toEqual([['removeCard', 'k1']])
  })
})

describe('a page in the person’s own browser', () => {
  it('leaves the built-in one to the rest of rpc.ts', async () => {
    for (const m of ['browser.screenshot', 'browser.open', 'browser.nav', 'browser.input'])
      expect(await panelsRpc(m, { chatId: 'c1', url: 'a' })).toBeNull()
  })
  it('sends the agent’s page, says which app, and spares a still one', async () => {
    s.browser = 'brave'
    expect(await ask('browser.screenshot', { chatId: 'c1' })).toMatchObject({
      error: 'unavailable'
    })
    s.page = { url: 'https://shop.example/' }
    const a = await ask('browser.screenshot', { chatId: 'c1', maxWidth: 700 })
    expect(a).toMatchObject({ app: 'Brave', url: 'https://shop.example/', width: 700 })
    expect(await ask('browser.screenshot', { chatId: 'c1', have: a.digest })).toMatchObject({
      unchanged: true,
      jpeg: ''
    })
  })
  it('is only to look at: no page is opened, used or moved from the phone', async () => {
    s.browser = 'brave'
    s.page = { url: 'https://shop.example/' }
    for (const m of ['browser.nav', 'browser.input', 'browser.open'])
      expect(await ask(m, { chatId: 'c1', action: 'back', url: 'a.example' })).toMatchObject({
        error: 'unavailable',
        message: expect.stringContaining('Brave')
      })
    expect(s.did).toEqual([])
  })
})

describe('simulators', () => {
  it('lists phones and pads, and says which are taken', async () => {
    s.owner = 'working'
    expect(await ask('panels.simDevices', { chatId: 'c1' })).toMatchObject({
      devices: [{ udid: 'P', busy: true, mine: false, on: false }]
    })
    expect(await ask('panels.simStart', { chatId: 'c1', udid: 'P' })).toMatchObject({
      error: 'unavailable'
    })
  })
  it('takes one over from a conversation that runs nothing', async () => {
    s.owner = 'idle'
    expect(await ask('panels.simDevices', { chatId: 'c1' })).toMatchObject({
      devices: [{ busy: false }]
    })
    await ask('panels.simStart', { chatId: 'c1', udid: 'P' })
    await vi.waitFor(() => expect(s.open).toEqual([{ chatId: 'c1', udid: 'P' }]))
    expect(s.did).toContainEqual(['handedOver'])
  })
  it('turns one on for this conversation', async () => {
    await ask('panels.simStart', { chatId: 'c1', udid: 'P' })
    await vi.waitFor(() => expect(s.open).toEqual([{ chatId: 'c1', udid: 'P' }]))
    expect(await ask('panels.simDevices', { chatId: 'c1' })).toMatchObject({
      devices: [{ mine: true }],
      starting: undefined
    })
    expect(await ask('panels.simStart', { chatId: 'c1', udid: 'W' })).toMatchObject({
      error: 'not-found'
    })
  })
  it('says when it could not', async () => {
    s.bootFails = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await ask('panels.simStart', { chatId: 'c1', udid: 'P' })
    await vi.waitFor(async () =>
      expect((await ask('panels.simDevices', { chatId: 'c1' })).failed).toBeTruthy()
    )
  })
  it('counts a touch from the phone as use, and lets the touch through', async () => {
    expect(await panelsRpc('sim.input', { chatId: 'c1', action: { type: 'tap' } })).toBeNull()
    expect(s.did).toEqual([['touch', 'c1']])
  })
})
