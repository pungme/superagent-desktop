import { createHash } from 'crypto'
import { nativeImage } from 'electron'
import { z } from 'zod'
import type {
  PanelsMethod,
  RpcErrorCode,
  WireBrowserShot,
  WireContacts,
  WireContactSaved,
  WireSimDevices
} from '../../shared/companion-protocol'
import { frameWanted, mirrorShotWidth } from '../../shared/mirror-shot'
import {
  announceBoard,
  chatCwd,
  getCard,
  getChat,
  getWorkspace,
  getWorkspacePath,
  kvGet,
  kvSet,
  removeCardAndTell,
  removeCardImage,
  saveCardImage
} from '../store'
import {
  addContact,
  deleteContact,
  getContact,
  listContacts,
  listFields,
  updateContact,
  type Contact
} from '../contacts'
import { browserName, externalBrowserForPane } from '../external-browser'
import { agentPagePicture } from '../agent-page'
import {
  bootDevice,
  listDevices,
  noteSimulatorOpen,
  openSimulators,
  simFamily,
  simOwners,
  touchSimulator
} from '../simulator'
import { holderOf, reservationOver, reserveSimulator, waitForSimulator } from '../sim-handoff'
import { canTakeOver } from '../../shared/sim-handoff'
import { makeRoomForBoot } from '../sim-cleanup'
import { sentWhole } from './board-cards'
import { editablePath, openForEdit, saveEdit } from './phone-files'
import type { RpcResult } from './rpc'

/**
 * Phone work package D. Project panels: files, board, contacts, browser and simulator (rows 14, 15, 16, 20, 24).
 * rpc.ts asks here first, so a new method needs no change there: add its name to `PanelsMethod` in
 * shared/companion-protocol.ts and a case below. It also answers `browser.*` for a conversation that
 * browses in the person's own browser, where the built-in pane those methods know is not the page.
 *
 * `PANELS_LEVEL` is `WireMachine.packages.panels`: 0 = not told to the phone, which then shows nothing of it.
 * 1 = every method of `PanelsMethod` (2026-12-27).
 */
export const PANELS_LEVEL: number = 1

const id = z.string().min(1).max(200)
const path = z.string().min(1).max(4000)
const fileOpen = z.object({ workspaceId: id, path, chatId: id.optional() })
const fileWrite = fileOpen.extend({
  rev: z.string().min(1).max(100),
  text: z.string().max(1_000_000)
})
const project = z.object({ workspaceId: id })
const byId = z.object({ id })
const contactSet = z
  .object({
    name: z.string().max(300),
    org: z.string().max(300),
    email: z.string().max(300),
    channel: z.string().max(300),
    ask: z.string().max(300),
    status: z.enum(['not_sent', 'sent', 'replied', 'yes', 'no']),
    followUp: z.string().max(40),
    notes: z.string().max(4000),
    /** By label, as everywhere. */
    fields: z.record(z.string().max(60), z.string().max(500))
  })
  .partial()
const contactSave = z.object({
  workspaceId: id,
  id: id.optional(),
  set: contactSet,
  /** What the phone last read of the things it changes. */
  was: contactSet.optional(),
  note: z.string().max(500).optional(),
  /** The phone's own name for this save: sent again after a lost answer, it is the same one. */
  key: z.string().min(1).max(100).optional()
})
const cardImage = z.object({ id, path })
const cardImageAdd = z.object({ id, name: z.string().max(200), data: z.string().max(1_400_000) })
const chat = z.object({ chatId: id })
const simStart = z.object({ chatId: id, udid: id })
const shot = z.object({
  chatId: id,
  maxWidth: z.number().optional(),
  have: z.string().max(100).optional()
})

const ok = (result: unknown = {}): RpcResult => ({ ok: true, result })
const fail = (code: RpcErrorCode, message: string): RpcResult => ({
  ok: false,
  error: { code, message }
})
const bad = (e: z.ZodError): RpcResult => fail('bad-params', e.message)

// --- files -------------------------------------------------------------------

