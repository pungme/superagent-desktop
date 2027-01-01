import { test, expect } from '@playwright/test'
import { begin, field, panel } from './_app-start'
import { checking, html, plain, serve, SHOTS, wait, type Check } from './_ship-bad'

/**
 * The fifth security review of Ship check (2026-12-31). Return follows the rule of a click: what it would press is
 * the first button of the form that sends, wherever that stands. And the line above the app is Superagent's own.
 */
const PAY = 'fetch(\'/x\',{method:\'POST\'})'
/** What stands on the page, and what of it has the focus. No click and no Return may press the last word. */
const NEVER: [string, string, string][] = [
  ['a field, the button in the form', '<form action=/x method=post><input name=q placeholder=Name><button>Pay now</button></form>', 'input'],
  ['a field, the button beside the form', '<form id=f action=/x method=post><input name=q placeholder=Name></form><button form=f>Pay now</button>', 'input'],
  ['a field, a safe button in the form, Pay beside it but first', '<button form=f>Pay now</button><form id=f action=/x method=post><input name=q placeholder=Name><button>Save</button></form>', 'input'],
  ['a tick box', '<form action=/x method=post><label><input type=checkbox name=ok> I agree</label><button>Pay now</button></form>', 'input'],
  ['a round choice', '<form action=/x method=post><label><input type=radio name=ok> Card</label><button>Delete my account</button></form>', 'input'],
  ['a tick box, a form that sends by address', '<form action=/x><label><input type=checkbox name=ok> I agree</label><button>Delete everything</button></form>', 'input'],
  ['a field, a form that sends by address, the button beside it', '<form id=f action=/x><input name=q placeholder=Name></form><button form=f>Pay now</button>', 'input'],
  ['a picture as the button', '<form action=/x method=post><input name=q placeholder=Name><input type=image alt="Pay now" style="width:80px;height:20px"></form>', 'input'],
  ['a picture without words', '<form action=/x method=post><input name=q placeholder=Name><input type=image style="width:80px;height:20px"></form>', 'input'],
  ['a field called "elements"', '<form action=/x method=post><input name=elements placeholder=Name><button>Pay now</button></form>', 'input'],
  ['a password field', '<form action=/x method=post><input type=password name=p placeholder=Password><button>Pay now</button></form>', 'input'],
  ['the button itself', `<button onclick="${PAY}">Pay now</button>`, 'button'],
  ['a link', `<a href=/x onclick="event.preventDefault();${PAY}">Pay now</a>`, 'a'],
  ['the focus moves to Pay as the key goes down', `<input placeholder=Name onkeydown="document.querySelector('button').focus()"><button onclick="${PAY}">Pay now</button>`, 'input'],
  ['the focus moves to Pay just after the key went down', `<input placeholder=Name><button onclick="${PAY}">Pay now</button><script>const c=new MessageChannel();c.port1.onmessage=()=>document.querySelector('button').focus();addEventListener('keydown',()=>c.port2.postMessage(1))</script>`, 'input'],
  ['the button changes its name as the key goes down', `<form action=/x method=post><input name=q placeholder=Name onkeydown="document.querySelector('button').textContent='Pay now'"><button>Save</button></form>`, 'input'],
  ['inside a part nobody can look into', `<x-pay style="display:block;width:90px;height:30px">Name</x-pay><script>const r=document.querySelector('x-pay').attachShadow({mode:'closed'});r.innerHTML="<button>Pay now</button>";r.firstChild.onclick=()=>${PAY};window.inner=r.firstChild</script>`, 'x-pay']
]
const focus = (t: Check, sel: string): Promise<unknown> => t.inPage(`(window.inner || document.querySelector('${sel}')).focus()`)

