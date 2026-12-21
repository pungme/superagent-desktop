/** A menu built in the window itself (no main round trip), e.g. a toolbar tab's "Open beside". */
export interface LocalItem {
  label: string
  enabled?: boolean
  run: () => void
}
export const LOCAL_EVENT = 'cove:local-ctxmenu'
/** The token ContextMenu gives such a menu (main's menus have positive tokens). */
export const LOCAL_TOKEN = -1
/** Show the app's right-click menu (components/ContextMenu.tsx) with items that run here. */
export function showLocalMenu(x: number, y: number, items: LocalItem[]): void {
  window.dispatchEvent(new CustomEvent(LOCAL_EVENT, { detail: { x, y, items } }))
}
