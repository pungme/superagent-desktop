// The landing hero's story, as data for the real app (landing-hero-app.mjs) and the iPhone app's demo mode.
// First "storefront", three developer jobs with a Conductor. Then an everyday person's own workspace: one normal chat that makes an
// expense report and asks once before it sends it, no Conductor. All names and numbers are invented.
const me = (id, text) => ({ kind: 'msg', msg: { id, role: 'user', text } })
const main = (id, text) => ({ kind: 'msg', msg: { id, role: 'assistant', text } })
const ask = (o) => '\n\n```ask\n' + JSON.stringify(o) + '\n```'
/** Main hands a job to a new agent: the app draws its own receipt for it. */
const start = (i) => ({ start: i })
const list = (done, words) => ({ pct: Math.round((done / words.length) * 100), source: 'tasks', done, total: words.length,
  items: words.map((text, i) => ({ text, status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending' })) })

export const projects = [
  { name: 'storefront', chats: ['Fix the failing checkout test', 'Dark mode for settings', 'Slow product search'] },
  { name: 'mobile-app', chats: ['Offline orders', 'Push notifications'] }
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

// The second Conductor in the sidebar while the first one plays.
const other = [{ i: 0, icon: 'feature', branch: 'offline-orders', messages: 5, ...work(2, 'Saving orders locally.', DARK) }, { i: 1, icon: 'feature', branch: 'push', messages: 4, ...work(1, 'Asking for permission.', SLOW) }]
export const settled = [[testDone, darkDone, slowDone], other]

const t1 = [
  me('a1', 'Three things today: fix the failing checkout test, add dark mode to settings, and find out why product search is slow.'),
  main('a2', 'On it: one agent for each, on its own branch.'), start(0), start(1), start(2),
  main('a3', '**#103** found the slow query: it reads every product. It needs a decision from you.' + ask({ ...choice, agent: 103, question: '#103 Slow product search: ' + choice.question }))
]
const t2 = [...t1, main('a4', 'The checkout test passes again: tax was rounded twice. 48 of 48 tests are green, and pull request **#218** is ready.')]
const t3 = [...t2, me('a5', 'Add an index'), main('a6', 'Passed on to **#103**. It is writing the migration.')]
const t4 = [...t3, main('a7', 'All three are done. Search went from 1.8 s to 90 ms, and dark mode has a preview to look at.')]

/** The everyday chat, as the agent's own turn (landing-hero-app.mjs plays it into the real app). */
export const everyday = {
  space: 'Personal', project: 'Home', title: 'November expenses', chats: ['Trip to Lisbon', 'Letter to the landlord', 'Birthday list'],
  asks: 'Turn these 14 receipts into my expense report and email it to Marta.',
  first: 'I’ll read them first, then group them by trip.',
  ready: 'Your expense report is ready: **€1,486.40** from 14 receipts, over three trips.',
  sent: 'Sent to Marta, with the report attached.',
  mail: { to: 'marta@example.com', subject: 'November expenses' },
  preview: 'Send email to marta@example.com\nSubject: November expenses\nAttached: November expenses.pdf'
}
/** Every step: which project, its agents, its chat so far, the page open beside it. `press`: an answer given in the app after it. */
export const steps = [
  { id: 'jobs', project: 0, talk: t1.slice(0, 5), agents: [test(work(2, 'Tax is rounded twice.', TEST)), dark(work(1, 'Colours to tokens.', DARK)), slow(work(1, 'Profiling the search call.', SLOW))] },
  { id: 'asks', project: 0, talk: t1, agents: [test(work(3, 'Running all 48 tests.', TEST)), dark(work(2, 'Branch settings-dark-mode', DARK)), slow({ state: 'needs-you', summary: 'Reads every product.', progress: list(2, SLOW), ask: choice })] },
  { id: 'tests-pass', project: 0, talk: t2, press: 'Add an index', agents: [testDone, dark(work(3, '3 files changed.', DARK)), slow({ state: 'needs-you', summary: 'Reads every product.', progress: list(2, SLOW), ask: choice })] },
  { id: 'answered', project: 0, talk: t3, agents: [testDone, dark(work(4, 'Publishing a preview link.', DARK)), slow(work(3, 'Writing the migration.', SLOW))] },
  { id: 'all-done', project: 0, talk: t4, agents: [testDone, darkDone, slowDone] }
  // 'receipts', 'send-ask' and 'sent' follow: the everyday chat, played by landing-hero-capture.mjs
]