function fileOf(p: { workspaceId: string; path: string; chatId?: string }): string | null {
  const own = getWorkspacePath(p.workspaceId)
  // A chat's copy counts only for the project it belongs to.
  const copy =
    p.chatId && getChat(p.chatId)?.workspaceId === p.workspaceId ? chatCwd(p.chatId) : undefined
  return editablePath(
    [copy, own].filter((r): r is string => !!r),
    p.path
  )
}
const OUTSIDE = 'That file is not one of this project’s, or cannot be changed from the phone.'

// --- contacts ----------------------------------------------------------------

/** Something the phone is about to change is not what it last read. */
function movedOn(c: Contact, was: z.infer<typeof contactSet> | undefined): boolean {
  if (!was) return false
  const { fields, ...plain } = was
  for (const [k, v] of Object.entries(plain)) if ((c as never)[k] !== v) return true
  if (!fields) return false
  const byLabel = new Map(listFields(c.workspaceId).map((f) => [f.label, f.key]))
  return Object.entries(fields).some(
    ([label, v]) => (c.fields[byLabel.get(label) ?? ''] ?? '') !== v
  )
}

type ContactSet = z.infer<typeof contactSet>
interface PhoneSave {
  key: string
  contactId: string
  /** As the phone sent it. */
  set: ContactSet
  /** What the contact held of it before, and after. */
  was: ContactSet
  after: ContactSet
  note?: string
}
/** The latest saves from phones, kept over a restart: that is one way for an answer to get lost. */
const SAVES_KEY = 'phone.contactSaves'
const SAVES_KEPT = 20
function phoneSaves(): PhoneSave[] {
  try {
    const all = JSON.parse(kvGet(SAVES_KEY) ?? '[]')
    return Array.isArray(all) ? all : []
  } catch {
    return []
  }
}
function keepSave(s: PhoneSave): void {
  const others = phoneSaves().filter((x) => x.key !== s.key)
  kvSet(SAVES_KEY, JSON.stringify([...others, s].slice(-SAVES_KEPT)))
}

const both = (a: ContactSet, b: ContactSet): ContactSet => ({
  ...a,
  ...b,
  ...(a.fields || b.fields ? { fields: { ...a.fields, ...b.fields } } : {})
})
/** What a contact holds of the things `like` names; what a new one starts with for none. */
function holds(c: Contact | null, like: ContactSet): ContactSet {
  const { fields, ...plain } = like
  const byLabel = new Map(c ? listFields(c.workspaceId).map((f) => [f.label, f.key]) : [])
  const each = <T>(o: object, v: (k: string) => T): Record<string, T> =>
    Object.fromEntries(Object.keys(o).map((k) => [k, v(k)]))
  return {
    ...each(plain, (k) => (c ? (c as never)[k] : k === 'status' ? 'not_sent' : '')),
    ...(fields ? { fields: each(fields, (l) => c?.fields[byLabel.get(l) ?? ''] ?? '') } : {})
  }
}
/** The things in `a` that `b` does not have, or has otherwise. */
function differing(a: ContactSet, b: ContactSet): ContactSet {
  const { fields, ...plain } = a
  const rest = <T extends object>(x: T, y: object): T =>
    Object.fromEntries(Object.entries(x).filter(([k, v]) => (y as never)[k] !== v)) as T
  const f = rest(fields ?? {}, b.fields ?? {})
  return { ...rest(plain, b), ...(Object.keys(f).length ? { fields: f } : {}) }
}
/** The things in `a` that `like` names. */
function only(a: ContactSet, like: ContactSet): ContactSet {
  const pick = <T extends object>(x: T, y: object): T =>
    Object.fromEntries(Object.entries(x).filter(([k]) => k in y)) as T
  const { fields, ...plain } = a
  return {
    ...pick(plain, like),
    ...(fields && like.fields ? { fields: pick(fields, like.fields) } : {})
  }
}

/**
 * A save that was done before and whose answer never reached the phone. Only what the person changed
 * since is new, and what they took back goes back to what it was; the note is written once.
 */
