import { createHash, randomBytes } from 'crypto'
import {
  formTargetAllowed,
  originAllowed,
  originOf,
  secretForms,
  siteOf,
  type LoginRecord
} from '../shared/logins'

/**
 * Signing in with a saved login, done by Superagent itself on the agent's page.
 *
 * The caller has already sealed the page (no agent tool runs on it until this
 * returns) and checked the person's yes. Here:
 *  1. the page must be on one of the login's origins, exactly (top frame);
 *  2. it is loaded again, so nothing an agent ran in it before is still there to
 *     listen to the fields;
 *  3. fields are looked for in the top document only: a form inside a frame is
 *     never filled (another origin's frame could be a planted form);
 *  4. each field is focused and the text inserted as typing would (CDP
 *     Input.insertText), never written into the page's own script source;
 *  5. a form that would send elsewhere or by GET is not submitted;
 *  6. after each step the origin is checked again, up to four steps (user name
 *     first, then password, then a 2FA code);
 *  7. at the end every field that still holds a secret is emptied (compared by
 *     hash, so the secret is not handed to the page's script to compare), as
 *     1Password checks the page after its autofill.
 *
 * No Electron here: the page is handed in, so the steps are tested with a fake.
 */

export interface FillPage {
  url(): Promise<string>
  /** Run a script in the page's top document; returns its JSON-able result (promises awaited). */
  run(js: string): Promise<unknown>
  /** Insert text at the focused element, as typing it would. */
  insertText(text: string): Promise<void>
  pressEnter(): Promise<void>
  /** Load an address and wait for it. */
  load(url: string): Promise<void>
}

export type FillOutcome =
  | { ok: true; url: string; steps: number; forgot?: number }
  | {
      ok: false
      code:
        | 'not-on-site'
        | 'redirected'
        | 'no-form'
        | 'frame-only'
        | 'captcha'
        | 'needs-code'
        | 'signup-form'
        | 'not-sign-in'
        | 'form-target'
        | 'rejected'
        | 'stuck'
        | 'error'
      why: string
      url?: string
    }

export interface FillDeps {
  code?: () => Promise<string>
  sleep?: (ms: number) => Promise<void>
  /** How long to wait for the page to answer a submit. */
  settleMs?: number
  /** How often site storage is swept for the password while filling. */
  pollMs?: number
}

interface Scan {
  user: boolean
  pass: boolean
  passCount: number
  otp: boolean
  captcha: boolean
  frames: boolean
  /** Every place the form could be sent to. */
  sends: { action: string | null; method: string | null }[]
  /** Other filled text fields in the same form. */
  extra?: number
  sig: string
}

const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex')

/** A form's submit buttons in page order, the one Enter presses first; form.elements has no image buttons. */
const SUBMITS_JS = `(form) => [...form.getRootNode().querySelectorAll('button, input')]
    .filter((b) => b.form === form && (b.type === 'submit' || b.type === 'image'))`

