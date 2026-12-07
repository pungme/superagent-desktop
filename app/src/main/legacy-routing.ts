/**
 * Receipts for Conductor routing calls in turns no window showed. Main writes those turns into
 * the desktop transcript itself (companion/log.ts → toLegacyItems), and used to write a routing
 * call as a bare tool row with no target and no outcome; the window then read it as refused
 * ("Not closed", nothing after it) though the agent was closed. Here a routing call is held until
 * its result arrives and written once, with its target and what happened, like the window does.
 * No Electron: unit-tested in legacy-routing.test.ts.
 */
import type { WireEventData } from '../shared/companion-protocol'
import { agentIdOf } from '../shared/conductor'
import { isRedirectResult, outcomeOfResult, routingTool } from '../shared/routing-outcome'
import { toLegacyItems, type LegacyItem } from './transcript'

type ToolItem = Extract<LegacyItem, { kind: 'tool' }>

/** At most this many calls wait for their result per chat; past it the oldest is written as failed. */
const HOLD_MAX = 200

export class RoutingReceipts {
  private held = new Map<string, Map<string, ToolItem>>()

  /** The transcript items to append now for these events of one chat, in order. */
  take(chatId: string, events: WireEventData[]): LegacyItem[] {
    const out: LegacyItem[] = []
    let held = this.held.get(chatId)
    for (const e of events) {
      if (e.kind === 'tool' && routingTool(e.name)) {
        const item = toLegacyItems([e])[0] as ToolItem
        item.tool.ref = { ...(e.route ?? {}) }
        item.tool.outcome = 'pending'
        if (!held) this.held.set(chatId, (held = new Map()))
        held.set(e.id, item)
        if (held.size > HOLD_MAX) {
          const [first] = held.keys()
          out.push(this.release(held, first))
        }
      } else if (e.kind === 'tool_result' && held?.has(e.toolId)) {
        const item = held.get(e.toolId)!
        held.delete(e.toolId)
        const { outcome, why } = outcomeOfResult(e.summary, !e.ok)
        const named = agentIdOf(e.summary)
        item.tool.outcome = outcome
        if (why) item.tool.why = why
        if (outcome === 'ok' && routingTool(item.tool.name) === 'conductor_spawn_session' && isRedirectResult(e.summary))
          item.tool.redirected = true
        if (named) item.tool.ref = { ...item.tool.ref, chatId: named }
        out.push(item)
      } else if (e.kind === 'turn_end') {
        if (held) for (const id of [...held.keys()]) out.push(this.release(held, id))
        out.push(...toLegacyItems([e]))
      } else out.push(...toLegacyItems([e]))
    }
    if (held && !held.size) this.held.delete(chatId)
    return out
  }

  /** A window took the chat over: it writes its own receipts from here. */
  drop(chatId: string): void {
    this.held.delete(chatId)
  }

  // Its turn ended (or too many waited) with no result: it did not happen, and says why.
  private release(held: Map<string, ToolItem>, id: string): ToolItem {
    const item = held.get(id)!
    held.delete(id)
    item.tool.outcome = 'failed'
    item.tool.why = 'No answer: the turn ended first'
    return item
  }
}
