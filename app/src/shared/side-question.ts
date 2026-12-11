/**
 * A quick side question to a working agent (2026-12-11, the person: "conductor should be smart like to get
 * answer from the agent … with slash btw … so that you get the answer fast"). The CLI's /btw cannot be
 * driven from outside a running turn, so the Conductor asks a read-only one-shot that is handed the agent's
 * brief, its latest words and what it runs now. Nothing is sent to the agent: its turn is neither
 * interrupted nor queued behind, and it cannot change its work. Pure.
 */

export interface SideContext {
  name: string
  brief: string
  recent: string
  /** What Superagent knows right now: "working: running tests", "idle since 14:02", the state line. */
  live: string
}

export function sideQuestionPrompt(c: SideContext, question: string): string {
  return [
    `You answer a quick side question about a coding agent called ${c.name}. You are NOT that agent and you cannot act: no tools, no changes, no promises.`,
    'Answer ONLY from the material below, in at most 4 short plain sentences. If the material does not say, answer exactly "Not in its conversation: ask it." Never guess, never invent a commit, a number or a state.',
    `\nWhat it was asked (its brief):\n${c.brief.slice(0, 1500)}`,
    `\nIts live state now:\n${c.live.slice(0, 400)}`,
    `\nThe end of its conversation (newest last):\n${c.recent.slice(-6000)}`,
    `\nSide question: ${question.slice(0, 600)}`
  ].join('\n')
}

export const SIDE_QUESTION_RULE =
  'Ask the agent, do not guess (2026-12-11, "ask the agent with a side question so you get the answer fast"). When you need a fact from an agent (did you push X, what blocks you, what did you change, is it still running that build) and its state card, its report and git do not already show it, call conductor_ask_agent with the question BEFORE you report or decide: it answers in seconds from the agent\'s own conversation without interrupting it and without changing its work. A "Not in its conversation" answer means send the agent a real message. Never report a fact about an agent you did not read or ask for.'