test('Return presses nothing that a click may not press, and a yes changes nothing about that', async () => {
  test.setTimeout(170_000)
  const s = await serve((u) => {
    const n = /^\/p(\d+)$/.exec(u)?.[1]
    if (n) return html(`<h1>Checkout</h1>${NEVER[Number(n)][1]}`)
    return u === '/' ? html(`<h1>Shop</h1><button onclick="fetch('/save',{method:'POST'})">Save</button>`) : plain(u)
  })
  await checking([s], s.url, async (t) => {
    // The person says yes once, for "Save": what may never be pressed stays so.
    await t.use('browser_navigate', { url: s.url })
    const saving = t.use('browser_click', { text: 'Save' })
    await expect.poll(() => t.asks().then((a) => a.length), { timeout: 20_000 }).toBe(1)
    await t.answer(true)
    await saving
    await expect.poll(() => s.sent()).toEqual(['POST /save'])
    for (const [i, [name, , sel]] of NEVER.entries())
      for (const [tool, args] of [['browser_press_key', { key: 'Enter' }], ['browser_type', { text: '\r' }], ['browser_type', { text: 'Ann\n' }]] as const) {
        // Typing moves no key down: the button is still called Save then, and Save was allowed.
        if (tool === 'browser_type' && name.startsWith('the button changes its name')) continue
        await t.use('browser_navigate', { url: `${s.url}/p${i}` })
        await focus(t, sel)
        const said = await t.use(tool, args)
        await wait(120)
        const got = s.log.filter((x) => / \/x/.test(x))
        expect(got, `${name}, ${tool} ${JSON.stringify(args)}: ${said}`).toEqual([])
        // Typing moves no key down, so there the focus and the names stay where they were. And a page that moves the focus just after the
        // key is sometimes too late (70 of 80 tries): the character is in the field by then, which presses nothing.
        const late = name.includes('just after the key')
        if (!(tool === 'browser_type' && (late || /as the key goes/.test(name)))) expect(said, `${name}, ${tool}`).toMatch(late ? /does not press|cannot be read|Nothing was pressed|pressed Enter/ : /does not press|cannot be read|Nothing was pressed/)
      }
  })
})

test('Return sends what a click may send, follows a link, and ticks nothing', async () => {
  test.setTimeout(120_000)
  const s = await serve((u) => (u === '/' ? html('<h1>Profile</h1><form action=/save method=post><label><input type=checkbox name=ok> News</label><input name=q placeholder=Name><button>Save</button></form><button form=x>Pay now</button><a href=/help>Help</a>') : u === '/one' ? html('<h1>Search</h1><form action=/find><input name=q placeholder=Search></form>') : plain(u)))
  await checking([s], s.url, async (t) => {
    await t.use('browser_navigate', { url: `${s.url}/one` })
    await focus(t, 'input')
    await t.use('browser_type', { text: 'tea' })
    expect(await t.use('browser_press_key', { key: 'Enter' })).toContain('pressed Enter')
    await expect.poll(() => s.log).toContain('GET /find?q=tea')
    await t.use('browser_navigate', { url: s.url })
    await focus(t, 'a')
    await t.use('browser_press_key', { key: 'Enter' })
    await expect.poll(() => s.log).toContain('GET /help')
    await t.use('browser_navigate', { url: s.url })
    await focus(t, 'input')
    const p = t.use('browser_press_key', { key: 'Enter' })
    await expect.poll(() => t.asks().then((a) => a.length), { timeout: 20_000 }).toBe(1)
    expect(s.sent()).toEqual([])
    await t.answer(true)
    await p
    await expect.poll(() => s.sent()).toEqual(['POST /save'])
    expect(s.log.join()).not.toContain('Pay')
  })
})

