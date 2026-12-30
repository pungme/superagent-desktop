import { basePaneOf } from './login-hold'
import { echoForms, type PageText } from './login-echo'

/** No Electron imports: both browser and computer tools consult this barrier. */
const held = new Map<string, Map<object, boolean>>()
const listeners = new Set<(base: string) => void>()
// Session-only. Never sent to a renderer, persisted, or exposed as a tool.
const secrets = new Set<string>()
export const HTTP_AUTH_WAIT =
  'This site is waiting for a browser sign-in. The person must open this tab’s full browser pane and enter the username and password in its prompt. Browser tools cannot read, fill or submit it.'
export function authHeld(id: string): boolean {
  return held.has(basePaneOf(id))
}
export function anyAuthHeld(): boolean {
  return held.size > 0
}
export function holdAuth(id: string, token: object, pending = true): void {
  const base = basePaneOf(id)
  const set = held.get(base) ?? new Map<object, boolean>()
  set.set(token, pending)
  held.set(base, set)
  if (pending) for (const f of listeners) f(base)
}
export function releaseAuth(id: string, token: object): void {
  const base = basePaneOf(id),
    set = held.get(base)
  set?.delete(token)
  if (!set?.size) held.delete(base)
}
export function rememberHttpSecret(username: string, password: string): void {
  if (password) {
    secrets.add(password)
    secrets.add(`${username}:${password}`)
  }
}
export function scrubHttpSecrets(text: string): string {
  let out = text
  for (const secret of secrets)
    for (const form of new Set([secret, ...echoForms(secret)]))
      if (form) out = out.split(form).join('[hidden by Superagent]')
  return out
}
/** An agent navigation must return immediately when its load reaches a challenge. */
export function authAware<T>(id: string, work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onHold = (base: string): void => {
      if (base === basePaneOf(id)) {
        listeners.delete(onHold)
        reject(new Error(HTTP_AUTH_WAIT))
      }
    }
    listeners.add(onHold)
    work.then(resolve, reject).finally(() => listeners.delete(onHold))
    if ([...(held.get(basePaneOf(id))?.values() ?? [])].some(Boolean)) onHold(basePaneOf(id))
  })
}

/** Unlike form autofill, HTTP credentials have no harmless pre-existing field value. */
export function repeatsHttpSecret(page: PageText, values: Iterable<string>): boolean {
  return [...values].some((value) =>
    [value, ...echoForms(value)].some(
      (form) =>
        !!form && (page.text.includes(form) || page.fields.some((field) => field.includes(form)))
    )
  )
}
