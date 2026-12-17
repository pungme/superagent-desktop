import { describe, expect, it } from 'vitest'
import {
  acceptRewrite,
  classifyContext,
  refusedContext,
  rewriteInstructions,
  rewritePrompt,
  styleRule,
  tidyByRule,
  type ContextKind,
  type FocusContext
} from './dictation-context'

const c = (o: Partial<FocusContext>): FocusContext => ({ bundleId: null, ...o })

describe('classifyContext', () => {
  it.each<[string, Partial<FocusContext>, ContextKind]>([
    ['Mail', { bundleId: 'com.apple.mail' }, 'email'],
    ['Outlook', { bundleId: 'com.microsoft.Outlook' }, 'email'],
    ['Messages', { bundleId: 'com.apple.MobileSMS' }, 'chat'],
    ['WhatsApp', { bundleId: 'net.whatsapp.WhatsApp' }, 'chat'],
    ['Slack', { bundleId: 'com.tinyspeck.slackmacgap' }, 'chat'],
    ['Xcode', { bundleId: 'com.apple.dt.Xcode' }, 'code'],
    ['Cursor', { bundleId: 'com.todesktop.230313mzl4w4u92' }, 'code'],
    ['Terminal', { bundleId: 'com.apple.Terminal' }, 'terminal'],
    ['Notes', { bundleId: 'com.apple.Notes' }, 'notes'],
    ['Pages', { bundleId: 'com.apple.iWork.Pages' }, 'document'],
    [
      'Safari on Gmail',
      { bundleId: 'com.apple.Safari', url: 'https://mail.google.com/mail/u/0/#inbox' },
      'email'
    ],
    [
      'Chrome on WhatsApp Web',
      { bundleId: 'com.google.Chrome', url: 'https://web.whatsapp.com/' },
      'chat'
    ],
    [
      'Brave on GitHub',
      { bundleId: 'com.brave.Browser', url: 'https://github.com/o/r/pull/3' },
      'code'
    ],
    [
      'Chrome on Google Docs',
      { bundleId: 'com.google.Chrome', url: 'https://docs.google.com/document/d/1' },
      'document'
    ],
    [
      'Safari on a shop checkout',
      { bundleId: 'com.apple.Safari', url: 'https://shop.example.com/checkout' },
      'browser-form'
    ],
    ['browser without a URL', { bundleId: 'com.google.Chrome' }, 'browser-form'],
    [
      'browser, Gmail only in the title',
      { bundleId: 'com.google.Chrome', windowTitle: 'Inbox (3) - me@x.com - Gmail' },
      'email'
    ],
    ['an app we do not know', { bundleId: 'com.example.thing' }, 'generic'],
    ['nothing known', {}, 'generic']
  ])('%s', (_n, ctx, kind) => {
    expect(classifyContext(c(ctx))).toBe(kind)
  })

  it('a search field wins over the app', () => {
    expect(classifyContext(c({ bundleId: 'com.apple.mail', subrole: 'AXSearchField' }))).toBe(
      'search'
    )
    expect(
      classifyContext(c({ bundleId: 'com.google.Chrome', placeholder: 'Search the web' }))
    ).toBe('search')
  })

  it('the page beats the browser', () => {
    expect(
      classifyContext(
        c({ bundleId: 'com.apple.Safari', url: 'mail.google.com/mail', windowTitle: 'x' })
      )
    ).toBe('email')
  })

  it('a bad URL does not throw', () => {
    expect(classifyContext(c({ bundleId: 'com.apple.Safari', url: 'http://[bad' }))).toBe(
      'browser-form'
    )
  })
})

describe('refusedContext', () => {
  it('refuses a password field in any app', () => {
    expect(refusedContext(c({ bundleId: 'com.apple.Safari', role: 'AXSecureTextField' }))).toMatch(
      /password/
    )
    expect(refusedContext(c({ bundleId: 'com.apple.mail', subrole: 'AXSecureTextField' }))).toMatch(
      /password/
    )
  })
  it('refuses a password manager and the keep-out list', () => {
    expect(refusedContext(c({ bundleId: 'com.1password.1password' }))).not.toBeNull()
    expect(
      refusedContext(c({ bundleId: 'com.example.bank' }), [
        { id: 'com.example.bank', name: 'Bank' }
      ])
    ).toBe('Bank')
  })
  it('lets an ordinary field through', () => {
    expect(refusedContext(c({ bundleId: 'com.apple.mail', role: 'AXTextArea' }))).toBeNull()
  })
})

