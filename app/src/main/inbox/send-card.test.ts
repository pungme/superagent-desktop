import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { on: vi.fn(), getPath: () => '/tmp' }, ipcMain: { handle: vi.fn(), on: vi.fn() }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../store', async (real) => ({ ...(await real<object>()), getChatIdBySession: () => undefined }))
import { describeApproval } from '../../shared/approval-words'
import { hookBus, requestApprovalOutcome, resolveGate } from '../hooks'
import { gateDecision, markTainted } from '../guardrail'
import { SEND_CARD, sendPreview } from './send-card'

const TOOL = 'mcp__cove-browser__mail_send'
const m = { to: ['anna@x.example'], from: 'kim@home.example', subject: 'Re: Hall', body: 'Hi Anna,\n\nyes.' }

describe('the question before a mail of Inbox goes', () => {
  it('shows all of a long mail, and what to be careful about in its second line', () => {
    const long = `${'word '.repeat(3000)}THE END`
    const p = sendPreview({ ...m, body: long, careful: 'Careful: x@bad.example' })
    expect(p.split('\n').slice(0, 3)).toEqual(['Send email from kim@home.example to anna@x.example', 'Careful: x@bad.example', 'Subject: Re: Hall'])
    expect(p.endsWith('THE END')).toBe(true)
    expect(describeApproval(p, TOOL).line).toBe('Wants to send an email to anna@x.example')
    expect(sendPreview(m)).toBe('Send email from kim@home.example to anna@x.example\nSubject: Re: Hall\n\nHi Anna,\n\nyes.')
  })
  it('a yes is for this mail only, whoever answers', async () => {
    let id = ''
    let seen: Record<string, unknown> = {}
    hookBus.once('approval', (a: { requestId: string }) => ((id = a.requestId), (seen = a as never)))
    markTainted('s1')
    const said = requestApprovalOutcome('ws', 's1', TOOL, sendPreview(m), 'permission', undefined, false, undefined, SEND_CARD)
    expect(seen.card).toBeUndefined()
    expect(resolveGate(id, true, true, 'desktop')).toBe(true)
    expect(await said).toBe('yes')
    expect(gateDecision('s1', 'Bash')).not.toBe('allow')
  })
})
