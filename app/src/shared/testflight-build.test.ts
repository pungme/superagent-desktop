import { describe, expect, it } from 'vitest'
import { versionNamedIn } from './testflight-build'

describe('the version a title names', () => {
  it.each([
    ['iOS 1.0.15 build 272 for TestFlight (faster lists)', '1.0.15'],
    ['Version 2, build 7 for TestFlight', '2'],
    ['iOS 18.2 fixes, 1.1 build 5 for App Store', '1.1'],
    ['iPhone build 5 for TestFlight, v1.2', '1.2'],
    ['iPhone build 5 for TestFlight', null],
    ['Fix iOS 18.2 crash, build 272 for TestFlight', null],
    ['1.1: no crash on iPadOS 18.2, build 5 for TestFlight', '1.1'],
    ['iOS build 7 for TestFlight (fixes macOS 15.1 sync)', null],
    ['iOS build 227 for TestFlight (1.0.4): scroll-up keeps place', '1.0.4'],
    ['iOS 1.0.11 build 254 for TestFlight (the 1.0.10 train is closed)', '1.0.11']
  ])('%s', (title, v) => expect(versionNamedIn(title)).toBe(v))
})
