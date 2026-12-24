import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { expect, it } from 'vitest'

// What the gate does with a clear is in sim-trim-flow.test.ts. Here: nobody boots a device around it.
it('every place in the app that boots a device goes through the gate, and the hook announces a shell boot', () => {
  const boots = readdirSync(__dirname)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .flatMap((f) => readFileSync(join(__dirname, f), 'utf8').split('\n').filter((l) => /\['(?:simctl', ')?boot',/.test(l)).map((l) => `${f}: ${l.trim()}`))
  expect(boots.length).toBeGreaterThanOrEqual(4)
  expect(boots.filter((l) => !l.includes('starting(udid, () =>'))).toEqual([])
  expect(readFileSync(join(__dirname, 'hooks.ts'), 'utf8')).toContain('await aboutToStart(simulatorsBootedBy(cmd))')
})