function saveAgain(
  earlier: PhoneSave,
  set: ContactSet,
  was: ContactSet | undefined,
  note: string | undefined
): RpcResult {
  const c = getContact(earlier.contactId)
  if (!c) return fail('not-found', 'This contact was removed on the Mac.')
  const wanted = both(earlier.was, set)
  const change = differing(wanted, earlier.set)
  if (movedOn(c, only(both(was ?? {}, earlier.after), change))) {
    // The phone takes over what the Mac has now: that is what it changes from next time.
    const now = holds(c, wanted)
    keepSave({ ...earlier, set: now, was: now, after: now })
    return ok({ saved: false, contact: forPhone(c) } satisfies WireContactSaved)
  }
  const more = note && note !== earlier.note ? note : undefined
  const next = Object.keys(change).length || more ? updateContact(c.id, change, 'you', more) : c
  if (!next) return fail('not-found', 'This contact was removed on the Mac.')
  keepSave({
    ...earlier,
    set: wanted,
    was: both(holds(c, set), earlier.was),
    // Only what was written now: the rest may have changed on the Mac, and the phone has not seen that.
    after: both(earlier.after, holds(next, change)),
    note: note ?? earlier.note
  })
  return ok({ saved: true, contact: forPhone(next) } satisfies WireContactSaved)
}

/** The list carries the latest of each contact's history: the whole of it is for one screen. */
const HISTORY_SENT = 12
const forPhone = (c: Contact): Contact => ({ ...c, history: c.history.slice(-HISTORY_SENT) })

// --- pictures ----------------------------------------------------------------

/** A JPEG no wider than `width` and no bigger than `max` bytes; undefined for what is not a picture. */
function jpegOf(img: Electron.NativeImage, width: number, max: number): Buffer | undefined {
  if (img.isEmpty()) return undefined
  if (img.getSize().width > width) img = img.resize({ width })
  let quality = 76
  let out = img.toJPEG(quality)
  while (out.length > max && quality > 30) out = img.toJPEG((quality -= 12))
  return out
}
/** Base64 twice over, it must stay under the relay's limit (fit-frame.ts), as `PHONE_IMAGE_BYTES` in rpc.ts. */
const CARD_IMAGE_BYTES = 540_000
const PAGE_IMAGE_BYTES = 140_000

/** The frame each conversation's phone was last sent, for one that does not say what it holds. */
const lastFrame = new Map<string, string>()

// --- the simulator -----------------------------------------------------------

const starting = new Map<string, string>()
const failed = new Map<string, string>()

/** Another conversation works or tests on it. One that runs nothing hands it over, as between agents. */
async function heldByWork(udid: string, chatId: string): Promise<boolean> {
  const taken = simOwners.takenBy(chatId)
  if (!taken.has(udid.toUpperCase()) && !taken.has(udid)) return false
  const h = await holderOf(udid, chatId)
  return !!h && !canTakeOver(h.kind)
}

async function simDevices(chatId: string): Promise<WireSimDevices> {
  const mine = openSimulators().find((s) => s.chatId === chatId)?.udid
  const known = (await listDevices()).filter((d) => simFamily(d) !== 'other')
  const devices = await Promise.all(
    known.map(async (d) => ({
      udid: d.udid,
      name: d.name,
      runtime: d.runtime,
      on: d.state === 'Booted',
      mine: d.udid === mine,
      busy: await heldByWork(d.udid, chatId)
    }))
  )
  return { devices, starting: starting.get(chatId), failed: failed.get(chatId) }
}

/** Turned on as an agent's would be: its own device, and room made for it first. */
async function startSimulator(chatId: string, udid: string): Promise<void> {
  try {
    await makeRoomForBoot(udid, chatId)
    await bootDevice(udid)
    noteSimulatorOpen(chatId, udid)
    touchSimulator(chatId)
  } catch (err) {
    console.error('[panels] simulator:', err)
    failed.set(chatId, 'The Mac could not turn this simulator on. Try again, or another one.')
  } finally {
    starting.delete(chatId)
    reservationOver(chatId, udid)
  }
}

// --- a page in the person's own browser ----------------------------------------

