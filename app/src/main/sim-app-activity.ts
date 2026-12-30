/** Shared by claims and the cleaner without importing Electron or the simulator module. */
let onUse: (udid: string) => void = () => undefined
export function onSimAppUse(fn: (udid: string) => void): void { onUse = fn }
export function simAppUse(udid: string): void { onUse(udid.toUpperCase()) }
