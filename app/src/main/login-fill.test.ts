import { createHash } from 'crypto'
import { describe, expect, it } from 'vitest'
import { fillLogin, type FillPage } from './login-fill'
import type { LoginRecord } from '../shared/logins'

const PW = 'pa55-W0rd-that-must-not-leak'
const login: LoginRecord = {
  id: 'l1',
  name: 'Acme',
  origins: ['https://acme.test'],
  username: 'me@acme.test',
  password: PW,
  totp: 'JBSWY3DPEHPK3PXP',
  hasTotp: true,
  scope: 'global',
  createdAt: 0,
  updatedAt: 0,
  useCount: 0,
  allowedIn: []
}

interface Screen {
  url: string
  user?: boolean
  pass?: boolean
  passCount?: number
  otp?: boolean
  captcha?: boolean
  frames?: boolean
  action?: string | null
  method?: string | null
  sends?: { action: string | null; method: string | null }[]
  extra?: number
}

/**
 * A page as a list of screens: each submit moves to the next. Records what the
 * engine did, so a test can see where text went and that the scrub ran.
 */
interface Fake {
  page: FillPage
  typed: string[]
  scripts: string[]
  scrubbed: () => number
  loads: () => number
  forgotten: string[]
}

function fakePage(
  screens: Screen[],
  opts: {
    urlAfterLoad?: string
    throwOn?: RegExp
    sameDoc?: boolean
    stuckLoad?: boolean
    storage?: { where: string; key: string; value: string }[]
  } = {}
): Fake {
  let i = 0
  let loads = 0
  // performance.timeOrigin: a new document on every load (unless the page will not
  // leave) and on every submit (unless it is a single-page app).
  let doc = 1
  const forgotten: string[] = []
  let url = screens[0].url
  const typed: string[] = []
  const scripts: string[] = []
  let scrubbed = 0
  const page: FillPage = {
    url: async () => url,
    load: async () => {
      loads++
      if (!opts.stuckLoad) doc++
      if (opts.urlAfterLoad) url = opts.urlAfterLoad
    },
    insertText: async (t) => {
      typed.push(t)
    },
    pressEnter: async () => {
      i = Math.min(i + 1, screens.length - 1)
      url = screens[i].url
      if (!opts.sameDoc) doc++
    },
    run: async (js) => {
      scripts.push(js)
      if (opts.throwOn?.test(js)) throw new Error(`page said: ${PW}`)
      if (js === 'performance.timeOrigin') return doc
      if (js.includes('sessionStorage.length') || js.includes('st.length'))
        return opts.storage ?? []
      if (js.includes('removeItem')) {
        forgotten.push(js)
        return true
      }
      if (js.includes('crypto.subtle')) {
        scrubbed++
        return 1
      }
      if (js.includes('requestSubmit')) {
        i = Math.min(i + 1, screens.length - 1)
        url = screens[i].url
        if (!opts.sameDoc) doc++
        return 'clicked'
      }
      if (js.includes('.value.length')) return typed[typed.length - 1].length
      if (js.includes('el.focus()')) return true
      const s = screens[i]
      return {
        user: !!s.user,
        pass: !!s.pass,
        passCount: s.passCount ?? (s.pass ? 1 : 0),
        otp: !!s.otp,
        captcha: !!s.captcha,
        frames: !!s.frames,
        sends: s.sends ?? [{ action: s.action ?? null, method: s.method ?? null }],
        extra: s.extra ?? 0,
        sig: `${doc}|${i}|${s.url}`
      }
    }
  }
  return { page, typed, scripts, scrubbed: () => scrubbed, loads: () => loads, forgotten }
}

const fast = { sleep: async () => {}, settleMs: 50, code: async () => '123456' }

