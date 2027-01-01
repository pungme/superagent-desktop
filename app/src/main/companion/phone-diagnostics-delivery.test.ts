import { it, expect } from 'vitest'
import { mkdtempSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { savePhoneDiagnostic } from './phone-diagnostics'

it('accepts exits and acknowledges retries without duplicate files, including old names', () => {
  const dir = mkdtempSync(join(tmpdir(), 'diagnostic-delivery-'))
  try {
    for (let i = 79; i >= 0; i--) {
      const params = { kind: i === 79 ? 'exit' : 'hang', id: `id-${i}`, body: '{"seconds":1.8}' }
      const first = savePhoneDiagnostic(dir, 'phone-a', params, i * 1000)
      expect(first.ok).toBe(true)
      expect(savePhoneDiagnostic(dir, 'phone-a', params, 100_000 + i * 1000)).toEqual(first)
    }
    expect(readdirSync(dir)).toHaveLength(80)
    expect(savePhoneDiagnostic(dir, 'phone-b', { kind: 'hang', id: 'id-1', body: '{}' }).ok).toBe(true)
    expect(readdirSync(dir)).toHaveLength(81)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
