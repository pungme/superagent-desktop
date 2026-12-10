import { describe, expect, it, vi } from 'vitest'
import {
  classifyFailure,
  draftMany,
  draftWithProof,
  htmlText,
  withSignature,
  judgeReadback,
  MailError,
  validateRecipients,
  type DraftDeps,
  type DraftRequest,
  type FoundDraft
} from './mail-draft'

const req: DraftRequest = {
  to: ['Draft-Test@example.invalid'],
  subject: 'Thank you',
  body: 'Dear friend, thank you for the evening.',
  from: 'hello@pung.example'
}
const saved = (over: Partial<FoundDraft> = {}): FoundDraft => ({
  id: 7,
  subject: 'Thank you',
  sender: 'Pung <hello@pung.example>',
  to: ['draft-test@example.invalid'],
  mailbox: 'Drafts',
  account: 'Hello',
  accountEmails: ['hello@pung.example'],
  content: 'Dear friend, thank you for the evening.\n\n-- Pung Studio',
  ...over
})

/** A Mail that files the draft after `lag` look-ups, with a scriptable compose. */
function deps(opts: {
  lag?: number
  draft?: Partial<FoundDraft>
  compose?: (n: number, ms: number) => Promise<unknown>
  sig?: string | null
  existing?: FoundDraft[]
  saveOnThrow?: boolean
}): DraftDeps & { composes: number[] } {
  let composed = 0
  let looks = 0
  const composes: number[] = []
  return {
    composes,
    sleep: async () => undefined,
    compose: async (_r, ms) => {
      composes.push(ms)
      try {
        const out = opts.compose ? await opts.compose(composes.length, ms) : {}
        composed++
        return out
      } catch (e) {
        if (opts.saveOnThrow) composed++
        throw e
      }
    },
    findDrafts: async () => {
      looks++
      const filed = composed > 0 && looks > 1 + (opts.lag ?? 0) && opts.draft !== undefined
      return {
        drafts: [...(opts.existing ?? []), ...(filed ? [saved(opts.draft)] : [])],
        signature: opts.sig === undefined ? null : opts.sig
      }
    }
  }
}

describe('recipients are checked before anything is created', () => {
  it('rejects none, blank and malformed addresses with a clear message', () => {
    expect(() => validateRecipients({ to: [] })).toThrow('No recipient')
    expect(() => validateRecipients({ to: ['  '] })).toThrow('No recipient')
    expect(() => validateRecipients({ to: ['a@b.invalid'], cc: ['nope'] })).toThrow(
      'not a valid email'
    )
    expect(() => validateRecipients({ to: ['a@b.invalid'], bcc: ['x@y.invalid'] })).not.toThrow()
  })
  it('never calls Mail for a bad draft', async () => {
    const d = deps({ draft: {} })
    const compose = vi.spyOn(d, 'compose')
    await expect(draftWithProof({ ...req, to: [] }, d)).rejects.toThrow('No recipient')
    expect(compose).not.toHaveBeenCalled()
  })
})

describe('a draft is saved only when it is read back', () => {
  it('returns the proof: id, account, From, recipient, subject, body', async () => {
    const proof = await draftWithProof(req, deps({ draft: {} }))
    expect(proof).toMatchObject({
      saved: true,
      verified: true,
      draft: {
        id: 7,
        account: 'Hello',
        mailbox: 'Drafts',
        from: 'hello@pung.example',
        bodyChecked: true
      }
    })
    expect(proof.draft.to).toEqual(['draft-test@example.invalid'])
  })
  it('waits for a draft Mail files a moment late', async () => {
    const proof = await draftWithProof(req, deps({ draft: {}, lag: 2 }))
    expect(proof.verified).toBe(true)
  })
  it('says NOT SAVED when Mail reports success and Drafts has nothing new', async () => {
    await expect(draftWithProof(req, deps({}))).rejects.toThrow(/NOT SAVED.*not in Drafts/)
  })
  it('ignores an older draft with the same subject', async () => {
    const old = saved({ id: 3 })
    await expect(draftWithProof(req, deps({ existing: [old] }))).rejects.toThrow('NOT SAVED')
    const ok = await draftWithProof(req, deps({ existing: [old], draft: { id: 9 } }))
    expect(ok.draft.id).toBe(9)
  })
  it('fails when the draft has the wrong recipient, From or body', async () => {
    await expect(
      draftWithProof(req, deps({ draft: { to: ['someone@else.invalid'] } }))
    ).rejects.toThrow('NOT SAVED')
    await expect(
      draftWithProof(
        req,
        deps({ draft: { sender: 'Me <me@pung.example>', accountEmails: ['me@pung.example'] } })
      )
    ).rejects.toThrow(/From me@pung.example, not hello@pung.example/)
    await expect(
      draftWithProof(req, deps({ draft: { content: 'something else' } }))
    ).rejects.toThrow('body')
  })
  it('fails when the draft landed in an account that does not own the From address', () => {
    const r = judgeReadback(
      req,
      { drafts: [saved({ accountEmails: ['other@pung.example'] })], signature: null },
      new Set()
    )
    expect(r.proof).toBeUndefined()
    expect(r.problems.join()).toContain('does not own')
  })
  it('says not saved, never saved, when Drafts cannot be read', async () => {
    const d = deps({ draft: {} })
    d.findDrafts = async () => {
      throw new MailError('timeout', 'Mail did not respond within 60 s (timeout).')
    }
    await expect(draftWithProof(req, d)).rejects.toThrow(/NOT SAVED.*could not be checked/)
  })
})

