// The landing hero's story, as data for the real app (landing-hero-app.mjs) and the iPhone app's demo mode.
// Two made-up projects: "storefront", three developer jobs, then "Home", two everyday ones. All names and numbers are invented.
const me = (id, text) => ({ kind: 'msg', msg: { id, role: 'user', text } })
const main = (id, text) => ({ kind: 'msg', msg: { id, role: 'assistant', text } })
const ask = (o) => '\n\n```ask\n' + JSON.stringify(o) + '\n```'
/** Main hands a job to a new agent: the app draws its own receipt for it. */
const start = (i) => ({ start: i })
const list = (done, words) => ({ pct: Math.round((done / words.length) * 100), source: 'tasks', done, total: words.length,
  items: words.map((text, i) => ({ text, status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending' })) })

export const projects = [
  { name: 'storefront', chats: ['Fix the failing checkout test', 'Dark mode for settings', 'Slow product search'] },
  { name: 'Home', chats: ['November expenses', 'Dinners this week'] }
]

const TEST = ['Reproduce it', 'Find the cause', 'Fix it', 'Run all tests', 'Open a pull request']
const DARK = ['Colours to tokens', 'Settings page', 'System theme', 'Screenshots', 'Preview link']
const SLOW = ['Profile the call', 'Find the query', 'Fix it', 'Measure again']
const choice = { question: 'Add an index, or cache the results?', options: [{ label: 'Add an index', hint: 'One migration' }, { label: 'Cache results', hint: 'Up to 5 min old' }] }
const test = (o) => ({ i: 0, icon: 'bug', branch: 'fix-checkout-test', messages: 6, ...o })
const dark = (o) => ({ i: 1, icon: 'design', branch: 'settings-dark-mode', messages: 9, ...o })
const slow = (o) => ({ i: 2, icon: 'performance', branch: 'faster-search', messages: 7, ...o })
const work = (n, line, words) => ({ state: 'working', latest: line, progress: list(n, words) })
const testDone = test({ state: 'done', summary: '48 of 48 tests pass. Pull request #218 is ready.', files: ['tax.ts', 'tax.test.ts'], progress: list(5, TEST) })
const darkDone = dark({ state: 'done', summary: 'Follows the system. Preview is ready, 5 files changed.', files: ['a', 'b', 'c', 'd', 'e'], progress: list(5, DARK) })
const slowDone = slow({ state: 'done', summary: 'Search went from 1.8 s to 90 ms. Pull request #219 is ready.', files: ['a', 'b'], progress: list(4, SLOW) })

const REC = ['Read 14 receipts', 'Group them', 'Write the report', 'Email Marta'], DIN = ['Plan the week', 'Shopping list', 'Build the page']
const money = (o) => ({ i: 0, icon: 'docs', messages: 4, ...o })
const food = (o) => ({ i: 1, icon: 'feature', messages: 5, ...o })
const moneyDone = money({ state: 'done', summary: '€1,486.40 from 14 receipts. Sent to Marta.', progress: list(4, REC) })
const foodDone = food({ state: 'done', summary: 'Seven dinners and a shopping list.', progress: list(3, DIN) })
export const settled = [[testDone, darkDone, slowDone], [moneyDone, foodDone]]

const t1 = [
  me('a1', 'Three things today: fix the failing checkout test, add dark mode to settings, and find out why product search is slow.'),
  main('a2', 'On it: one agent for each, on its own branch.'), start(0), start(1), start(2),
  main('a3', '**#103** found the slow query: it reads every product. It needs a decision from you.' + ask({ ...choice, agent: 103, question: '#103 Slow product search: ' + choice.question }))
]
const t2 = [...t1, main('a4', 'The checkout test passes again: tax was rounded twice. 48 of 48 tests are green, and pull request **#218** is ready.')]
const t3 = [...t2, me('a5', 'Add an index'), main('a6', 'Passed on to **#103**. It is writing the migration.')]
const t4 = [...t3, main('a7', 'All three are done. Search went from 1.8 s to 90 ms, and dark mode has a preview to look at.')]
const h1 = [
  me('b1', 'Turn these 14 receipts into my expense report and email it to Marta. And plan dinners for the week.'),
  main('b2', 'Started both. I’ll open each one here when it is ready.'), start(0), start(1)
]
const h2 = [...h1, main('b3', 'Your expense report is ready: **€1,486.40**. #101 wants to email it.')]
const h3 = [...h2, main('b4', 'Sent to Marta. Dinners are next.')]
const h4 = [...h3, main('b5', 'Here’s your week, with a shopping list you can tick off.')]
const h5 = [...h4, me('b6', 'No fish on Thursday, please.')]
const h6 = [...h5, main('b7', 'Thursday is mushroom risotto now. The shopping list changed too.')]
const h7 = [...h6, main('b8', 'That’s both done: expenses sent, dinners planned.')]
const mail = money({ state: 'needs-you', summary: 'The report is ready to send.', progress: list(3, REC),
  approval: { requestId: 'r1', toolName: 'mcp__cove-browser__mail_send', preview: 'Send email to marta@example.com\nSubject: November expenses\nAttached: November expenses.pdf', line: 'Wants to send an email to marta@example.com' } })

/** Every step: which project, its agents, its chat so far, the page open beside it. `press`: an answer given in the app after it. */
export const steps = [
  { id: 'jobs', project: 0, talk: t1.slice(0, 5), agents: [test(work(2, 'Tax is rounded twice.', TEST)), dark(work(1, 'Colours to tokens.', DARK)), slow(work(1, 'Profiling the search call.', SLOW))] },
  { id: 'asks', project: 0, talk: t1, agents: [test(work(3, 'Running all 48 tests.', TEST)), dark(work(2, 'Branch settings-dark-mode', DARK)), slow({ state: 'needs-you', summary: 'Reads every product.', progress: list(2, SLOW), ask: choice })] },
  { id: 'tests-pass', project: 0, talk: t2, press: 'Add an index', agents: [testDone, dark(work(3, '3 files changed.', DARK)), slow({ state: 'needs-you', summary: 'Reads every product.', progress: list(2, SLOW), ask: choice })] },
  { id: 'answered', project: 0, talk: t3, agents: [testDone, dark(work(4, 'Publishing a preview link.', DARK)), slow(work(3, 'Writing the migration.', SLOW))] },
  { id: 'all-done', project: 0, talk: t4, agents: [testDone, darkDone, slowDone] },
  { id: 'home', project: 1, talk: h1, agents: [money(work(2, '14 of 14 receipts read.', REC)), food(work(1, 'Writing the shopping list.', DIN))] },
  { id: 'report', project: 1, talk: h2, page: 'report', agents: [mail, food(work(1, 'Writing the shopping list.', DIN))] },
  { id: 'home-sent', project: 1, talk: h3, agents: [moneyDone, food(work(2, 'Building the page.', DIN))] },
  { id: 'dinners', project: 1, talk: h4, page: 'dinners', agents: [moneyDone, foodDone] },
  { id: 'dinners-change', project: 1, talk: h5, page: 'dinners', agents: [moneyDone, food(work(2, 'Swapping Thursday.', DIN))] },
  { id: 'dinners-changed', project: 1, talk: h6, page: 'dinners', agents: [moneyDone, foodDone] },
  { id: 'home-done', project: 1, talk: h7, agents: [moneyDone, foodDone] }
]