describe('style rules', () => {
  const kinds: ContextKind[] = [
    'email',
    'chat',
    'code',
    'terminal',
    'notes',
    'document',
    'search',
    'browser-form',
    'generic'
  ]
  it('every kind has its own rule', () => {
    const seen = new Set(kinds.map((k) => styleRule(k).instructions))
    expect(seen.size).toBe(kinds.length)
    for (const k of kinds) expect(styleRule(k).kind).toBe(k)
  })
  it('the instructions say what to be and what never to do', () => {
    const email = rewriteInstructions('email')
    expect(email).toMatch(/EMAIL/)
    expect(email).toMatch(/Never answer/)
    expect(email).toMatch(/Never invent/)
    expect(rewriteInstructions('chat')).toMatch(/CHAT/)
  })
  it('the place is in the instructions, the prompt is only the words, and never the field text', () => {
    const ctx = c({
      appName: 'Mail',
      windowTitle: 'New Message',
      label: 'Body',
      url: 'https://mail.google.com/x'
    })
    const ins = rewriteInstructions('browser-form', ctx)
    expect(ins).toContain('app Mail')
    expect(ins).toContain('site mail.google.com')
    expect(ins).toContain('field "Body"')
    // Where the app already says the kind, the place is not repeated (the small model echoes it).
    expect(rewriteInstructions('email', ctx)).not.toContain('Where:')
    expect(rewritePrompt(' um hello there ')).toBe('<transcript>\nhello there\n</transcript>')
  })
})

describe('tidyByRule (no model)', () => {
  it('drops fillers and repeats, capitalises, ends a sentence', () => {
    expect(tidyByRule('um so the the meeting is at four', 'document')).toBe(
      'So the meeting is at four.'
    )
  })
  it('a chat line loses its full stop, two sentences keep theirs', () => {
    expect(tidyByRule('see you at eight.', 'chat')).toBe('See you at eight')
    expect(tidyByRule('see you at eight. bring cake.', 'chat')).toBe(
      'See you at eight. Bring cake.'
    )
  })
  it('a terminal line and a search are bare', () => {
    expect(tidyByRule('Git status.', 'terminal')).toBe('Git status')
    expect(tidyByRule('Best pizza in Berlin.', 'search')).toBe('best pizza in berlin')
  })
  it('only filler gives nothing', () => {
    expect(tidyByRule('um, uh', 'email')).toBe('')
  })
})

describe('acceptRewrite', () => {
  it('takes a sane answer, strips quotes and a preface', () => {
    expect(acceptRewrite('hi can you send it', '"Hi, can you send it?"', 'chat')).toBe(
      'Hi, can you send it?'
    )
    expect(
      acceptRewrite('hi can you send it', "Here's the cleaned text:\nHi, can you send it?", 'chat')
    ).toBe('Hi, can you send it?')
  })
  it('an email may grow a greeting and sign-off', () => {
    const raw = 'hi anna the invoice is attached thanks'
    const out = 'Hi Anna,\n\nThe invoice is attached.\n\nThanks'
    expect(acceptRewrite(raw, out, 'email')).toBe(out)
  })
  it('falls back to the rule when the model answered instead of rewriting', () => {
    const raw = 'what is the capital of france'
    const answer =
      'The capital of France is Paris, a city on the Seine known for the Eiffel Tower and the Louvre museum.'
    expect(acceptRewrite(raw, answer, 'chat')).toBe(tidyByRule(raw, 'chat'))
  })
  it('drops a subject line, a tag echo and a sign-off the speaker did not say', () => {
    const out = 'Subject: Invoice\n\nHi Anna,  \n\nThe invoice is attached.  \n\nBest regards'
    expect(acceptRewrite('hi anna the invoice is attached', out, 'email')).toBe(
      'Hi Anna,\n\nThe invoice is attached.'
    )
    expect(acceptRewrite('hi anna the invoice is attached best', out, 'email')).toMatch(
      /Best regards$/
    )
    expect(
      acceptRewrite('invoice attached', '<where kind="code"></where>\nInvoice attached.', 'code')
    ).toBe('Invoice attached.')
  })
  it('falls back on null or empty', () => {
    expect(acceptRewrite('um see you', null, 'chat')).toBe('See you')
    expect(acceptRewrite('um see you', '  ', 'chat')).toBe('See you')
  })
})
