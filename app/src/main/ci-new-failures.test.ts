import { describe, expect, it } from 'vitest'
// @ts-ignore -- a plain script the Windows workflow runs
import { failedIn, newFailures } from '../../scripts/ci-new-failures.mjs'

const XML = `<testsuites><testsuite name="src/a.test.ts">
<testcase classname="src/a.test.ts" name="passes" time="1"/>
<testcase classname="src/a.test.ts" name="passes with output" time="1"><system-out>x</system-out></testcase>
<testcase classname="src\\a.test.ts" name="it &gt; says &quot;no&quot; &amp; &#39;why&#39;" time="1">
  <failure message="a > b" type="E">text</failure></testcase>
<testcase classname="src/b.test.ts" name="known" time="1"><error message="x"/></testcase>
</testsuite></testsuites>`

describe('the Windows failures nobody has seen before', () => {
  const failed = failedIn(XML) as string[]
  it('reads only the failed tests, by file and name', () => {
    expect(failed).toEqual([`src/a.test.ts > it > says "no" & 'why'`, 'src/b.test.ts > known'])
  })
  it('names the ones not on the list, whatever its line endings', () => {
    expect(newFailures(failed, '# why\r\nsrc/b.test.ts > known\r\n')).toEqual([failed[0]])
    expect(newFailures(failed, failed.join('\n'))).toEqual([])
  })
})
