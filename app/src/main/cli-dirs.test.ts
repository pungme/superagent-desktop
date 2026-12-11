import { describe, expect, it } from 'vitest'
import { windowsCliDirs, withCliDirs } from './platform-shell'

const env = {
  USERPROFILE: 'C:\\Users\\Ann',
  APPDATA: 'C:\\Users\\Ann\\AppData\\Roaming',
  Path: 'C:\\Windows'
}

describe('CLI folders on Windows', () => {
  it('lists where Claude and npm globals land', () => {
    expect(windowsCliDirs(env)).toEqual([
      'C:\\Users\\Ann\\.local\\bin',
      'C:\\Users\\Ann\\AppData\\Roaming\\npm'
    ])
  })
  it('puts them on PATH so a CLI installed during setup is found at once', () => {
    const next = withCliDirs(env, 'win32')
    expect(next.PATH).toBe(
      'C:\\Users\\Ann\\.local\\bin;C:\\Users\\Ann\\AppData\\Roaming\\npm;C:\\Windows'
    )
    expect(next.Path).toBeUndefined()
    expect(withCliDirs(next, 'win32').PATH).toBe(next.PATH)
  })
  it('leaves a Mac alone', () => {
    const mac = { PATH: '/usr/bin' }
    expect(withCliDirs(mac, 'darwin')).toBe(mac)
  })
})
