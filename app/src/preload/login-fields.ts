/**
 * The sign-in fields of one document, as the pane's preload sees them (its own
 * isolated world: the page cannot call or change this). Used to offer a saved
 * login at the field the person is in, and to fill it after they chose one.
 */

const TEXTY = ['text', 'email', 'tel', '']

export interface SignInFields {
  user: HTMLInputElement | null
  pass: HTMLInputElement | null
  /** Surely a sign-in (a password field, or a field the site calls the user name). */
  sure: boolean
}

export function deepActive(): Element | null {
  let a = document.activeElement
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement
  return a
}

/** On screen for a person: not hidden, not see-through, not in a collapsed box (Apple's second step). */
export function isShown(el: HTMLInputElement): boolean {
  if (el.disabled || el.readOnly || el.type === 'hidden') return false
  const r = el.getBoundingClientRect()
  if (r.width < 40 || r.height < 10) return false
  if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
  if (deepActive() === el) return true
  if (el.closest('[aria-hidden="true"], [inert]')) return false
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const b = p.getBoundingClientRect()
    if ((b.height < 4 || b.width < 4) && getComputedStyle(p).overflow !== 'visible') return false
    if (Number(getComputedStyle(p).opacity) < 0.05) return false
  }
  return true
}

/** The document's shadow roots. Finding them walks every element, so on a very large page not each time. */
let roots: WeakRef<ShadowRoot>[] = []
let rootsAt = -Infinity
const ROOTS_MS = 5000
function shadowRoots(fresh: boolean): ShadowRoot[] {
  if (fresh || performance.now() - rootsAt > ROOTS_MS) {
    const found: ShadowRoot[] = []
    const walk = (root: ParentNode, depth: number): void => {
      for (const el of root.querySelectorAll('*'))
        if (el.shadowRoot) {
          found.push(el.shadowRoot)
          if (depth < 3) walk(el.shadowRoot, depth + 1)
        }
    }
    walk(document, 0)
    roots = found.map((r) => new WeakRef(r))
    rootsAt = performance.now()
    return found
  }
  return roots.map((r) => r.deref()).filter((r): r is ShadowRoot => !!r?.host.isConnected)
}

function inputs(fresh: boolean): HTMLInputElement[] {
  return [document, ...shadowRoots(fresh)].flatMap((r) => [...r.querySelectorAll('input')])
}

const ac = (el: Element): string => (el.getAttribute('autocomplete') ?? '').toLowerCase()
const words = (el: HTMLInputElement): string =>
  [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), ac(el)].join(' ').toLowerCase()
const isPay = (el: HTMLInputElement): boolean =>
  /(^|\s)cc-/.test(ac(el)) || /card.?num|cvc|cvv|iban/.test(words(el))
export const isCode = (el: HTMLInputElement): boolean =>
  ac(el).includes('one-time-code') ||
  /(^|[^a-z])(otp|totp|2fa|mfa|one.?time)([^a-z]|$)/.test(words(el))

/** null: not a sign-in (nothing there, or a sign-up / change of password). `fresh`: look everywhere again. */
export function signInFields(at: HTMLInputElement | null, fresh = false): SignInFields | null {
  const all = inputs(fresh).filter(isShown)
  const scope = at?.form ? all.filter((el) => el.form === at.form) : all
  const passwords = scope.filter((el) => el.type === 'password' && !isPay(el) && !isCode(el))
  if (passwords.length > 1 || passwords.some((el) => ac(el).includes('new-password'))) return null
  const pass = passwords[0] ?? null
  const called = (el: HTMLInputElement): boolean => /(^|\s)username(\s|$)/.test(ac(el))
  const userLike = (el: HTMLInputElement): boolean =>
    TEXTY.includes(el.type) &&
    !isPay(el) &&
    !isCode(el) &&
    (called(el) ||
      el.type === 'email' ||
      /user|email|e-mail|login|account|identifier|phone/.test(words(el)))
  const users = scope.filter(userLike)
  let user: HTMLInputElement | null
  if (pass) {
    const before = users.filter(
      (el) => el.compareDocumentPosition(pass) & Node.DOCUMENT_POSITION_FOLLOWING
    )
    user = before[before.length - 1] ?? null
  } else user = (at && users.includes(at) ? at : null) ?? users.find(called) ?? null
  if (!pass && !user) return null
  return { user, pass, sure: !!pass || (!!user && called(user)) }
}

export interface Send {
  action: string | null
  method: string | null
}
/**
 * Every place the form these fields are in could be sent to (main judges each): by any
 * submit button that belongs to it, also one elsewhere on the page (`form="…"`), or by
 * itself. Buttons are asked for their form, as form.elements leaves image buttons out.
 */
export function formTargets(f: SignInFields): Send[] {
  const form = (f.pass ?? f.user)?.form
  if (!form) return []
  const own = { action: form.getAttribute('action'), method: form.getAttribute('method') }
  const buttons = [
    ...(form.getRootNode() as Document | ShadowRoot).querySelectorAll<
      HTMLButtonElement | HTMLInputElement
    >('button, input')
  ].filter((b) => b.form === form && (b.type === 'submit' || b.type === 'image'))
  return [
    ...buttons.map((b) => ({
      action: b.getAttribute('formaction') ?? own.action,
      method: b.getAttribute('formmethod') ?? own.method
    })),
    ...(buttons.length ? [] : [own])
  ]
}

/** Put a value in as typing would leave it (frameworks listen for these events). */
export function setField(el: HTMLInputElement, value: string): boolean {
  if (el.value !== value) {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    set?.call(el, value)
    el.dispatchEvent(
      new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertReplacementText' })
    )
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  return el.value === value
}

/** A selector for exactly this element in the light DOM, or null inside a shadow root. */
export function pathOf(el: Element): string | null {
  const parts: string[] = []
  let n: Element = el
  while (n.parentElement) {
    parts.unshift(`:nth-child(${[...n.parentElement.children].indexOf(n) + 1})`)
    n = n.parentElement
  }
  return n === document.documentElement ? [':root', ...parts].join(' > ') : null
}
