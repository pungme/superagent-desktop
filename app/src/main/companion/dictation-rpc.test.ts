import { describe, expect, it, vi } from 'vitest'
import { dictationCleanupRpc } from './dictation-rpc'

const tidy = vi.fn(async (i: { raw: string }) => ({
  text: `Clean: ${i.raw}`,
  cleaned: true,
  ms: 5
}))

describe('dictation.cleanup (the phone asks the Mac to tidy what it heard)', () => {
  it('returns the tidied text, passing the vocabulary and the chat on', async () => {
    const r = await dictationCleanupRpc(
      {
        raw: 'um tell agent two oh seven to push',
        words: ['#207 Payment flow'],
        context: 'Agent: ok',
        before: 'Hi,'
      },
      { setting: () => undefined, cleanup: tidy }
    )
    expect(r).toEqual({
      ok: true,
      result: { text: 'Clean: um tell agent two oh seven to push', cleaned: true }
    })
    expect(tidy).toHaveBeenCalledWith(
      expect.objectContaining({ words: ['#207 Payment flow'], context: 'Agent: ok', before: 'Hi,' })
    )
  })
  it('sends nothing to Claude when "Clean up what I say" is off on the Mac', async () => {
    const never = vi.fn()
    const r = await dictationCleanupRpc({ raw: 'um hello' }, { setting: () => '0', cleanup: never })
    expect(r).toEqual({ ok: true, result: { text: 'um hello', cleaned: false } })
    expect(never).not.toHaveBeenCalled()
  })
  it('hands back the raw words when the cleanup could not run (no account, timeout)', async () => {
    const r = await dictationCleanupRpc(
      { raw: 'hello there' },
      {
        setting: () => '1',
        cleanup: async (i) => ({ text: i.raw, cleaned: false, ms: 4000, why: 'timeout' })
      }
    )
    expect(r).toEqual({ ok: true, result: { text: 'hello there', cleaned: false } })
  })
  it('refuses a malformed request or an oversized one', async () => {
    const deps = { setting: () => undefined, cleanup: tidy }
    expect(await dictationCleanupRpc({ raw: 5 }, deps)).toMatchObject({
      ok: false,
      code: 'bad-params'
    })
    expect(await dictationCleanupRpc({}, deps)).toMatchObject({ ok: false })
    expect(await dictationCleanupRpc({ raw: 'x'.repeat(20_001) }, deps)).toMatchObject({
      ok: false
    })
  })
})
