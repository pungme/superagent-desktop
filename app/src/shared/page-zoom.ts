/**
 * The zoom a page starts with. Chromium remembers one per site, also over a restart: the person's (always a whole
 * step, 110%, 120%…) is kept, as in any browser. One a screen frame left (its scale, 0.4476…) is nobody's wish.
 */
export function firstZoom(found: number): number {
  const step = Math.round(found * 10) / 10
  return Math.abs(found - step) < 0.0005 && step >= 0.3 && step <= 3 ? step : 1
}
