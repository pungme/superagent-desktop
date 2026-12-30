/** Claims, shell hooks and tools share the cleaner without importing Electron. */
interface AppActivity {
  used(udid: string): boolean
  beforeUse(udid: string): Promise<string | undefined>
  note(udid: string): string | undefined
  installNote(udid: string): string | undefined
  restarted(udid: string): void
}
let activity: AppActivity | undefined
export function setSimAppActivity(value: AppActivity | undefined): void { activity = value }
export function simAppUse(udid: string): boolean { return activity?.used(udid) ?? true }
export async function beforeSimAppUse(udid: string): Promise<string | undefined> { return activity?.beforeUse(udid) }
export function simAppNote(udid: string): string | undefined { return activity?.note(udid) }
export function simAppInstallNote(udid: string): string | undefined { return activity?.installNote(udid) }
export function simAppRestarted(udid: string): void { activity?.restarted(udid) }