/** `browser.*` for a conversation that browses there; null leaves it to the built-in pane's own answers. */
async function ownBrowser(method: string, params: unknown): Promise<RpcResult | null> {
  const chatId = (params as { chatId?: unknown } | null)?.chatId
  const c = typeof chatId === 'string' ? getChat(chatId) : undefined
  if (!c) return null
  const base = `${c.workspaceId}::${c.id}`
  const app = externalBrowserForPane(base)
  if (!app) return null
  const name = browserName(app)
  switch (method) {
    case 'browser.screenshot': {
      const p = shot.safeParse(params)
      if (!p.success) return bad(p.error)
      const { snap } = await import('../automation')
      const width = mirrorShotWidth(p.data.maxWidth)
      const got = await agentPagePicture(base, (page) => snap(page, width))
      if (!got) return fail('unavailable', `The agent has no page open in ${name} right now.`)
      let img = nativeImage.createFromBuffer(got.jpeg)
      const jpeg = jpegOf(img, width, PAGE_IMAGE_BYTES)
      if (!jpeg) return fail('unavailable', 'the browser did not produce a frame')
      img = nativeImage.createFromBuffer(jpeg)
      const digest = createHash('sha1').update(jpeg).digest('hex')
      const wanted = frameWanted(digest, p.data.have, lastFrame.get(c.id))
      lastFrame.set(c.id, digest)
      const result: WireBrowserShot = {
        url: got.url,
        title: got.title,
        canGoBack: false,
        canGoForward: false,
        ...img.getSize(),
        jpeg: wanted ? jpeg.toString('base64') : '',
        digest,
        app: got.app,
        ...(wanted ? {} : { unchanged: true })
      }
      return ok(result)
    }
    case 'browser.open':
      return fail(
        'unavailable',
        `This conversation browses in ${name} on the Mac. Only its agent opens pages there; from here you can look at them.`
      )
    default:
      return fail(
        'unavailable',
        `This page is open in ${name} on the Mac. Here you can only look at it.`
      )
  }
}
const OWN_BROWSER = new Set(['browser.screenshot', 'browser.open', 'browser.nav', 'browser.input'])

