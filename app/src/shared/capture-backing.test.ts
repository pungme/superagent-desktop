import { describe, expect, it } from 'vitest'
import { CAPTURE_BACKING_CSS, isTestRun, wantsCaptureBacking } from './capture-backing'

describe('capture backing', () => {
  it('only a test run on a Mac gets it', () => {
    expect(wantsCaptureBacking('darwin', { COVE_PERF_DATA: '/x' })).toBe(true)
    expect(wantsCaptureBacking('darwin', { COVE_USER_DATA: '/x' })).toBe(true)
    expect(wantsCaptureBacking('darwin', { COVE_E2E_PROJECT: '/p' })).toBe(true)
    expect(wantsCaptureBacking('darwin', {})).toBe(false)
    expect(wantsCaptureBacking('darwin', { COVE_E2E_PROJECT: '' })).toBe(false)
    expect(wantsCaptureBacking('win32', { COVE_PERF_DATA: '/x' })).toBe(false)
    expect(isTestRun({ HOME: '/u' })).toBe(false)
  })
  it('paints an opaque tone in both themes', () => {
    expect(CAPTURE_BACKING_CSS).toMatch(/#17181c/)
    expect(CAPTURE_BACKING_CSS).toMatch(/data-theme='light'.*#f3f3f5/)
  })
})
