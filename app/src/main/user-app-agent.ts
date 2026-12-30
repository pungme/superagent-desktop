import type { AppAgentState } from '../shared/user-apps'
import { firstSentence, readTail } from '../shared/agent-card'
import { stepWords } from '../shared/app-agent-words'
import { waitsOnPerson } from './person-wait'
import { tailChatEvents, tailChatTexts } from './store'

/**
 * What the agent of an app is doing, did last and needs: read from its own chat, never made up.
 * Nothing in the chat yet means nothing is said.
 */
export function appAgentState(chatId: string, working: boolean): AppAgentState {
  try {
    const needs = waitsOnPerson(chatId)
    if (needs) return { needs: needs === 'a permission request' ? 'permission' : 'answer' }
    const { latest, incoming } = readTail(tailChatTexts(chatId, 12))
    if (working) {
      const step = tailChatEvents(chatId, 6).at(-1)
      return { now: stepWords(step?.kind === 'tool' ? step.data : undefined), since: incoming?.at }
    }
    // Asked, and it stopped before a word came back: the answer before that is not "what it did last".
    if (incoming && (!latest || incoming.at > latest.at)) return { stopped: incoming.at }
    return latest ? { last: { text: firstSentence(latest.text), at: latest.at } } : {}
  } catch {
    return {}
  }
}