/** The answer to one of this package's methods, or null when the method is not one it answers. */
export async function panelsRpc(
  method: string,
  params: unknown,
  /** Which paired phone asks. */
  phone = ''
): Promise<RpcResult | null> {
  if (OWN_BROWSER.has(method)) return ownBrowser(method, params)
  if (method === 'sim.input') {
    // Used from the phone, it is in use: not handed on or turned off as idle.
    const p = chat.safeParse(params)
    if (p.success) touchSimulator(p.data.chatId)
    return null
  }
  switch (method as PanelsMethod) {
    case 'panels.fileOpen': {
      const p = fileOpen.safeParse(params)
      if (!p.success) return bad(p.error)
      const file = fileOf(p.data)
      return ok(file ? openForEdit(file) : { ok: false, why: OUTSIDE })
    }
    case 'panels.fileWrite': {
      const p = fileWrite.safeParse(params)
      if (!p.success) return bad(p.error)
      const file = fileOf(p.data)
      if (!file) return fail('not-found', OUTSIDE)
      try {
        return ok(saveEdit(file, p.data.rev, p.data.text))
      } catch (err) {
        console.error('[panels] save:', err)
        return fail('unavailable', 'The Mac could not write this file. Nothing was changed.')
      }
    }
    case 'panels.contacts': {
      const p = project.safeParse(params)
      if (!p.success) return bad(p.error)
      if (!getWorkspace(p.data.workspaceId)) return fail('not-found', 'no such project')
      const result: WireContacts = {
        contacts: listContacts(p.data.workspaceId).map(forPhone),
        fields: listFields(p.data.workspaceId)
      }
      return ok(result)
    }
    case 'panels.contactSave': {
      const p = contactSave.safeParse(params)
      if (!p.success) return bad(p.error)
      const { workspaceId, set, was, note, key } = p.data
      const earlier = key ? phoneSaves().find((s) => s.key === key) : undefined
      if (earlier) return saveAgain(earlier, set, was, note)
      const keep = (c: Contact, before: ContactSet): void => {
        if (key) keepSave({ key, contactId: c.id, set, was: before, after: holds(c, set), note })
      }
      if (!p.data.id) {
        if (!getWorkspace(workspaceId)) return fail('not-found', 'no such project')
        const made = addContact(workspaceId, set, 'you')
        if (!made) return fail('bad-params', 'A contact needs a name.')
        keep(made, holds(null, set))
        return ok({ saved: true, contact: forPhone(made) } satisfies WireContactSaved)
      }
      const now = getContact(p.data.id)
      if (!now) return fail('not-found', 'This contact was removed on the Mac.')
      if (movedOn(now, was))
        return ok({ saved: false, contact: forPhone(now) } satisfies WireContactSaved)
      const before = holds(now, set)
      const next = updateContact(now.id, set, 'you', note)
      if (!next) return fail('not-found', 'This contact was removed on the Mac.')
      keep(next, before)
      return ok({ saved: true, contact: forPhone(next) } satisfies WireContactSaved)
    }
    case 'panels.contactRemove': {
      const p = byId.safeParse(params)
      if (!p.success) return bad(p.error)
      // Gone already is what was asked for.
      deleteContact(p.data.id)
      return ok()
    }
    case 'panels.cardRemove': {
      const p = byId.safeParse(params)
      if (!p.success) return bad(p.error)
      if (getCard(p.data.id)) removeCardAndTell(p.data.id)
      return ok()
    }
    case 'panels.cardImage': {
      const p = cardImage.safeParse(params)
      if (!p.success) return bad(p.error)
      // Only a picture the card names: a path is not a way to read the Mac's files.
      if (!getCard(p.data.id)?.images.includes(p.data.path))
        return fail('not-found', 'That picture is no longer on the card.')
      const jpeg = jpegOf(nativeImage.createFromPath(p.data.path), 1600, CARD_IMAGE_BYTES)
      if (!jpeg) return fail('not-found', 'That picture is no longer on the Mac.')
      return ok({ data: jpeg.toString('base64') })
    }
    case 'panels.cardImageAdd': {
      const p = cardImageAdd.safeParse(params)
      if (!p.success) return bad(p.error)
      const bytes = Buffer.from(p.data.data, 'base64')
      if (nativeImage.createFromBuffer(bytes).isEmpty())
        return fail('bad-params', 'That is not a picture.')
      if (!saveCardImage(p.data.id, p.data.name, bytes)) return fail('not-found', 'no such card')
      return cardNow(p.data.id, phone)
    }
    case 'panels.cardImageRemove': {
      const p = cardImage.safeParse(params)
      if (!p.success) return bad(p.error)
      // removeCardImage deletes the file it is given, so only one the card names.
      if (getCard(p.data.id)?.images.includes(p.data.path)) removeCardImage(p.data.id, p.data.path)
      return cardNow(p.data.id, phone)
    }
    case 'panels.simDevices': {
      const p = chat.safeParse(params)
      if (!p.success) return bad(p.error)
      if (!getChat(p.data.chatId)) return fail('not-found', 'no such chat')
      return ok(await simDevices(p.data.chatId))
    }
    case 'panels.simStart': {
      const p = simStart.safeParse(params)
      if (!p.success) return bad(p.error)
      const { chatId, udid } = p.data
      if (!getChat(chatId)) return fail('not-found', 'no such chat')
      if (starting.has(chatId)) return ok()
      const device = (await listDevices()).find((d) => d.udid === udid && simFamily(d) !== 'other')
      if (!device) return fail('not-found', 'That simulator is no longer on the Mac.')
      const inUse = 'Another conversation is using this simulator. Pick another one.'
      if (await heldByWork(udid, chatId)) return fail('unavailable', inUse)
      if (!reserveSimulator(chatId, udid)) {
        // Held by one that runs nothing: handed over now.
        const r = await waitForSimulator(chatId, device)
        if (!r.took || !reserveSimulator(chatId, udid)) return fail('unavailable', inUse)
      }
      failed.delete(chatId)
      starting.set(chatId, udid)
      void startSimulator(chatId, udid)
      return ok()
    }
    default:
      return null
  }
}

function cardNow(cardId: string, phone: string): RpcResult {
  const card = getCard(cardId)
  if (!card) return fail('not-found', 'no such card')
  announceBoard(card.workspaceId)
  sentWhole(phone, card.id)
  return ok(card)
}