/** Find the sign-in fields of the top document and mark them with this run's nonce. */
export function scanJs(nonce: string): string {
  return `(() => {
  const N = ${JSON.stringify(nonce)};
  for (const el of document.querySelectorAll('[data-sa-fill]')) el.removeAttribute('data-sa-fill');
  const shown = (el) => {
    if (!el || el.disabled || el.readOnly) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  };
  const all = (root, out) => {
    for (const el of root.querySelectorAll('input')) out.push(el);
    for (const host of root.querySelectorAll('*')) if (host.shadowRoot) all(host.shadowRoot, out);
    return out;
  };
  const inputs = all(document, []).filter(shown);
  const ac = (el) => (el.getAttribute('autocomplete') || '').toLowerCase();
  const words = (el) => [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), ac(el)].join(' ').toLowerCase();
  const isPay = (el) => /^cc-|card|cvc|cvv|iban/.test(ac(el) + ' ' + words(el));
  const pass = inputs.filter((el) => el.type === 'password' && !isPay(el));
  const otp = inputs.find((el) => !isPay(el) && el.type !== 'password' &&
    (ac(el) === 'one-time-code' || /(^|[^a-z])(otp|totp|2fa|mfa|one.?time|verification.?code|auth(entication)?.?code|security.?code|passcode)([^a-z]|$)/.test(words(el)) ||
     (/(^|[^a-z])code([^a-z]|$)/.test(words(el)) && (el.inputMode === 'numeric' || el.maxLength === 6))));
  const userLike = (el) => ['text', 'email', 'tel', ''].includes(el.type) && el !== otp && !isPay(el) &&
    (/username|email/.test(ac(el)) || /user|email|e-mail|login|account|identifier|phone/.test(words(el)) || el.type === 'email');
  const p = pass[0] || null;
  let u = null;
  const scope = (p && p.form) || (otp && otp.form) || null;
  const pool = inputs.filter((el) => userLike(el) && (!scope || el.form === scope || !el.form));
  if (p) {
    const before = pool.filter((el) => el.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING);
    u = before[before.length - 1] || null;
  } else if (!otp) {
    u = pool[0] || null;
  }
  if (u) u.setAttribute('data-sa-fill', N + ':u');
  if (p) p.setAttribute('data-sa-fill', N + ':p');
  if (otp && !p) otp.setAttribute('data-sa-fill', N + ':o');
  const form = (p || otp || u) ? ((p || otp || u).form) : null;
  // Every button that can send it, also one elsewhere on the page (form="…"): its own
  // formaction / formmethod win over the form's.
  const btns = form ? (${SUBMITS_JS})(form) : [];
  const own = form ? { action: form.getAttribute('action'), method: form.getAttribute('method') || '' } : null;
  const sends = btns.map((b) => ({
    action: b.hasAttribute('formaction') ? b.getAttribute('formaction') : own.action,
    method: b.hasAttribute('formmethod') ? b.getAttribute('formmethod') : own.method }));
  if (own && !sends.length) sends.push(own);
  // Other fields someone could have filled in: a sign-in form has none (a settings,
  // transfer or "confirm to delete" page does).
  const marked = new Set([u, p, otp].filter(Boolean));
  const extra = form ? [...form.elements].filter((el) => !marked.has(el) && shown(el) &&
    ((el.tagName === 'INPUT' && ['text', 'email', 'tel', 'number', 'url', 'search', ''].includes(el.type) && el.value) ||
     (el.tagName === 'TEXTAREA' && el.value))).length : 0;
  // A challenge a person has to solve (a checkbox or picture grid), not the invisible kind's badge.
  const captcha = [...document.querySelectorAll('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], .h-captcha iframe, .cf-turnstile iframe')]
    .some((f) => { if (f.closest('.grecaptcha-badge')) return false; const r = f.getBoundingClientRect(); return r.width >= 280 && r.height >= 60; });
  const frames = [...document.querySelectorAll('iframe')].some((f) => { const r = f.getBoundingClientRect(); return r.width > 150 && r.height > 80; });
  return {
    user: !!u, pass: !!p, passCount: pass.length, otp: !!otp && !p, captcha, frames,
    sends,
    extra,
    sig: performance.timeOrigin + '|' + location.href + '|' + [u, p, otp].map((el) => el ? (el.name || el.id || el.type) : '-').join(',')
  };
})()`
}

/** Focus a marked field and empty it; true when it is the focused element of the top document. */
export function focusJs(nonce: string, role: 'u' | 'p' | 'o'): string {
  return `(() => {
  const el = document.querySelector('[data-sa-fill="${nonce}:${role}"]') ||
    [...document.querySelectorAll('*')].map((h) => h.shadowRoot && h.shadowRoot.querySelector('[data-sa-fill="${nonce}:${role}"]')).find(Boolean);
  if (!el) return false;
  el.scrollIntoView({ block: 'center' });
  el.focus();
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  set.call(el, '');
  el.dispatchEvent(new Event('input', { bubbles: true }));
  let a = document.activeElement;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  return a === el;
})()`
}

