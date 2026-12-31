import { expect, it, vi } from 'vitest'

/** What an agent hears when nobody answered its tool's question in time. */
const h = vi.hoisted(() => ({ ask: null as unknown as (q: object) => Promise<string> | null }))
vi.mock('./hooks', () => ({ TOOL_WAIT_MS: 1, setAskOutliving: (f: typeof h.ask) => (h.ask = f) }))
vi.mock('./asked-files', () => ({ attachmentMarks: () => [] }))

import { noteIncognito } from './incognito-ids'
import { inToolCall } from './tool-call'

const late = async (chatId: string): Promise<string> => {
  const never = (): Promise<never> => new Promise(() => undefined)
  const out = (await inToolCall(chatId, 'mail_send', [{ to: 'a@b.example' }, { signal: new AbortController().signal }], async () => {
    await h.ask({ sessionId: chatId, workspaceId: 'w', toolName: 'mcp__cove-browser__mail_send', preview: 'Send it?', open: never })
    return { content: [] }
  })) as { content: { text: string }[] }
  return out.content[0].text
}

it('the question is on the phone too, but an incognito chat’s only on the Mac', async () => {
  noteIncognito('secret')
  expect(await late('plain')).toContain("open on the Mac and on the person's phone for 15 minutes")
  const secret = await late('secret')
  expect(secret).toContain('open on the Mac for 15 minutes')
  expect(secret).not.toContain('phone')
})
