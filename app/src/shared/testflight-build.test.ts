import { describe, expect, it } from 'vitest'
import { versionNamedIn } from './testflight-build'

describe('the version a title names', () => {
  it.each([
    ['iOS 1.0.15 build 272 for TestFlight (faster lists)', '1.0.15'],
    ['Version 2, build 7 for TestFlight', '2'],
    ['iOS 18.2 fixes, 1.1 build 5 for App Store', '1.1'],
    ['iPhone build 5 for TestFlight, v1.2', '1.2'],
    ['iPhone build 5 for TestFlight', null]
  ])('%s', (title, v) => expect(versionNamedIn(title)).toBe(v))
})