/** How long the marked field's text is (to check the insert landed, without reading it). */
export function lengthJs(nonce: string, role: 'u' | 'p' | 'o'): string {
  return `(() => { const el = document.querySelector('[data-sa-fill="${nonce}:${role}"]') ||
    [...document.querySelectorAll('*')].map((h) => h.shadowRoot && h.shadowRoot.querySelector('[data-sa-fill="${nonce}:${role}"]')).find(Boolean);
    return el ? el.value.length : -1 })()`
}

/** Submit the marked form: its submit button, else requestSubmit; 'none' = press Enter instead. */
export function submitJs(nonce: string): string {
  return `(() => {
  const el = document.querySelector('[data-sa-fill^="${nonce}:p"], [data-sa-fill^="${nonce}:o"], [data-sa-fill^="${nonce}:u"]');
  const form = el && el.form;
  if (!form) return 'none';
  const btn = (${SUBMITS_JS})(form)[0];
  if (btn && !btn.disabled) { btn.click(); return 'clicked'; }
  if (form.requestSubmit) { form.requestSubmit(); return 'requested'; }
  return 'none';
})()`
}

/** Empty every input whose value is one of these secrets (by SHA-256), and drop the marks. */
export function scrubJs(hashes: string[]): string {
  return `(async () => {
  const H = new Set(${JSON.stringify(hashes)});
  const hex = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const all = (root, out) => { for (const el of root.querySelectorAll('input, textarea')) out.push(el);
    for (const h of root.querySelectorAll('*')) if (h.shadowRoot) all(h.shadowRoot, out); return out; };
  let n = 0;
  for (const el of all(document, [])) {
    el.removeAttribute('data-sa-fill');
    if (!el.value || !H.has(await hex(el.value))) continue;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    n++;
  }
  return n;
})()`
}

/** What the site keeps where a page script can read it: storage and readable cookies (to main only). */
export const STORAGE_JS = `(() => {
  const out = [];
  for (const [where, st] of [['local', localStorage], ['session', sessionStorage]])
    try { for (let i = 0; i < st.length; i++) { const k = st.key(i); out.push({ where, key: k, value: String(st.getItem(k)) }) } } catch {}
  for (const c of document.cookie ? document.cookie.split('; ') : []) {
    const i = c.indexOf('='); out.push({ where: 'cookie', key: c.slice(0, i), value: c.slice(i + 1) })
  }
  return out;
})()`

/** Remove these storage keys and cookies (by name only: the values never go back into the page). */
export function forgetJs(keys: { where: string; key: string }[]): string {
  return `(() => {
  for (const { where, key } of ${JSON.stringify(keys)}) {
    try {
      if (where === 'local') localStorage.removeItem(key);
      else if (where === 'session') sessionStorage.removeItem(key);
      else for (const path of ['/', location.pathname]) document.cookie = key + '=; Max-Age=0; path=' + path;
    } catch {}
  }
  return true;
})()`
}

/**
 * A site that kept the password where a page script reads it (localStorage,
 * sessionStorage, a readable cookie) would hand it to the agent's next script.
 * Those keys are removed; how many is returned for the audit line.
 */
export async function forgetStored(page: Pick<FillPage, 'run'>, password: string): Promise<number> {
  const forms = secretForms(password)
  if (!forms.length) return 0
  const entries = ((await page.run(STORAGE_JS).catch(() => [])) ?? []) as {
    where: string
    key: string
    value: string
  }[]
  const hits = entries.filter((e) => forms.some((f) => e.value.includes(f) || e.key.includes(f)))
  if (hits.length)
    await page.run(forgetJs(hits.map(({ where, key }) => ({ where, key })))).catch(() => 0)
  return hits.length
}