describe('signature and HTML are verified in the read-back', () => {
  it('passes when the signature text is in the saved draft', async () => {
    const proof = await draftWithProof(
      { ...req, signature: 'Studio' },
      deps({ draft: {}, sig: '-- Pung Studio' })
    )
    expect(proof.draft.signature).toEqual({ name: 'Studio', verified: true })
  })
  it('fails when it is not, or cannot be read', async () => {
    await expect(
      draftWithProof({ ...req, signature: 'Studio' }, deps({ draft: {}, sig: '-- Other Person' }))
    ).rejects.toThrow('is not in the saved draft')
    await expect(
      draftWithProof({ ...req, signature: 'Studio' }, deps({ draft: {}, sig: null }))
    ).rejects.toThrow('no Mail signature is named "Studio". Nothing was created.')
  })
  it('checks an HTML body by its text, not its tags', async () => {
    const html = '<style>p{}</style><p>Dear <b>friend</b>,&nbsp;thank you</p>'
    expect(htmlText(html).replace(/\s+/g, '')).toBe('Dearfriend,thankyou')
    const ok = await draftWithProof(
      { ...req, html },
      deps({ draft: { content: 'Dear friend, thank you\n-- sig' } })
    )
    expect(ok.draft.bodyChecked).toBe(true)
    await expect(
      draftWithProof({ ...req, html }, deps({ draft: { content: 'empty' } }))
    ).rejects.toThrow('body')
  })
})

describe('the signature is put into the body, because no window loads it', () => {
  it('appends its text to the plain body and the HTML', () => {
    const r = withSignature({ ...req, html: '<p>Hi</p>' }, '-- Pung\nStudio <x>')
    expect(r.body).toBe(`${req.body}\n\n-- Pung\nStudio <x>`)
    expect(r.html).toBe('<p>Hi</p><br><br>-- Pung<br>Studio &lt;x&gt;')
    expect(withSignature(req, '  ')).toBe(req)
    expect(withSignature(req, 'S').html).toBe(undefined)
  })
  it('sends Mail the body with the signature, and creates nothing for an unknown signature', async () => {
    const d = deps({ draft: {}, sig: '-- Pung Studio' })
    const seen: string[] = []
    const inner = d.compose
    d.compose = async (r, ms) => {
      seen.push(r.body)
      return inner(r, ms)
    }
    await draftWithProof({ ...req, signature: 'Studio' }, d)
    expect(seen[0]).toContain('-- Pung Studio')
    const none = deps({ draft: {}, sig: null })
    await expect(draftWithProof({ ...req, signature: 'Nope' }, none)).rejects.toThrow(
      'Nothing was created'
    )
    expect(none.composes).toEqual([])
  })
})

describe('slow Mail', () => {
  const timeout = new MailError('timeout', 'Mail did not respond within 45 s (timeout).')
  it('retries once with a longer limit when nothing was saved', async () => {
    const d = deps({
      draft: {},
      lag: 0,
      compose: async (n) => {
        if (n === 1) throw timeout
        return {}
      }
    })
    const proof = await draftWithProof(req, d)
    expect(d.composes).toEqual([45_000, 90_000])
    expect(proof.verified).toBe(true)
  })
  it('does not retry when the slow first try did save the draft', async () => {
    const d = deps({
      draft: {},
      saveOnThrow: true,
      compose: async () => {
        throw timeout
      }
    })
    // the draft is filed once Mail has been asked to compose
    const proof = await draftWithProof(req, d)
    expect(d.composes).toEqual([45_000])
    expect(proof.note).toContain('slow')
  })
  it('names the timeout when both tries fail and nothing is in Drafts', async () => {
    const d = deps({
      compose: async () => {
        throw timeout
      }
    })
    await expect(draftWithProof(req, d)).rejects.toThrow(/NOT SAVED.*timeout.*longer limit/)
    expect(d.composes).toEqual([45_000, 90_000])
  })
  it('does not retry a failure that is not a timeout', async () => {
    const d = deps({
      compose: async () => {
        throw new MailError(
          'from',
          'No Mail account has the address x. Valid From addresses: a@b, c@d'
        )
      }
    })
    await expect(draftWithProof(req, d)).rejects.toThrow(
      /NOT SAVED: No Mail account.*Valid From addresses: a@b/
    )
    expect(d.composes).toEqual([45_000])
  })
})

describe('the real cause is named', () => {
  it('permission, timeout, not running, our own script errors, other', () => {
    expect(classifyFailure({}, 'Not authorized to send Apple events (-1743)', 1).kind).toBe(
      'permission'
    )
    expect(classifyFailure({ killed: true }, '', 45_000).message).toContain('45 s (timeout)')
    expect(classifyFailure({}, 'Application isn’t running. (-600)', 1).kind).toBe('not-running')
    const from = classifyFailure(
      {},
      '1:2: execution error: No Mail account has the address x@y. Valid From addresses: a@b,  (9001)\n',
      1
    )
    expect(from.kind).toBe('from')
    expect(from.message).toContain('Valid From addresses: a@b')
    expect(
      classifyFailure(
        {},
        'x: execution error: No Mail signature named S. Available signatures: A |  (9002)',
        1
      ).kind
    ).toBe('signature')
    expect(classifyFailure({}, 'weird', 1).kind).toBe('script')
  })
})

describe('batches', () => {
  it('reports every draft on its own', async () => {
    const r = await draftMany([req, { ...req, subject: 'B' }, { ...req, to: [] }], async (q) => {
      validateRecipients(q)
      if (q.subject === 'B')
        throw new MailError('unverified', 'NOT SAVED: the draft is not in Drafts')
      return await draftWithProof(q, deps({ draft: {} }))
    })
    expect([r.total, r.saved, r.failed]).toEqual([3, 1, 2])
    expect(r.items.map((i) => [i.ok, i.kind])).toEqual([
      [true, undefined],
      [false, 'unverified'],
      [false, 'recipient']
    ])
  })
})
