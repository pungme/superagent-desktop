import { broadcastToWindows } from './util'

/**
 * The one check for work that Superagent sends on by itself: a stop is newer than the work, or it is not.
 *
 * What the person writes, what they stop and what an agent is given have a place in one count (a clock can give two
 * of them the same time). A carry-on takes the place of the work it carries, not of the moment it is sent, and
 * `sendToAgent` drops it when a later stop stands, whoever stopped (window, phone, dot, "stop") and whoever carries on
 * (a limit, a sign-in, another account, model or agent, a run that died). It used to be asked place by place, and each
 * time one was missed (2026-12-31). A new way to carry on passes `place`; a new way to stop calls `personStopped`.
 * In memory only: a restart of Superagent forgets both.
 */
let count = 0
/** The last stop of each chat, and the chats where it still stands: no turn has read a later word of the person's. */
const stops = new Map<string, number>()
const standing = new Set<string>()
const given = new Map<string, number>()

/** The person did something now: its place. */
export const nextPlace = (): number => ++count
/** Work decided on now: any later stop is newer. */
export const placeNow = (): number => count

/** The person stopped the chat's work. The windows hear it: theirs may be about to carry on. */
export function personStopped(chatId: string): void {
  stops.set(chatId, ++count)
  standing.add(chatId)
  broadcastToWindows('chat:stopped', { chatId, place: count })
}
/** The place of the stop that stands in this chat, if one does. */
export const stopOf = (chatId: string): number | undefined => (standing.has(chatId) ? stops.get(chatId) : undefined)
/** The place of the chat's last stop, also once it is over. */
export const lastStop = (chatId: string): number => stops.get(chatId) ?? 0
export const stopOver = (chatId: string): void => void standing.delete(chatId)

/** The chat was given work; a notice is none. */
export const workGiven = (chatId: string, place: number): void => void given.set(chatId, Math.max(place, given.get(chatId) ?? 0))
/** The place of what the chat was given last: what a carry-on without a place of its own carries. */
export const workPlace = (chatId: string): number => given.get(chatId) ?? 0

/** A stop is newer than this work: nothing carries it on, also once later words of the person's have ended the stop. */
export const stoppedSince = (chatId: string, place = workPlace(chatId)): boolean => (stops.get(chatId) ?? 0) > place
