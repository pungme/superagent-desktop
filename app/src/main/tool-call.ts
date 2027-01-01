import { AsyncLocalStorage } from 'async_hooks'
import { createHash } from 'crypto'
import { setAskOutliving, TOOL_WAIT_MS } from './hooks'
import { attachmentMarks } from './asked-files'
import { askSecure, openOn } from './secure-ask'

/**
 * The tool call that is running, so that a question it asks (mail, deleting a chat, a message to
 * another chat) can outlive it: a late yes is for the same tool with the very same arguments, once.
 * mcp.ts runs every handler in here.
 */
interface Call {
  chatId: string
  name: string
  mark: string
  /** The question is about the same thing still (an attachment can change under it). */
  still: () => boolean
  signal: AbortSignal
  /** Its question is still up: the answer says so, whatever the tool made of having no yes. */
  waiting?: boolean
}
const current = new AsyncLocalStorage<Call>()

type ToolAnswer = { content?: { type: string; text?: string }[]; isError?: boolean }

const stillOpen = (chatId: string): string =>
  `[Superagent] This was not refused: nobody has answered yet. The question stays open ${openOn(chatId)} for 15 minutes in all. Tell the person in one line what waits for their yes, then carry on with what does not need it, or end your turn: Superagent sends you a message when they answer. Do not ask again before that.`

const markOf = (name: string, args: unknown): string =>
  `tool ${name} ${createHash('sha256')
    .update(JSON.stringify([args ?? null, attachmentMarks(args)]))
    .digest('hex')}`

/** `h`: what the MCP server handed the handler, (args, extra) or (extra). */
export async function inToolCall(
  chatId: string | null,
  name: string,
  h: unknown[],
  run: () => Promise<unknown>
): Promise<unknown> {
  const signal = (h.at(-1) as { signal?: unknown } | undefined)?.signal
  if (!chatId || !(signal instanceof AbortSignal)) return run()
  const args = h.length > 1 ? h[0] : {}
  const call: Call = {
    chatId,
    name,
    mark: markOf(name, args),
    still: () => markOf(name, args) === call.mark,
    signal
  }
  const out = (await current.run(call, run)) as ToolAnswer
  return call.waiting ? { ...out, content: [{ type: 'text', text: stillOpen(chatId) }] } : out
}

setAskOutliving((q) => {
  const call = current.getStore()
  // Only the running tool's own question, in its own chat.
  if (!call || q.sessionId !== call.chatId || q.toolName !== `mcp__cove-browser__${call.name}`)
    return null
  return askSecure(
    {
      chatId: q.sessionId,
      workspaceId: q.workspaceId,
      // What the card said is part of it: a chat renamed meanwhile is asked about anew.
      mark: `${call.mark} ${q.preview}`,
      open: (signal, life) =>
        q.open(signal, life).then((o) => (o === 'yes' ? 'once' : o === 'no' ? 'deny' : 'expired')),
      about: `this: ${q.preview.split('\n')[0].slice(0, 160)}`,
      thenCall: `Call ${call.name} again with exactly the same arguments.`,
      still: call.still
    },
    call.signal,
    TOOL_WAIT_MS
  ).then((r) => {
    if (r === 'waiting' || r === 'full') call.waiting = r === 'waiting'
    return r === 'once' || r === 'always' ? 'yes' : r === 'deny' ? 'no' : 'expired'
  })
})
