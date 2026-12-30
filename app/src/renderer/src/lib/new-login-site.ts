/**
 * The site "Add login…" was pressed for at a sign-in field, until Settings → Logins
 * is on screen with it (cleared once shown, not when read: React may render twice).
 */
let site: string | null = null
export function setNewLoginSite(s: string | null): void {
  site = s
}
export function newLoginSite(): string | null {
  return site
}

/** The login form on Settings → Logins holds something not saved yet: Escape leaves the page open. */
let touched = false
export function setLoginFormTouched(on: boolean): void {
  touched = on
}
export function loginFormTouched(): boolean {
  return touched
}
