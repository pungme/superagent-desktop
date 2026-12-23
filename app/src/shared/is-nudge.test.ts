import { expect, it } from 'vitest'
import { decide, freshRun, judgeIdle } from './conductor-keepgoing'
import { stallMessage } from './conductor-stall'
import { finishLineMessage } from './finish-line'
import { continueMessage } from './keep-until-done'
import { failedCheckText } from './ready-check'
import { restartMessage } from './restart-resume'
import { isNudge } from './system-notice'

const keepGoing = (reply: string): string => {
  const d = decide(freshRun(), judgeIdle(reply), { tools: 1, reply })
  if (d.act !== 'nudge') throw new Error(`no nudge for: ${reply}`)
  return d.text
}

it('every "go on" Superagent writes is a nudge', () => {
  for (const text of [
    keepGoing('The first half is written. Want me to continue?'),
    keepGoing('Should the list be sorted by name or by date?'),
    stallMessage('it stalled'),
    stallMessage('', true),
    continueMessage('its last turn ended early', true),
    restartMessage(true),
    restartMessage(false)
  ])
    expect([text.slice(0, 60), isNudge(text)]).toEqual([text.slice(0, 60), true])
})

it('what a Conductor really says is not: it must survive a redirect', () => {
  for (const text of [
    finishLineMessage({ reviewer: false, reason: '3 files' }),
    finishLineMessage({ reviewer: true, reason: '' }),
    failedCheckText('the button is cut off in dark'),
    '[Conductor] Your last turn ended without a status. Reply with one short report.',
    '[Conductor] What you waited for happened: the build is out.',
    '[Conductor] What you were waiting on can no longer happen as you wrote it: x',
    '[Conductor] Still waiting on the build? If it already happened, carry on.',
    '[Conductor] Continue the invoice work on the other branch.',
    '[Superagent] "Login" finished.',
    'Please continue'
  ])
    expect([text.slice(0, 60), isNudge(text)]).toEqual([text.slice(0, 60), false])
})