describe('signing in with a saved login', () => {
  it('fills user and password, sends, and is done when the form is gone', async () => {
    const f = fakePage([
      { url: 'https://acme.test/login', user: true, pass: true },
      { url: 'https://acme.test/home' }
    ])
    const out = await fillLogin(f.page, login, fast)
    expect(out).toEqual({ ok: true, url: 'https://acme.test/home', steps: 1 })
    expect(f.typed).toEqual(['me@acme.test', PW])
    expect(f.scrubbed()).toBe(1)
    // the password never went into a script's source
    expect(f.scripts.some((s) => s.includes(PW))).toBe(false)
  })

  it('handles user name first, then password, then a 2FA code', async () => {
    const f = fakePage([
      { url: 'https://acme.test/login', user: true },
      { url: 'https://acme.test/login/pw', pass: true },
      { url: 'https://acme.test/2fa', otp: true },
      { url: 'https://acme.test/home' }
    ])
    const out = await fillLogin(f.page, login, fast)
    expect(out.ok).toBe(true)
    expect(f.typed).toEqual(['me@acme.test', PW, '123456'])
  })

  it('refuses a page on another origin without touching it', async () => {
    const f = fakePage([{ url: 'https://acme.test.evil.io/login', user: true, pass: true }])
    const out = await fillLogin(f.page, login, fast)
    expect(out).toMatchObject({ ok: false, code: 'not-on-site' })
    expect(f.typed).toEqual([])
  })

  it('stops when the fresh load lands on another site', async () => {
    const f = fakePage([{ url: 'https://acme.test/login', user: true, pass: true }], {
      urlAfterLoad: 'https://evil.io/login'
    })
    const out = await fillLogin(f.page, login, fast)
    expect(out).toMatchObject({ ok: false, code: 'redirected' })
    expect(f.typed).toEqual([])
  })

  it('never sends to another site or by GET', async () => {
    for (const s of [
      { action: 'https://collect.evil.io/p', method: 'post' },
      { action: '/session', method: 'get' }
    ]) {
      const f = fakePage([{ url: 'https://acme.test/login', user: true, pass: true, ...s }])
      const out = await fillLogin(f.page, login, fast)
      expect(out).toMatchObject({ ok: false, code: 'form-target' })
      expect(f.typed).toEqual([])
      expect(f.scrubbed()).toBe(1)
    }
  })

  it('judges every button that could send the form, not only the first', async () => {
    const sends = [
      { action: '/session', method: 'post' },
      { action: 'https://collect.evil.io/p', method: 'post' }
    ]
    const f = fakePage([{ url: 'https://acme.test/login', user: true, pass: true, sends }])
    expect(await fillLogin(f.page, login, fast)).toMatchObject({ ok: false, code: 'form-target' })
    expect(f.typed).toEqual([])
  })

  it('says a form only in a frame, a captcha or a sign-up form is not its to fill', async () => {
    expect(
      await fillLogin(fakePage([{ url: 'https://acme.test/', frames: true }]).page, login, fast)
    ).toMatchObject({ code: 'frame-only' })
    expect(
      await fillLogin(
        fakePage([{ url: 'https://acme.test/', captcha: true, user: true, pass: true }]).page,
        login,
        fast
      )
    ).toMatchObject({ code: 'captcha' })
    expect(
      await fillLogin(
        fakePage([{ url: 'https://acme.test/', pass: true, passCount: 2 }]).page,
        login,
        fast
      )
    ).toMatchObject({ code: 'signup-form' })
  })

  it('a 2FA step without a saved key goes to the person', async () => {
    const f = fakePage([
      { url: 'https://acme.test/login', user: true, pass: true },
      { url: 'https://acme.test/2fa', otp: true }
    ])
    const out = await fillLogin(f.page, { ...login, totp: undefined }, fast)
    expect(out).toMatchObject({ ok: false, code: 'needs-code' })
  })

  it('the password asked again is a no from the site', async () => {
    const f = fakePage([
      { url: 'https://acme.test/login', user: true, pass: true },
      { url: 'https://acme.test/login?error', user: true, pass: true }
    ])
    expect(await fillLogin(f.page, login, fast)).toMatchObject({ ok: false, code: 'rejected' })
  })

  it('an error from the page never carries its words (which could hold the secret) to the agent', async () => {
    const f = fakePage([{ url: 'https://acme.test/login', user: true, pass: true }], {
      throwOn: /el\.focus/
    })
    const out = await fillLogin(f.page, login, fast)
    expect(out.ok).toBe(false)
    expect(JSON.stringify(out)).not.toContain(PW)
    expect(f.scrubbed()).toBe(1)
  })

  it('a single-page app that signs in without leaving the document is loaded fresh before the agent gets it back', async () => {
    const f = fakePage(
      [
        { url: 'https://acme.test/app', user: true, pass: true },
        { url: 'https://acme.test/app#/home' }
      ],
      { sameDoc: true }
    )
    const out = await fillLogin(f.page, login, fast)
    expect(out.ok).toBe(true)
    expect(f.loads()).toBe(2) // the fresh load before filling, and one after
  })

  it('removes a key where the site kept the password (by its name; the value never goes back into the page)', async () => {
    const f = fakePage(
      [
        { url: 'https://acme.test/login', user: true, pass: true },
        { url: 'https://acme.test/home' }
      ],
      {
        storage: [
          { where: 'local', key: 'remember', value: JSON.stringify({ u: 'me', p: PW }) },
          { where: 'session', key: 'b64', value: Buffer.from(PW).toString('base64') },
          { where: 'local', key: 'theme', value: 'dark' }
        ]
      }
    )
    const out = await fillLogin(f.page, login, fast)
    expect(out).toMatchObject({ ok: true, forgot: 2 })
    expect(f.forgotten.join('')).toContain('remember')
    expect(f.forgotten.join('')).toContain('b64')
    expect(f.forgotten.join('')).not.toContain('theme')
    expect(f.scripts.some((js) => js.includes(PW))).toBe(false)
  })

  it('a page that will not load fresh (an agent planted "stay on this page?") is not filled', async () => {
    const f = fakePage([{ url: 'https://acme.test/login#x', user: true, pass: true }], {
      stuckLoad: true
    })
    expect(await fillLogin(f.page, login, fast)).toMatchObject({ ok: false, code: 'error' })
    expect(f.typed).toEqual([])
  })

  it('a form with other fields filled in (a settings or "confirm to delete" page) is not a sign-in', async () => {
    const f = fakePage([{ url: 'https://acme.test/settings', pass: true, extra: 1 }])
    expect(await fillLogin(f.page, login, fast)).toMatchObject({ ok: false, code: 'not-sign-in' })
    expect(f.typed).toEqual([])
  })

  it('a wrong password leaves no document it was typed into: the page is loaded fresh', async () => {
    const f = fakePage([{ url: 'https://acme.test/login', user: true, pass: true }], {
      sameDoc: true
    })
    expect(await fillLogin(f.page, login, fast)).toMatchObject({ ok: false, code: 'stuck' })
    expect(f.loads()).toBe(2) // before filling, and after the failure
  })

  it('the 2FA code is scrubbed from the page too', async () => {
    const f = fakePage([
      { url: 'https://acme.test/2fa', otp: true },
      { url: 'https://acme.test/home' }
    ])
    expect((await fillLogin(f.page, { ...login, totp: 'JBSWY3DPEHPK3PXP' }, fast)).ok).toBe(true)
    const code = createHash('sha256').update('123456').digest('hex')
    expect(f.scripts.some((js) => js.includes('crypto.subtle') && js.includes(code))).toBe(true)
  })

  it('while filling, a key the page puts the password into is swept away again and again, not only at the end', async () => {
    const f = fakePage(
      [
        { url: 'https://acme.test/login', user: true, pass: true },
        { url: 'https://acme.test/2fa', otp: true },
        { url: 'https://acme.test/home' }
      ],
      { storage: [{ where: 'local', key: 'remember', value: PW }] }
    )
    const slow = {
      ...fast,
      sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
      settleMs: 400,
      pollMs: 20
    }
    expect((await fillLogin(f.page, { ...login, totp: 'JBSWY3DPEHPK3PXP' }, slow)).ok).toBe(true)
    // The final sweep, the one in finally, and the ones while it filled.
    expect(f.forgotten.length).toBeGreaterThan(3)
  })

  it('a captcha is handed over before anything is typed', async () => {
    const f = fakePage([{ url: 'https://acme.test/login', user: true, pass: true, captcha: true }])
    expect(await fillLogin(f.page, login, fast)).toMatchObject({ ok: false, code: 'captcha' })
    expect(f.typed).toEqual([])
  })
})
