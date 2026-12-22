/**
 * Resolves once the view just asked for is on screen: two animation frames (the first draws it), or
 * `max` ms when no frame comes (a window nobody sees draws none).
 *
 * What a click asks main for goes after this, not before. Main answers in order, and the native page
 * of the view being left comes down by a message too: asked first, a slow read (a Conductor's state,
 * up to 430 ms on the real store) kept that page painted over the next Conductor (2026-12-22, "it
 * show as ghost for a second").
 */
export function afterPaint(max = 150): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== 'function') return resolve()
    const t = setTimeout(resolve, max)
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        clearTimeout(t)
        resolve()
      })
    )
  })
}
