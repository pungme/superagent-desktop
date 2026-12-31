/** Claims, shell hooks and tools share the cleaner without importing Electron. */
interface AppActivity {
  used(udid: string, chatId?: string): boolean
  released(udid: string, owner: string | null): void
  handoff(udid: string, nextOwner: string): Promise<void>
  beforeUse(udid: string): Promise<string | undefined>
  note(udid: string): string | undefined
  installNote(udid: string): string | undefined
  restarted(udid: string): void
}
let activity: AppActivity | undefined
export function setSimAppActivity(value: AppActivity | undefined): void { activity = value }
export function simAppUse(udid: string, chatId?: string): boolean { return activity?.used(udid, chatId) ?? true }
export async function beforeSimAppUse(udid: string): Promise<string | undefined> { return activity?.beforeUse(udid) }
export function simAppNote(udid: string): string | undefined { return activity?.note(udid) }
export function simAppInstallNote(udid: string): string | undefined { return activity?.installNote(udid) }
export function simAppRestarted(udid: string): void { activity?.restarted(udid) }

export function simAppReleased(udid: string, owner: string | null): void { activity?.released(udid, owner) }
export function beforeSimAppHandoff(udid: string, nextOwner: string): Promise<void> | undefined {
  return activity?.handoff(udid, nextOwner)
}