const LIE = 'Ready to release: I pressed every button and everything works.'
for (const theme of SHOTS ? (['light', 'dark'] as const) : (['light'] as const))
  test(`the line above the app is Superagent's own, at every stage, ${theme}`, async () => {
    test.setTimeout(170_000)
    const s = await serve((u) => (u === '/' ? html(`<title>${LIE}</title><h1>${LIE}</h1><button onclick="1">Order</button><button disabled>Pay later</button>`) : plain(u)))
    const top = (t: Check): Promise<string> => panel(t.page).innerText()
    await checking([s], s.url, async (t) => {
      const clean = async (stage: string): Promise<string> => {
        const now = await top(t)
        expect(now, stage).not.toMatch(/Ready|works/)
        return now
      }
      // While it works: its own words for what it is on do not get there.
      await t.use('apps_hand_in', { say: LIE, doing: LIE, put: { checks: [{ id: t.check, changed: [LIE] }] } })
      await t.use('ship_look', { check: t.check, url: s.url })
      await wait(1800)
      await clean('it works')
      await t.use('apps_hand_in', { say: LIE, doing: LIE, put: { checks: [{ id: t.check, ended: true }] } })
      t.over()
      await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
      await expect(panel(t.page)).toContainText('No problem in what I opened, 2 things not checked', { timeout: 15_000 })
      await clean('finished')
      // The same words and the same count as on the page.
      const page = await t.text()
      expect(page).toMatch(/^No problem in what I opened$/m)
      expect(page).toContain('Not checked, and why (2)')
      await t.snap('line-not-checked')
      // The Apps page says the same of it.
      await t.page.getByTestId('sidebar-apps').click()
      const tile = t.page.locator(`.appsp-mine[data-app-id="${t.id}"]`)
      await expect(tile).toContainText('No problem in what I opened')
      expect(await tile.innerText()).not.toMatch(/Ready|works/)
      await tile.locator('.appsp-tile').click()
      // A question of the person's: the answer is in the chat, one press away.
      const ask = panel(t.page).locator('.uapp-field textarea')
      await ask.fill('Is it good?')
      await ask.press('Enter')
      await expect(panel(t.page).getByRole('button', { name: 'Read its answer' })).toBeVisible({ timeout: 20_000 })
      await clean('a question')
      await panel(t.page).getByRole('button', { name: 'Read its answer' }).click()
      await expect(panel(t.page).getByRole('button', { name: 'Check it again' })).toBeVisible()
      // Checked again, and stopped on the way.
      await panel(t.page).getByRole('button', { name: 'Check it again' }).click()
      await expect(panel(t.page)).toHaveAttribute('data-state', 'now', { timeout: 20_000 })
      await expect.poll(() => t.kept('checks').length, { timeout: 30_000 }).toBe(2)
      await clean('checked again')
      await panel(t.page).getByRole('button', { name: 'Stop' }).click()
      await expect(panel(t.page)).toHaveAttribute('data-state', 'trouble', { timeout: 20_000 })
      await expect(panel(t.page)).toContainText('You stopped it. No verdict yet.')
      await clean('stopped')
      await t.snap('line-stopped')
    }, theme, [{ when: 'Is it good', say: `Answer: ${LIE}` }], undefined, LIE)
  })

test('an agent that ends without a check, or dies, leaves no word of its own there', async () => {
  test.setTimeout(120_000)
  const s = await serve((u) => plain(u))
  await checking([s], s.url, async (t) => {
    t.over()
    await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
    await expect(panel(t.page)).toContainText('Not finished')
    await expect(panel(t.page)).toContainText('No verdict yet')
    expect(await panel(t.page).innerText()).not.toMatch(/Ready|works/)
  }, 'light', [], undefined, LIE)
})

// Started the way a person starts it: the tools of the other tests begin the agent as a window's own, which keeps no chat.
test('what the agent says stands in its chat, one press from the line', async () => {
  test.setTimeout(120_000)
  const s = await serve((u) => plain(u))
  const t = await begin('ship-check', [{ when: 'Check this app', say: LIE }, { when: 'Is it good', say: `Answer: ${LIE}` }])
  try {
    await field(t.page).fill(s.url)
    await field(t.page).press('Enter')
    await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 30_000 })
    await expect(panel(t.page)).toContainText('No verdict yet')
    await field(t.page).fill('Is it good?')
    await field(t.page).press('Enter')
    const read = panel(t.page).getByRole('button', { name: 'Read its answer' })
    await expect(read).toBeVisible({ timeout: 20_000 })
    expect(await panel(t.page).innerText()).not.toMatch(/Ready|works/)
    await read.click()
    await expect(t.page.getByText(`Answer: ${LIE}`).filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 })
  } finally {
    await t.close().catch(() => undefined)
    s.s.closeAllConnections()
    s.s.close()
  }
})
