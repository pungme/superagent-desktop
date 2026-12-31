import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inApp, shoot } from './_user-apps'
import { begin, field, HAND, panel, told, type Step } from './_app-start'

/**
 * Giving an app the thing starts its agent: words and Return, a folder, a dropped file, a button. In the
 * hidden test copy, with a stand-in agent that works in steps and really hands in. START_SHOTS=<folder>
 * takes pictures. What these cannot show: a real agent's work.
 */
const SHOTS = process.env.START_SHOTS
const thing = (n: number, o: object = {}): Step => [500, HAND, { say: `${n} read`, doing: `Counting thing ${n + 1}`, put: { things: [{ id: `t${n}`, name: `Thing ${n}`, where: `https://t${n}.example/page`, ...o }] } }]

test('words and Return: started once, shown while it works, the result in the app, then follow-ups', async () => {
  test.setTimeout(150_000)
  const t = await begin('example', [
    { when: 'Count what is here', steps: [[300, 'WebFetch', { url: 'https://www.first.example/a' }], [1500, 'Read', { file_path: '/x/b.md' }], thing(1), thing(2)], last: 1500, say: 'There are two.' },
    { when: 'Count it again', say: 'Still two.' },
    { when: 'Why only two', say: 'The rest is hidden.' },
    { when: 'Fix this', steps: [[300, HAND, { say: 'Fixed', put: { things: [{ id: 't1', fixed: true }] } }]], say: 'Fixed the first.' }
  ])
  const { page, r } = t
  try {
    await expect(field(page)).toBeFocused()
    expect(told(r)).toEqual([])
    // An empty field starts nothing.
    await field(page).press('Enter')
    await field(page).fill('the big folder')
    await field(page).press('Enter')
    const working = page.getByTestId('app-working')
    await expect(working).toContainText('the big folder', { timeout: 20_000 })
    await expect(working).toContainText(/Read(ing)? first.example/, { timeout: 15_000 })
    await expect(working).toContainText('Counting thing 2', { timeout: 15_000 })
    await expect(working).toContainText(/[12] things?/, { timeout: 15_000 })
    // It fills in while it works.
    await expect.poll(() => inApp(t.run.app, t.id, 'document.body.innerText')).toContain('Thing 1')
    await expect(panel(page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
    await expect(panel(page)).toContainText('There are two.')
    await expect(panel(page)).toContainText('2 things')
    expect(told(r)).toHaveLength(1)
    expect(told(r)[0]).toContain('Count what is here:\n\nthe big folder')

    // A button of the app's, and the follow-up box: said as it is.
    await panel(page).getByRole('button', { name: 'Count again' }).click()
    await expect(panel(page)).toContainText('Still two.', { timeout: 20_000 })
    await field(page).fill('Why only two?')
    await field(page).press('Enter')
    await expect(panel(page)).toContainText('The rest is hidden.', { timeout: 20_000 })
    expect(told(r).at(-1)).toBe('Why only two?')

    // What is picked in the page is offered above: its address, and its own button.
    await inApp(t.run.app, t.id, "pick('t1')")
    await expect(page.getByTestId('app-picked')).toContainText('https://t1.example/page')
    await expect(page.getByTestId('app-open-item')).toHaveCount(1)
    await page.getByTestId('app-open-item').getByRole('button', { name: 'Fix this' }).click()
    await expect(panel(page)).toContainText('Fixed the first.', { timeout: 20_000 })
    expect(told(r).at(-1)).toMatch(/^Fix this:\n\nThing 1\n\n.*id t1/)
    await expect.poll(() => inApp(t.run.app, t.id, 'document.body.innerText')).toContain('Thing 1 (fixed)')
    expect(told(r)).toHaveLength(4)
  } finally {
    await t.close()
  }
})

test('a chosen project, folder or dropped file starts it; the page itself cannot', async () => {
  test.setTimeout(150_000)
  const t = await begin('example', [{ when: 'Count', steps: [thing(1)], say: 'Counted.' }, { when: 'PDF', say: 'Saved.' }])
  const { page, r, run } = t
  try {
    await page.getByTestId('app-first').getByRole('button', { name: 'Fill it in by hand' }).click()
    await expect.poll(() => inApp(run.app, t.id, 'document.readyState'), { timeout: 30_000 }).toBe('complete')
    // Everything a page has: its store, its hand-in event, a click and a key of its own making.
    await inApp(run.app, t.id, `{ superagent.data.set('job', { text: 'go' }); superagent.data.set('appJob:${t.id}', 'go'); dispatchEvent(new CustomEvent('sa-files', { cancelable: true, detail: true })); document.body.click(); void 0 }`)
    expect(await inApp(run.app, t.id, 'Object.keys(superagent).join()')).toBe('data,mac')
    await page.waitForTimeout(1500)
    expect(told(r)).toEqual([])

    await run.app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as never
    }, r.pages)
    await panel(page).getByRole('button', { name: 'Choose a project…' }).click()
    await page.getByText('Files or another folder…').click()
    await expect(panel(page)).toContainText('Counted.', { timeout: 20_000 })
    expect(told(r)).toEqual([expect.stringContaining(`Count what is here:\n\n${r.pages}`)])

    // The newest saved file is shown in its folder: at once, no agent. None there: said.
    await run.app.evaluate(({ shell }) => {
      shell.showItemInFolder = (p) => void ((globalThis as { shown?: string }).shown = p)
    })
    const folder = panel(page).getByRole('button', { name: 'Open the folder' })
    await folder.click()
    await expect(panel(page)).toContainText('There is no saved file to show yet')
    await inApp(run.app, t.id, `{ DB.things[0].where = ${JSON.stringify(r.pages)}; save(); void 0 }`)
    await expect(async () => {
      await folder.click()
      expect(await run.app.evaluate(() => (globalThis as { shown?: string }).shown)).toBe(r.pages)
    }).toPass({ timeout: 15_000 })
    expect(told(r)).toHaveLength(1)

    // Where to save is asked before the job is given.
    await panel(page).getByRole('button', { name: 'Save as PDF…' }).click()
    await expect(panel(page)).toContainText('Saved.', { timeout: 20_000 })
    expect(told(r).at(-1)).toContain(`Save the result as a PDF in this folder:\n\n${r.pages}`)

    // Cancelled: nothing.
    await run.app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = (async () => ({ canceled: true, filePaths: [] })) as never
    })
    await panel(page).getByRole('button', { name: 'Save as PDF…' }).click()
    await page.waitForTimeout(800)
    expect(told(r)).toHaveLength(2)

    // A project of the person's, by its name.
    await panel(page).getByRole('button', { name: 'New', exact: true }).click()
    await expect(page.getByTestId('app-pane')).toHaveCount(0)
    await page.getByRole('button', { name: 'Back to what is there' }).click()
    await expect(page.getByTestId('app-pane')).toBeVisible()
    await panel(page).getByRole('button', { name: 'New', exact: true }).click()
    await page.getByRole('group', { name: 'Start with a project' }).getByRole('button').first().click()
    await expect.poll(() => told(r).length, { timeout: 20_000 }).toBe(3)
    expect(told(r).at(-1)).toContain(join(r.tmp, 'proj'))
  } finally {
    await t.close()
  }
})

