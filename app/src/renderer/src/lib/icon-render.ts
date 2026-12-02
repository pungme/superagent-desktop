import type { IconOption } from '../../../shared/project-icon-suggest'

/** The option as a 256px square PNG data URI: a tinted gradient with the glyph in its middle. */
export function renderIconPng(o: IconOption, size = 256): string {
  const c = document.createElement('canvas')
  c.width = size
  c.height = size
  const g = c.getContext('2d')
  if (!g) return ''
  const grad = g.createLinearGradient(0, 0, size, size)
  grad.addColorStop(0, `hsl(${o.hue} 78% 66%)`)
  grad.addColorStop(1, `hsl(${(o.hue + 24) % 360} 70% 42%)`)
  g.fillStyle = grad
  g.fillRect(0, 0, size, size)
  // a soft highlight over the top, like the app icons beside it
  const shine = g.createLinearGradient(0, 0, 0, size * 0.6)
  shine.addColorStop(0, 'rgba(255,255,255,0.28)')
  shine.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = shine
  g.fillRect(0, 0, size, size * 0.6)
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  const letters = o.id === 'mono'
  g.font = letters
    ? `700 ${size * 0.48}px -apple-system, "SF Pro Rounded", system-ui, sans-serif`
    : `${size * 0.56}px "Apple Color Emoji", "Segoe UI Emoji", sans-serif`
  if (letters) {
    g.fillStyle = '#fff'
    g.shadowColor = 'rgba(0,0,0,0.25)'
    g.shadowBlur = size * 0.04
  } else {
    g.shadowColor = 'rgba(0,0,0,0.28)'
    g.shadowBlur = size * 0.05
    g.shadowOffsetY = size * 0.02
  }
  g.fillText(o.glyph, size / 2, size * (letters ? 0.53 : 0.55))
  return c.toDataURL('image/png')
}
