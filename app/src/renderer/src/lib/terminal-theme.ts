import type { ITheme } from '@xterm/xterm'

const DARK: ITheme = {
  background: '#17181c',
  foreground: '#d8dae0',
  cursor: '#f0f0f2',
  cursorAccent: '#17181c',
  selectionBackground: 'rgba(255,255,255,0.22)',
  black: '#2b2d33',
  red: '#ff7b72',
  green: '#7ee787',
  yellow: '#e3b341',
  blue: '#79b8ff',
  magenta: '#d2a8ff',
  cyan: '#76e3ea',
  white: '#d8dae0',
  brightBlack: '#6e7380',
  brightRed: '#ffa198',
  brightGreen: '#a2f0a8',
  brightYellow: '#f2cc60',
  brightBlue: '#a5d0ff',
  brightMagenta: '#e2c5ff',
  brightCyan: '#a5f0f5',
  brightWhite: '#ffffff'
}

const LIGHT: ITheme = {
  background: '#fbfbfc',
  foreground: '#24262b',
  cursor: '#17181d',
  cursorAccent: '#fbfbfc',
  selectionBackground: 'rgba(23,24,29,0.16)',
  black: '#24262b',
  red: '#cf222e',
  green: '#1a7f37',
  yellow: '#7d5a00',
  blue: '#0550ae',
  magenta: '#8250df',
  cyan: '#0a7d8c',
  white: '#6e7380',
  brightBlack: '#57606a',
  brightRed: '#a40e26',
  brightGreen: '#116329',
  brightYellow: '#633c01',
  brightBlue: '#0a3069',
  brightMagenta: '#6639ba',
  brightCyan: '#1b7c83',
  brightWhite: '#8c929c'
}

/** The terminal's colours for the app's current theme (light / dark). */
export function termTheme(): ITheme {
  return document.documentElement.getAttribute('data-theme') === 'light' ? LIGHT : DARK
}
