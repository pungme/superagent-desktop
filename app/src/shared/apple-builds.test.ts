import { describe, expect, it } from 'vitest'
import { appleProblemWord, appleRow, appleStatus, type AppleFacts } from './apple-builds'

const f = (x: Partial<AppleFacts> = {}): AppleFacts => ({
  app: 'Studio',
  platform: 'IOS',
  version: '1.0.7',
  number: '231',
  uploadedAt: 1,
  processing: 'VALID',
  ...x
})
// Apple's OpenAPI specification 4.6.1, every value.
const INTERNAL =
  'PROCESSING PROCESSING_EXCEPTION MISSING_EXPORT_COMPLIANCE READY_FOR_BETA_TESTING IN_BETA_TESTING EXPIRED IN_EXPORT_COMPLIANCE_REVIEW'
const EXTERNAL = `${INTERNAL} READY_FOR_BETA_SUBMISSION WAITING_FOR_BETA_REVIEW IN_BETA_REVIEW BETA_REJECTED BETA_APPROVED NOT_APPLICABLE`
const STORE =
  'ACCEPTED DEVELOPER_REJECTED IN_REVIEW INVALID_BINARY METADATA_REJECTED PENDING_APPLE_RELEASE PENDING_DEVELOPER_RELEASE PREPARE_FOR_SUBMISSION PROCESSING_FOR_DISTRIBUTION READY_FOR_DISTRIBUTION READY_FOR_REVIEW REJECTED REPLACED_WITH_NEW_VERSION WAITING_FOR_EXPORT_COMPLIANCE WAITING_FOR_REVIEW'

describe('where a build stands at Apple', () => {
  it.each([
    [{ processing: 'PROCESSING' }, 'Processing at Apple', 'now'],
    [{ processing: 'INVALID' }, 'Refused: invalid build', 'bad'],
    [{ internal: 'READY_FOR_BETA_TESTING', external: 'READY_FOR_BETA_SUBMISSION' }, 'Ready for internal testers', 'good'],
    [{ internal: 'IN_BETA_TESTING', external: 'WAITING_FOR_BETA_REVIEW' }, 'Waiting for Apple’s review', 'wait'],
    [{ internal: 'IN_BETA_TESTING', external: 'IN_BETA_TESTING' }, 'With external testers', 'good'],
    [{ internal: 'IN_BETA_TESTING', external: 'BETA_REJECTED' }, 'Refused for external testers', 'bad'],
    [{ expired: true, external: 'IN_BETA_TESTING' }, 'Expired', 'off'],
    [{ external: 'IN_BETA_TESTING', store: 'WAITING_FOR_REVIEW' }, 'Waiting for App Store review', 'wait'],
    [{ external: 'IN_BETA_TESTING', store: 'IN_REVIEW' }, 'In App Store review', 'now'],
    [{ expired: true, store: 'READY_FOR_DISTRIBUTION' }, 'Live on the App Store', 'good'],
    [{ store: 'REJECTED' }, 'Refused by App Review', 'bad'],
    [{ external: 'IN_BETA_TESTING', store: 'PREPARE_FOR_SUBMISSION' }, 'With external testers', 'good']
  ])('%j is "%s"', (x, word, tone) => expect(appleStatus(f(x))).toEqual({ word, tone }))

  it('has its own word for every state Apple lists', () => {
    for (const internal of INTERNAL.split(' ')) expect(appleStatus(f({ internal })).word).not.toContain('Apple says')
    for (const external of EXTERNAL.split(' '))
      expect(appleRow([f({ external, internal: 'IN_BETA_TESTING' })]).detail).not.toContain('Apple says')
    for (const store of STORE.split(' '))
      expect(appleRow([f({ store, internal: 'IN_BETA_TESTING' })]).detail).not.toContain('Apple says')
  })
  it('a state it does not know is quoted as plain letters, not guessed', () => {
    expect(appleStatus(f({ external: 'IN_NEW<b>_STAGE' })).word).toBe('Apple says “in new b stage”')
    expect(appleStatus(f({ store: 'constructor' })).word).toBe('Apple says “constructor”')
    expect(appleStatus(f()).word).toBe('At Apple, status not given')
  })
})

describe('one row for a commit', () => {
  it('iPhone and Mac that agree are one word, else each says its own and the worst gives the mark', () => {
    const iphone = f({ external: 'IN_BETA_TESTING' })
    expect(appleRow([iphone, f({ platform: 'MAC_OS', external: 'IN_BETA_TESTING' })])).toMatchObject({
      word: 'With external testers', name: '1.0.7 (231)'
    })
    expect(appleRow([iphone, f({ platform: 'MAC_OS', external: 'BETA_REJECTED' })])).toMatchObject({
      word: 'iPhone: With external testers · Mac: Refused for external testers', tone: 'bad'
    })
  })
  it('built twice from one commit: the newer upload counts', () => {
    const r = appleRow([f({ number: '9', uploadedAt: 9, external: 'IN_BETA_REVIEW' }), f({ number: '8', uploadedAt: 8, expired: true })])
    expect([r.name, r.word]).toEqual(['1.0.7 (9)', 'In Apple’s review'])
  })
})

it('says why a status is old, and never that there is one when there is none', () => {
  expect(appleProblemWord('silent', 'today 12:40')).toContain('Statuses are from today 12:40.')
  expect(appleProblemWord('refused', '')).toContain('are not known')
})
