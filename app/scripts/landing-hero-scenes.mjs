// The landing hero's story, as data for the real app (landing-hero-app.mjs) and the iPhone app's demo mode.
// Five use cases, one slide each. "storefront": three developer jobs with a Conductor. Then normal chats without one: an expense
// report, a feature built and tried in the simulator, a hotel for a weekend, and three chats side by side on launch day.
// All names and numbers are invented.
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

/** A picture in a reply: `name` is one of the pictures landing-hero-pictures.mjs makes (docs/shots/hero-pic-*). */
const pic = (alt, name) => `\n\n![${alt}](pic:${name})`
/** What a chat said a moment before its story starts, so no window and no phone opens on an empty page. */
const t1 = [
  me('a00', 'Anything broken this morning?'), main('a000', 'One thing: a checkout test fails since Monday. Orders still go through.'),
  me('a0', 'Did the new checkout go out?'), main('a01', 'Yes, last night at 18:20. **214 orders** since then, and none of them failed.'),
  me('a1', 'Three things today: fix the failing checkout test, add dark mode to settings, and find out why product search is slow.'),
  main('a2', 'On it: one agent for each, on its own branch.'), start(0), start(1), start(2),
  main('a3', '**#103** found the slow query: it reads every product. It needs a decision from you.' + ask({ ...choice, agent: 103, question: '#103 Slow product search: ' + choice.question }))
]
const t2 = [...t1, main('a4', 'The checkout test passes again: tax was rounded twice. 48 of 48 tests are green, and pull request **#218** is ready.')]
const t3 = [...t2, me('a5', 'Add an index'), main('a6', 'Passed on to **#103**. It is writing the migration.')]
const t4 = [...t3, main('a7', 'All three are done. Search went from 1.8 s to 90 ms, and dark mode has a preview to look at:' + pic('Settings in dark', 'settings'))]

/** The everyday chat, as the agent's own turn (landing-hero-app.mjs plays it into the real app). */
export const everyday = {
  space: 'Personal', project: 'Home', title: 'November expenses', chats: ['Trip to Lisbon', 'Letter to the landlord', 'Birthday list'],
  before: ['What is still open this week?', 'Three things:\n\n- the invoice for the Lisbon order\n- your November expenses\n- a birthday present for Ida', 'Did the invoice for the Lisbon order go out?', 'Yes, on Monday. It was paid yesterday: **€2,140.00**.'],
  asks: 'Turn these 14 receipts into my expense report and email it to Marta.',
  first: 'I’ll read them first, then group them by trip:\n\n- Porto, 3 to 5 November\n- Madrid, 12 and 13 November\n- Faro, 24 and 25 November',
  ready: 'Your expense report is ready: **€1,486.40** from 14 receipts, over three trips.' + pic('November expenses', 'report'),
  sent: 'Sent to Marta, with the report attached.',
  mail: { to: 'marta@example.com', subject: 'November expenses' },
  preview: 'Send email to marta@example.com\nSubject: November expenses\nAttached: November expenses.pdf'
}
/** Every step: which project, its agents, its chat so far, the page open beside it. `press`: an answer given in the app after it. */
export const steps = [
  { id: 'jobs', project: 0, talk: t1.slice(0, 9), agents: [test(work(2, 'Tax is rounded twice.', TEST)), dark(work(1, 'Colours to tokens.', DARK)), slow(work(1, 'Profiling the search call.', SLOW))] },
  { id: 'asks', project: 0, talk: t1, agents: [test(work(3, 'Running all 48 tests.', TEST)), dark(work(2, 'Branch settings-dark-mode', DARK)), slow({ state: 'needs-you', summary: 'Reads every product.', progress: list(2, SLOW), ask: choice })] },
  { id: 'tests-pass', project: 0, talk: t2, press: 'Add an index', agents: [testDone, dark(work(3, '3 files changed.', DARK)), slow({ state: 'needs-you', summary: 'Reads every product.', progress: list(2, SLOW), ask: choice })] },
  { id: 'answered', project: 0, talk: t3, agents: [testDone, dark(work(4, 'Publishing a preview link.', DARK)), slow(work(3, 'Writing the migration.', SLOW))] },
  { id: 'all-done', project: 0, talk: t4, agents: [testDone, darkDone, slowDone] }
  // 'receipts', 'send-ask' and 'sent' follow, then the chats below: all played by landing-hero-capture.mjs
]