for (const [end, words, button] of [
  ['limit', 'used up its allowance', 'Use another account…'],
  ['auth', 'signed', 'Sign in']
] as const)
  test(`cannot go on (${end}): said plainly, with one button`, async () => {
    test.setTimeout(120_000)
    const t = await begin('example', [{ when: 'Count', end }])
    try {
      await field(t.page).fill('this')
      await field(t.page).press('Enter')
      await expect(panel(t.page)).toHaveAttribute('data-state', 'trouble', { timeout: 40_000 })
      await expect(panel(t.page).getByRole('alert')).toContainText(words)
      await expect(panel(t.page).getByRole('alert').getByRole('button', { name: button })).toBeVisible()
      await expect(t.page.getByTestId('app-working')).toHaveCount(0)
    } finally {
      await t.close()
    }
  })

test('Bills: its button with nothing written asks for the files, and starts with them', async () => {
  test.setTimeout(90_000)
  const t = await begin('bills', [{ when: 'invoices', steps: [[300, 'Read', { file_path: '/x/a.pdf' }]], say: 'Nothing is due.' }])
  const { page, r, run } = t
  try {
    await run.app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as never
    }, join(r.tmp, 'proj'))
    await page.getByTestId('app-first').getByRole('button', { name: 'Read them' }).click()
    await expect.poll(() => told(r).length, { timeout: 20_000 }).toBe(1)
    expect(told(r)[0]).toContain(join(r.tmp, 'proj'))
  } finally {
    await t.close()
  }
})

