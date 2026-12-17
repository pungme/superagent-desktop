/**
 * Show Superagent Control in the menu bar: the rules with no Electron (main/tray.ts and
 * main/dot.ts apply them). "dot can live inside the top toolbar".
 */

export type BarState = 'idle' | 'listening' | 'working' | 'needs-you'

/**
 * What the menu-bar icon says. Something waiting on you beats everything;
 * then the microphone being open; then work going on (a chat of any kind, or
 * an agent using the Mac); else idle.
 */
export function barState(f: {
  needsYou: boolean
  listening: boolean
  working: boolean
  usingMac: boolean
}): BarState {
  if (f.needsYou) return 'needs-you'
  if (f.listening) return 'listening'
  if (f.working || f.usingMac) return 'working'
  return 'idle'
}

/** Pressed this long on the icon, it is hold-to-talk; shorter, it is a click. */
export const HOLD_MS = 260

/** A press that ended: a click, or the end of a hold (send what was said). */
export function pressKind(heldMs: number): 'click' | 'hold' {
  return heldMs >= HOLD_MS ? 'hold' : 'click'
}

/**
 * Where the panel goes, under the icon: centred on it, kept inside the
 * screen's work area with a small margin, its top just under the menu bar.
 */
export function panelBounds(
  icon: { x: number; y: number; width: number; height: number },
  size: { width: number; height: number },
  area: { x: number; y: number; width: number; height: number },
  margin = 8
): { x: number; y: number; width: number; height: number } {
  const wantX = Math.round(icon.x + icon.width / 2 - size.width / 2)
  const x = Math.max(area.x + margin, Math.min(wantX, area.x + area.width - size.width - margin))
  const y = Math.max(area.y, Math.round(icon.y + icon.height))
  return { x, y, width: size.width, height: size.height }
}

/**
 * The two old switches become one ("Let Superagent Control use this Mac"). Nobody loses
 * what they had on: a floating Dot stays on screen (as the new "also float on
 * screen"), and a person who had only Computer use on gets the Dot in the menu
 * bar with it, so the one switch is not off while its power is on.
 * `get` reads a stored value; returns what to write (nothing if nothing).
 */
export function migrateDotSettings(
  get: (key: string) => string | null | undefined,
  computerOn: boolean
): Record<string, string> {
  if (get('dot.menubarMigrated') === '1') return {}
  const out: Record<string, string> = { 'dot.menubarMigrated': '1' }
  const dotOn = get('dot.enabled') === '1'
  // The corner Dot, for anyone who has it today.
  if (dotOn && get('dot.float') == null) out['dot.float'] = '1'
  // Computer use on without the Dot: the switch is one thing now.
  if (computerOn && !dotOn) out['dot.enabled'] = '1'
  return out
}

/** Whether the floating corner tile is wanted: the Dot is on and "also float on screen" is. */
export function floatWanted(dotOn: boolean, floatSetting: string | null | undefined): boolean {
  return dotOn && floatSetting === '1'
}
