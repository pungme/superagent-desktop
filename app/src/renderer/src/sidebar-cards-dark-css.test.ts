import { readFileSync } from 'fs'
import { join } from 'path'
import { expect, it } from 'vitest'

/**
 * The sidebar is transparent over the window's vibrancy, so a picture of the window (a macOS
 * window screenshot, a capture) has nothing behind it. A Conductor card drawn as see-through white
 * (rgba(255,255,255,0.045)) then reads as a blank white block with white text wherever the
 * picture's alpha is dropped (2026-12-17). Dark faces must be opaque colours.
 */
it("the sidebar's Conductor cards have opaque faces in dark", () => {
  const css = readFileSync(join(__dirname, 'assets', 'main.css'), 'utf8')
  const intro = readFileSync(join(__dirname, 'components', 'conductor-intro.css'), 'utf8')
  const faces = [
    ...css.matchAll(
      /\[data-theme='dark'\] \.sidebar-conductor-row[^{]*\{[^}]*--scc-face:\s*([^;]+);/g
    )
  ].map((m) => m[1])
  expect(faces.length).toBeGreaterThanOrEqual(3)
  const intro_ = /\[data-theme='dark'\] \.scs-empty \{[^}]*background:\s*([^;]+);/.exec(intro)?.[1]
  expect(intro_).toBeTruthy()
  for (const f of [...faces, intro_!]) {
    expect(f).not.toMatch(/rgba|transparent|hsla|\/\s*0?\./)
    expect(f).toMatch(/var\(--bg-content\)/)
  }
})