for (const [end, words] of [
  ['net', 'could not reach the internet. Trying again by itself'],
  ['die', 'was cut off. Trying again by itself']
] as const)
  test(`cut off (${end}): says that it tries again, and Stop works`, async () => {
    test.setTimeout(120_000)
    const t = await begin('example', [{ when: 'Count', end }])
    try {
      await field(t.page).fill('this')
      await field(t.page).press('Enter')
      const working = t.page.getByTestId('app-working')
      await expect(working).toContainText(words, { timeout: 30_000 })
      await expect(working.locator('.uapp-bar-run')).toHaveCount(0)
      await working.getByRole('button', { name: 'Stop' }).click()
      await expect(panel(t.page)).toContainText('You stopped it.', { timeout: 20_000 })
      const n = told(t.r).length
      await t.page.waitForTimeout(4000)
      expect(told(t.r)).toHaveLength(n)
    } finally {
      await t.close()
    }
  })

test('offline: not started, what was typed stays; then Stop, and start again', async () => {
  test.setTimeout(120_000)
  const t = await begin('example', [{ when: 'Count', steps: [[200, 'WebSearch', { query: 'many things' }]], last: 60_000 }])
  const { page, r, run } = t
  try {
    await run.app.evaluate(({ net }) => {
      const n = net as never as { isOnline: () => boolean; was?: () => boolean }
      n.was = n.isOnline
      n.isOnline = () => false
    })
    await field(page).fill('this')
    await field(page).press('Enter')
    await expect(panel(page).getByRole('alert')).toContainText('No internet connection')
    await expect(field(page)).toHaveValue('this')
    expect(told(r)).toEqual([])
    await run.app.evaluate(({ net }) => {
      const n = net as never as { isOnline: () => boolean; was: () => boolean }
      n.isOnline = n.was
    })
    await panel(page).getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByTestId('app-working')).toContainText('Searched for “many things”', { timeout: 20_000 })
    await page.getByTestId('app-working').getByRole('button', { name: 'Stop' }).click()
    await expect(panel(page)).toContainText('You stopped it.', { timeout: 20_000 })
    await panel(page).getByRole('button', { name: 'Start again' }).click()
    await expect.poll(() => told(r).filter((x) => x.includes('Count what is here')).length, { timeout: 20_000 }).toBe(2)
  } finally {
    await t.close()
  }
})

for (const theme of SHOTS ? (['light', 'dark'] as const) : (['light'] as const))
  test(`Meetings: notes in, then signed out, is not finished, never "not started" (${theme})`, async () => {
    test.setTimeout(90_000)
    const put = { meetings: [{ id: 'm1', title: 'Budget call', notes: 'Tom sends the quote by Friday.' }] }
    const t = await begin('meetings', [{ when: 'Write the recap', steps: [[300, HAND, { say: 'Your notes', put }]], last: 800, end: 'auth' }], undefined, { theme })
    try {
      await field(t.page).fill('Tom sends the quote by Friday.')
      await panel(t.page).getByRole('button', { name: 'Write the recap' }).click()
      await expect(panel(t.page)).toHaveAttribute('data-state', 'trouble', { timeout: 40_000 })
      const waits = t.page.getByTestId('app-open-item')
      await expect(waits).toContainText('Budget call')
      await expect(waits).toContainText('Not finished')
      await expect(panel(t.page)).not.toContainText('Not started')
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true })
        await t.page.waitForTimeout(500)
        await shoot(t.run.app, t.page, t.id, join(SHOTS, `meetings-signed-out-${theme}.png`))
      }
    } finally {
      await t.close()
    }
  })