const STEPS = 4

/**
 * Sign in on `page` with `login`. Never throws with the secret in its message:
 * any failure is one of the outcomes above, in words.
 */
export async function fillLogin(
  page: FillPage,
  login: LoginRecord,
  deps: FillDeps = {}
): Promise<FillOutcome> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const settleMs = deps.settleMs ?? 12_000
  const nonce = randomBytes(8).toString('hex')
  const hashes = [sha(login.password)]
  const where = login.origins.map(siteOf).join(', ')
  const onSite = async (): Promise<string | null> => {
    const u = await page.url()
    return originAllowed(login.origins, u) ? u : null
  }
  let lastUrl = ''
  // The document a secret was last typed into: left on screen after a failure, its
  // scripts could still hold it, so it is loaded fresh.
  let typedDoc: number | null = null
  let done = false
  let poll: ReturnType<typeof setInterval> | null = null
  let polled = 0
  try {
    const start = await page.url()
    lastUrl = start
    if (!originAllowed(login.origins, start))
      return {
        ok: false,
        code: 'not-on-site',
        why: `this page is on ${originOf(start) ? siteOf(originOf(start)!) : 'no website'}, and “${login.name}” is only filled on ${where}. Open its sign-in page there first.`,
        url: start
      }
    // A fresh document: whatever an agent left running in this one is gone. Without
    // its #fragment (a fragment change stays in the same document), and checked: a
    // page that refused to leave (an agent's beforeunload) is not filled.
    const before = await page.run('performance.timeOrigin')
    await page.load(start.replace(/#.*$/, ''))
    if ((await page.run('performance.timeOrigin')) === before)
      return {
        ok: false,
        code: 'error',
        why: 'the page could not be loaded fresh before filling it',
        url: start
      }
    let url = await onSite()
    if (!url)
      return {
        ok: false,
        code: 'redirected',
        why: `the page went to another site while loading`,
        url: await page.url()
      }
    // While filling, a key the page puts the password into is removed within 200 ms:
    // Chromium writes storage to disk only seconds later, so it never gets there.
    poll = setInterval(() => {
      forgetStored(page, login.password)
        .then((n) => (polled += n))
        .catch(() => 0)
    }, deps.pollMs ?? 200)
    lastUrl = url
    let filledUser = false
    let filledPass = false
    let filledCode = false
    let passDoc: number | null = null
    let steps = 0
    for (let step = 0; step < STEPS; step++) {
      const s = (await page.run(scanJs(nonce))) as Scan
      url = await onSite()
      if (!url)
        return {
          ok: false,
          code: 'redirected',
          why: 'the page went to another site',
          url: await page.url()
        }
      lastUrl = url
      const anything = s.user || s.pass || s.otp
      if (!anything) {
        if (step === 0)
          return s.frames
            ? {
                ok: false,
                code: 'frame-only',
                why: 'the sign-in form is not on the page itself (it may be inside a frame, which Superagent never fills)',
                url
              }
            : { ok: false, code: 'no-form', why: 'there is no sign-in form on this page', url }
        // Signed in without leaving the document the password was typed into (a
        // single-page app): its scripts may still hold it. Load the page fresh.
        if (passDoc !== null && (await page.run('performance.timeOrigin')) === passDoc) {
          // Without its #fragment: a fragment-only change stays in the same document.
          await page.load(url.replace(/#.*$/, ''))
          const fresh = await onSite()
          if (!fresh)
            return {
              ok: false,
              code: 'redirected',
              why: 'the page went to another site',
              url: await page.url()
            }
          if ((await page.run('performance.timeOrigin')) === passDoc)
            return {
              ok: false,
              code: 'error',
              why: 'signed in, but the page could not be loaded fresh afterwards, so it was left closed to you; open it again with browser_navigate',
              url: fresh
            }
          url = fresh
        }
        const forgot = (await forgetStored(page, login.password)) + polled
        done = true
        return { ok: true, url, steps, ...(forgot ? { forgot } : {}) }
      }
      if (s.captcha) return { ok: false, code: 'captcha', why: 'the page shows a captcha', url }
      if (s.passCount > 1)
        return {
          ok: false,
          code: 'signup-form',
          why: 'this looks like a sign-up or change-password form, not a sign-in',
          url
        }
      // The same field asked for again after it was sent: the site said no.
      if ((s.pass && filledPass) || (s.otp && filledCode) || (s.user && !s.pass && filledUser))
        return {
          ok: false,
          code: 'rejected',
          why: 'the site did not accept it (it asked again)',
          url
        }
      if ((s.extra ?? 0) > 0)
        return {
          ok: false,
          code: 'not-sign-in',
          why: 'this form has other fields filled in, so it is not just a sign-in (a settings or confirmation page)',
          url
        }
      for (const t of s.sends) {
        const target = formTargetAllowed(t.action, t.method, url, login.origins)
        if (!target.ok) return { ok: false, code: 'form-target', why: target.why, url }
      }
      if (s.otp) {
        if (!login.totp || !deps.code)
          return {
            ok: false,
            code: 'needs-code',
            why: 'the site asks for a verification code and no 2FA key is saved with this login',
            url
          }
        const code = await deps.code()
        hashes.push(sha(code))
        typedDoc = (await page.run('performance.timeOrigin')) as number
        await fill(page, nonce, 'o', code)
        filledCode = true
      } else {
        if (s.user && !filledUser) {
          await fill(page, nonce, 'u', login.username)
          filledUser = true
        }
        if (s.pass) {
          passDoc = (await page.run('performance.timeOrigin')) as number
          typedDoc = passDoc
          await fill(page, nonce, 'p', login.password)
          filledPass = true
        }
      }
      // Right before sending: still on the site?
      if (!(await onSite()))
        return {
          ok: false,
          code: 'redirected',
          why: 'the page went to another site',
          url: await page.url()
        }
      const how = (await page.run(submitJs(nonce))) as string
      if (how === 'none') await page.pressEnter()
      steps++
      // Wait for the page to answer: a new address or other fields.
      const until = Date.now() + settleMs
      let moved = false
      while (Date.now() < until) {
        await sleep(250)
        let next: Scan | null = null
        try {
          next = (await page.run(scanJs(nonce))) as Scan
        } catch {
          continue // mid-navigation
        }
        if (next.sig !== s.sig) {
          moved = true
          break
        }
      }
      if (!moved)
        return {
          ok: false,
          code: 'stuck',
          why: 'the page still shows the same form after sending it (a wrong password, or something only you can do)',
          url: await page.url()
        }
    }
    return {
      ok: false,
      code: 'stuck',
      why: 'the sign-in took more steps than Superagent fills',
      url: lastUrl
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    // Only our own words: an error from the page could carry anything.
    return {
      ok: false,
      code: 'error',
      why: /timed out/i.test(msg) ? 'the page stopped answering' : 'the page could not be filled',
      url: lastUrl
    }
  } finally {
    if (poll) clearInterval(poll)
    await page.run(scrubJs(hashes)).catch(() => 0)
    await forgetStored(page, login.password).catch(() => 0)
    if (!done && typedDoc !== null) {
      try {
        if ((await page.run('performance.timeOrigin')) === typedDoc)
          await page.load((await page.url()).replace(/#.*$/, ''))
      } catch {
        /* the seal still holds until the caller lifts it */
      }
    }
  }
}

async function fill(
  page: FillPage,
  nonce: string,
  role: 'u' | 'p' | 'o',
  text: string
): Promise<void> {
  if (!(await page.run(focusJs(nonce, role)))) throw new Error('could not focus the field')
  await page.insertText(text)
  const len = (await page.run(lengthJs(nonce, role))) as number
  if (len !== text.length) throw new Error('the field did not take the text')
}