// The three slides after that. `pane`: what stands beside the chat, drawn in landing-hero-pages.mjs (the app shows a native view there).
// `turns`: per step, what the agent does ([tool, input]) and says; a turn's `press` is the answer picked in the app before it.
const cove = (n) => 'mcp__cove-browser__' + n
export const chats = [
  { key: 'building', space: 'Studio', project: 'courier-app', title: 'Photo at the door', others: ['Offline stops', 'Faster map'], pane: 'sim',
    before: ['How is the new route list doing?', 'It went out on Monday:\n\n- 38 couriers use it\n- 11 minutes saved per tour\n- no crashes so far', 'Can couriers still work without signal?', 'Yes. The stops stay on the phone, and every change is sent later.'],
    asks: 'When nobody opens, let the courier take a photo of the parcel at the door.',
    turns: [
      { id: 'build-work', page: 'stop', does: [['Read', { file_path: '/courier-app/StopView.swift' }], ['Write', { file_path: '/courier-app/DoorPhoto.swift', content: 'x' }], ['Edit', { file_path: '/courier-app/StopView.swift', old_string: 'a', new_string: 'b' }]], says: 'I’m building it:\n\n- “Leave at the door” opens the camera\n- the photo is saved with the stop\n- it also works without signal', then: [cove('sim_install_and_launch'), {}] },
      { id: 'build-asks', page: 'camera', does: [[cove('sim_tap'), { x: 200, y: 640 }]], says: 'It runs. This is the new camera step:' + pic('The camera step', 'camera') + ask({ question: 'Who should get the photo?', options: [{ label: 'The customer, right away', hint: 'With the delivery message' }, { label: 'Only our office', hint: 'Kept with the stop' }] }) },
      { id: 'build-done', page: 'delivered', press: 'The customer, right away', does: [['Edit', { file_path: '/courier-app/DoorPhoto.swift', old_string: 'a', new_string: 'b' }], ['Bash', { command: 'xcodebuild test' }], [cove('sim_tap'), { x: 200, y: 760 }]], says: 'Done. I tried it once from start to end:\n\n- the photo goes to Mara with the message\n- without signal it is sent later\n- all 31 tests pass' + pic('Delivered, with the photo', 'delivered') }
    ] },
  { key: 'trip', space: 'Personal', project: 'Trips', title: 'Weekend in Vienna', others: [], pane: 'browser', tab: 'Hotels in Vienna', address: 'staymori.example',
    before: ['What is the weather like in Vienna in June?', 'Mostly warm and dry:\n\n- around 25 degrees by day\n- mild evenings, good for sitting outside\n- a short storm now and then', 'Does the night train to Vienna still run in June?', 'Yes, every night. It leaves at 20:10 and arrives at 7:55.'],
    asks: 'Then find a quiet hotel, 12 to 14 June, under €140 a night with breakfast.',
    turns: [
      { id: 'trip-look', page: 'hotels', does: [[cove('browser_navigate'), { url: 'https://staymori.example' }], [cove('browser_type'), { text: 'Vienna' }]], says: 'I’ll look near the centre but away from the big streets, and check three things:\n\n- the price with breakfast\n- how quiet the rooms are\n- until when you can cancel', then: [cove('browser_read_page'), {}] },
      { id: 'trip-asks', page: 'picked', says: 'Three fit. The quietest is Hotel Amselhof, every room faces this courtyard:' + pic('Hotel Amselhof', 'hotel') + ask({ question: 'Which one should I fill in?', options: [{ label: 'Hotel Amselhof', hint: '€118, on a courtyard' }, { label: 'Pension Lindgrün', hint: '€96, 10 minutes by tram' }, { label: 'Haus Morgenrot', hint: '€134, beside the park' }] }) },
      { id: 'trip-ready', page: 'booking', press: 'Hotel Amselhof', does: [[cove('browser_click'), { text: 'Reserve' }], [cove('browser_type'), { text: 'Sam Rivera' }]], says: 'It’s filled in: two nights, **€236**, free to cancel until 10 June. I stopped before paying, that press is yours.' }
    ] },
  { key: 'launch', space: 'Tideline', project: 'tideline', split: true, others: [], phone: 2,
    chats: [
      { title: 'Notes', before: ['Is everything ready for today?', 'The build is. The release notes are still missing.', 'Which version goes out today?', '**3.2**. The build passed at 8:55.'], asks: 'Write the release notes from what changed.' },
      { title: 'Reviews', before: ['Any new reviews since Monday?', 'Yes, 12. Nobody has answered them yet.', 'How is our rating this month?', '**4.7**, up from 4.5, with 86 new ratings.'], asks: 'Draft an answer to each of this week’s reviews.' },
      { title: 'Email', before: ['When did we last write to our readers?', 'On 4 December, about version 3.1:\n\n- one picture\n- 210 words\n- sent on a Thursday at 9:00', 'How many people opened the last one?', '**1,920 of 3,100**. That is your best so far.'], asks: 'Then write Thursday’s email to our readers about 3.2.' }
    ],
    turns: [
      { id: 'launch-start', in: [
        { does: [['Bash', { command: 'git log v3.1..HEAD' }]], says: '41 changes since 3.1. I’ll keep the four that people will notice, and say what each one is good for.', then: ['Read', { file_path: '/tideline/CHANGELOG.md' }] },
        { does: [['Read', { file_path: '/tideline/reviews.csv' }]], says: '12 reviews this week, 9 of them happy. I’ll answer the other three first.', then: ['Write', { file_path: '/tideline/answers.md', content: 'x' }] },
        { does: [['Read', { file_path: '/tideline/last-email.md' }]], says: 'I’ll keep what worked last time:\n\n- one picture at the top\n- under 200 words\n- one link at the end', then: ['Write', { file_path: '/tideline/email.md', content: 'x' }] }
      ] },
      { id: 'launch-asks', in: [
        { says: '**New in 3.2**\n\n**Works offline.** Everything you wrote is there, on a plane or in a tunnel.\n\n**Search inside photos.** Find the whiteboard by the words on it.\n\n**Opens twice as fast.** Also with 10,000 notes.\n\n**Better on iPad.** Three fixes for the keyboard.' },
        { says: 'The first two:\n\n> Please add offline! I fly a lot.\n\nIt’s here: 3.2 works without a connection. Safe travels!\n\n> It loses my place when I scroll.\n\nSorry about that. It is fixed in 3.2, out today. Your notes now open where you left them.', then: ['Edit', { file_path: '/tideline/answers.md', old_string: 'a', new_string: 'b' }] },
        { says: 'Here it is, 180 words, with a picture at the top:' + pic('Thursday’s email', 'email') + ask({ question: 'Which subject line?', options: [{ label: 'Tideline works offline', hint: 'Says it plainly' }, { label: 'Your notes, even on a plane', hint: 'More playful' }] }) }
      ] },
      { id: 'launch-done', press: 'Your notes, even on a plane', in: [
        null,
        { says: 'All 12 answers are drafted. Two people ask for a refund: I left those to you.' },
        { does: [['Edit', { file_path: '/tideline/email.md', old_string: 'a', new_string: 'b' }]], says: 'Done. It’s ready for Thursday at 9:00, with that subject line.' }
      ] }
    ] }
]