const Q = 'Which countries should we ship to first?'
const src = (id: string, title: string, side: string, take: string, where: string): Step => [1200, HAND, { say: title, put: { sources: [{ id, topic: '$', title, side, take, where, date: '2026-10-02' }] } }]
for (const theme of SHOTS ? (['light', 'dark'] as const) : (['light'] as const))
  test(`Research: a question and Return, and one typed before that never ran (${theme})`, async () => {
    test.setTimeout(200_000)
    const old = { id: 'old1', question: 'How do small shops handle returns?', answer: '' }
    const t = await begin('research', [], { topics: [old] }, { theme })
    const { page, r, run } = t
    const file = join(r.tmp, 'plan.json')
    if (SHOTS) mkdirSync(SHOTS, { recursive: true })
    const shot = async (name: string): Promise<void> => {
      if (SHOTS) await shoot(run.app, page, t.id, join(SHOTS, `research-${name}-${theme}.png`))
    }
    try {
      // Never ran: a button, and nothing that looks like loading.
      const waits = page.getByTestId('app-open-item')
      await expect(waits).toContainText(old.question)
      await expect(waits).toContainText('Not started yet')
      expect(await inApp(run.app, t.id, 'document.querySelectorAll(".search i").length')).toBe(0)
      await shot('0-typed-before')

      writeFileSync(file, JSON.stringify([{ when: 'Look into this question', steps: [[2500, 'WebSearch', { query: 'shipping costs small shops Europe' }]], last: 5000, end: 'limit' }]))
      await waits.getByRole('button', { name: 'Look into it' }).click()
      await expect(page.getByTestId('app-working')).toContainText(old.question, { timeout: 20_000 })
      await expect.poll(() => told(r).at(-1) ?? '', { timeout: 20_000 }).toContain(`${old.question}\n\n(It is on your page already, with the id old1.)`)
      await expect(panel(page)).toHaveAttribute('data-state', 'trouble', { timeout: 30_000 })
      await shot('4-failed')

      // The page has the question at once; its id is only known then.
      writeFileSync(file, JSON.stringify([{ when: 'Look into this question', steps: [[60_000, 'Read', {}]] }]))
      await field(page).fill(Q)
      const before = told(r).length
      await field(page).press('Enter')
      await expect.poll(() => told(r).length, { timeout: 20_000 }).toBe(before + 1)
      const topic = /with the id (q-[0-9a-f]+)/.exec(told(r).at(-1)!)![1]
      await expect.poll(() => inApp(run.app, t.id, 'document.querySelector("h1").textContent'), { timeout: 15_000 }).toBe(Q)
      await expect(page.getByTestId('app-working')).toBeVisible()
      await shot('1-just-after-return')
      await page.getByTestId('app-working').getByRole('button', { name: 'Stop' }).click()
      await expect(panel(page)).toContainText('You stopped it.', { timeout: 20_000 })

      const steps: Step[] = [
        [300, 'WebFetch', { url: 'https://www.post.example/prices' }],
        src('s1', 'Parcel prices 2026', 'for', 'Austria and the Netherlands cost under €9 a parcel.', 'https://post.example/prices'),
        src('s2', 'What buyers return', 'against', 'One in four Dutch orders comes back, twice the German rate.', 'https://returns.example/2026'),
        [400, 'WebFetch', { url: 'https://www.customs.example/rules' }],
        [6000, HAND, { say: 'The answer', put: { sources: [{ id: 's3', topic: '$', title: 'Customs rules', side: 'for', take: 'No customs inside the EU.', where: 'https://customs.example/rules' }], topics: [{ id: '$', answer: 'Start with Austria: parcels are cheap [s1] and there is no customs work [s3].\n\nThe Netherlands is the next one, but plan for returns [s2]. What a return costs you is not known.' }] } }]
      ]
      writeFileSync(file, JSON.stringify([{ when: 'Look into this question', steps, last: 500, say: 'Start with Austria; the Netherlands sends more back.' }]).replaceAll('"$"', JSON.stringify(topic)))
      await panel(page).getByRole('button', { name: 'Start again' }).click()
      const working = page.getByTestId('app-working')
      await expect(working).toContainText('2 sources', { timeout: 30_000 })
      await expect(working).toContainText(/Read(ing)? customs.example/, { timeout: 15_000 })
      expect(String(await inApp(run.app, t.id, 'document.body.innerText'))).toContain('What buyers return')
      await shot('2-half-way')
      await expect(panel(page)).toHaveAttribute('data-state', 'last', { timeout: 30_000 })
      await expect(panel(page)).toContainText('Start with Austria')
      await expect.poll(() => inApp(run.app, t.id, 'document.body.innerText')).toContain('plan for returns')
      expect(await inApp(run.app, t.id, 'DB.topics.length')).toBe(2)
      await shot('3-finished')
    } finally {
      await t.close()
    }
  })
