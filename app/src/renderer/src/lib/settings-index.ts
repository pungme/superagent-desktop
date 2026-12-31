/**
 * Every setting, once: its name, its words, its icon and where it is. The rows on the Settings pages
 * take their title and icon from here (components/SettingRow.tsx) and the search reads the same list,
 * so the two cannot drift; settings-index.test.ts fails when a row or an entry stands alone.
 *
 * Only fixed words belong here, never a live value (a login's name, a project, an account): the
 * search's results are drawn outside the pages that are sealed from agents.
 */

export type SettingsSection =
  | 'general'
  | 'agents'
  | 'statistics'
  | 'conductor'
  | 'skills'
  | 'connections'
  | 'logins'
  | 'cloud'
  | 'phone'
  | 'keyboard'
  | 'advanced'
  | 'about'

/** A place to open Settings at: a page, and on it a setting. */
export interface SettingsTarget {
  section: SettingsSection
  setting?: SettingId
}

/** Each page: its name in the list, the line under its heading, and other words for it. `aka` are other
 *  names of the page itself: searched like its name, so the page stays above its rows. */
export const SECTIONS: {
  id: SettingsSection
  label: string
  blurb: string
  keywords: string
  aka?: string
}[] = [
  {
    id: 'general',
    label: 'General',
    blurb:
      'How Superagent looks, where links open, when it tells you things, and Superagent Control in the menu bar.',
    keywords: 'preferences options look power'
  },
  {
    id: 'agents',
    label: 'Agents',
    blurb: 'The coding agents on this Mac, their accounts, and how new chats start.',
    keywords: 'accounts sign in login provider limits models'
  },
  {
    id: 'statistics',
    label: 'Statistics',
    blurb: 'How much you and your agents have done, and what it used. All counted on this Mac.',
    aka: 'analytics usage stats dashboard insights metrics',
    keywords:
      'stats usage tokens cost spend dashboard activity turns streak projects limits plan history finished'
  },
  {
    id: 'conductor',
    label: 'Conductor',
    blurb:
      "Each project's Conductor runs its agents and follows your rules. You can also tell it a rule in chat.",
    keywords: 'rules cleanup finished agents done projects'
  },
  {
    id: 'skills',
    label: 'Skills',
    blurb: 'What your agents know how to do, for this project and everywhere.',
    keywords: 'skill install plugins abilities commands'
  },
  {
    id: 'connections',
    label: 'Connections',
    blurb: 'The apps your agents can reach.',
    keywords: 'integrations connectors apps services'
  },
  {
    id: 'logins',
    label: 'Logins',
    blurb: 'Sign-ins your agents can use without ever seeing the password.',
    keywords: 'passwords credentials sign in keychain secrets'
  },
  {
    id: 'cloud',
    label: 'Cloud',
    blurb: 'Run an agent on your own server, so it keeps going when this Mac sleeps.',
    keywords: 'server ssh vps hetzner remote environment tmux linux host'
  },
  {
    id: 'phone',
    label: 'Phone',
    blurb: 'Follow this Mac from your iPhone.',
    keywords: 'iphone ios companion mobile app'
  },
  {
    id: 'keyboard',
    label: 'Keyboard',
    blurb: 'Shortcuts, and dictation.',
    keywords: 'shortcuts hotkeys keys dictation voice'
  },
  {
    id: 'advanced',
    label: 'Advanced',
    blurb: 'Disk, memory, busy-Mac limits, simulators, developer tools, and starting over.',
    keywords: 'storage performance system'
  },
  {
    id: 'about',
    label: 'About',
    blurb: 'This version, and updates.',
    keywords: 'version release info'
  }
]

export type SettingIconName =
  | 'accessibility'
  | 'agents'
  | 'app-icon'
  | 'archive'
  | 'ban'
  | 'bars'
  | 'battery'
  | 'bell'
  | 'book'
  | 'bubble'
  | 'check'
  | 'clock'
  | 'cloud'
  | 'code'
  | 'conductor'
  | 'contrast'
  | 'cursor'
  | 'database'
  | 'drop'
  | 'eye'
  | 'eye-off'
  | 'file'
  | 'flask'
  | 'folder'
  | 'forward'
  | 'gauge'
  | 'globe'
  | 'grid'
  | 'help'
  | 'history'
  | 'hourglass'
  | 'info'
  | 'key'
  | 'keyboard'
  | 'keycap'
  | 'laptop'
  | 'layers'
  | 'mail'
  | 'menubar'
  | 'mic'
  | 'moon'
  | 'mouse'
  | 'open'
  | 'order'
  | 'pause'
  | 'pen'
  | 'phone'
  | 'pip'
  | 'plus'
  | 'pulse'
  | 'refresh'
  | 'repeat'
  | 'screen'
  | 'send'
  | 'server'
  | 'shield'
  | 'shield-check'
  | 'sidebar'
  | 'signal'
  | 'speaker'
  | 'star'
  | 'steps'
  | 'sun'
  | 'target'
  | 'terminal'
  | 'trash'
  | 'undo'
  | 'wand'
  | 'wifi'
  | 'window-off'

interface Def {
  section: SettingsSection
  /** The small label above it on its page ('' when it stands above every group). */
  group: string
  title: string
  /** The line under the title. A row whose line changes with its state passes its own to the page. */
  desc: string
  /** Other words a person may look for it with. */
  words: string
  /** The name it had before: found as well as the title is. */
  aka?: string
  icon: SettingIconName
  /** Not there on every Mac: 'control' only while Superagent Control is offered (beta), 'mac' only on
   *  a Mac, 'lid' only on a Mac with a lid. Left out of the search where it does not exist. */
  only?: 'control' | 'control-mac' | 'lid'
  /**
   * Drawn only in some states. The search then lands on the row that brings it back (`at`, a plain
   * row), or at the top of the page, with this said there instead of a dead end.
   */
  absent?: { at?: string; say: string }
}

const MAC_USE = {
  at: 'control.mac',
  say: 'shows here once Superagent Control may use this Mac.'
} as const
const IN_MENU_BAR = {
  at: 'control.menubar',
  say: 'shows here once Superagent Control is in the menu bar.'
} as const
const NEEDS_CONDUCTOR = { say: 'shows here once a project has a Conductor.' } as const
const NEEDS_PROJECT = { say: 'shows here once a project is open.' } as const

const def = <T extends Record<string, Def>>(d: T): T => d

/** In the order the pages draw them. */
export const SETTINGS = def({
  // ---- General
  'look.appearance': {
    section: 'general',
    group: 'Look',
    title: 'Appearance',
    desc: 'Light, dark, or match your system.',
    words: 'theme dark mode light mode night auto colours colors',
    icon: 'contrast'
  },
  'look.app-icon': {
    section: 'general',
    group: 'Look',
    title: 'App icon',
    desc: 'Recolour the Dock icon, or use your own picture.',
    words: 'logo image photo recolor color colour customise customize',
    icon: 'app-icon'
  },
  'look.accent': {
    section: 'general',
    group: 'Look',
    title: 'Accent',
    desc: 'The colour on your messages, and on whatever is selected.',
    words: 'color tint highlight theme bubble',
    icon: 'drop'
  },
  'browser.links': {
    section: 'general',
    group: 'Browser',
    title: 'Open links in',
    desc: 'Links in chats and reports. ⌘-click opens one in your default browser.',
    words: 'url web safari chrome brave edge default system external',
    icon: 'open'
  },
  'browser.agents': {
    section: 'general',
    group: 'Browser',
    title: 'Agents use',
    desc: 'The browser a new chat works in: the Superagent browser, or your own Brave, Chrome or Edge.',
    words: 'web my browser signed in pane',
    icon: 'globe'
  },
  'favorites.add': {
    section: 'general',
    group: 'Favorites',
    title: 'Add the chats you work in',
    desc: 'Each morning, chats you wrote in the day before are added to Favorites.',
    words: 'favourites star starred sidebar automatic pin',
    icon: 'star'
  },
  'favorites.remove': {
    section: 'general',
    group: 'Favorites',
    title: 'Remove added chats',
    desc: 'After how many untouched days an added chat leaves Favorites. Starred chats stay.',
    words: 'favourites star sidebar expire keep days unused',
    icon: 'clock'
  },
  'notify.done': {
    section: 'general',
    group: 'Notifications',
    title: 'Agent finished',
    desc: "A banner when an agent finishes while you're in another app.",
    words: 'notification notify alert banner done complete',
    icon: 'check'
  },
  'notify.needs-you': {
    section: 'general',
    group: 'Notifications',
    title: 'Agent needs you',
    desc: 'A banner when an agent is waiting for your answer.',
    words: 'notification notify alert banner question permission waiting',
    icon: 'bell'
  },
  'control.mac': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Let Superagent Control use this Mac',
    desc: 'It can see your screen and work the mouse and keyboard in any app. Each conversation asks you first.',
    words: 'computer use screen mouse keyboard permission automation dot',
    icon: 'cursor',
    only: 'control'
  },
  'control.screen': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Screen Recording',
    desc: 'So it can see the screen.',
    words: 'macos permission privacy grant screenshot computer use',
    icon: 'screen',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.accessibility': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Accessibility',
    desc: 'So it can move the pointer and type.',
    words: 'macos permission privacy grant computer use',
    icon: 'accessibility',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.check': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Check it works',
    desc: 'One screenshot, and a question to macOS. Nothing is clicked or typed.',
    words: 'test try computer use diagnose',
    icon: 'pulse',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.menubar': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Show Superagent Control in the menu bar',
    desc: "Superagent's icon in your menu bar. Click to ask or hand over a job; hold to talk.",
    words: 'dot tray status icon hide',
    icon: 'menubar',
    only: 'control'
  },
  'control.float': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Also float on screen',
    desc: 'A small tile in a screen corner, over every app.',
    words: 'dot floating overlay always on top',
    icon: 'pip',
    only: 'control',
    absent: IN_MENU_BAR
  },
  'control.speak': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Speak answers aloud',
    desc: 'When you spoke the request, the answer is read aloud. Typed requests get silent answers.',
    words: 'voice sound mute talk spoken read out',
    icon: 'speaker',
    only: 'control',
    absent: IN_MENU_BAR
  },
  'control.dictate': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Dictate anywhere',
    desc: 'Press a shortcut in any app and speak. Your words are shaped for where you are writing and typed there.',
    words: 'dictation voice typing speech microphone transcribe',
    icon: 'mic',
    only: 'control'
  },
  'control.panel-key': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Open the menu-bar panel',
    desc: 'From any app: opens the panel, and closes it again.',
    words: 'shortcut hotkey keyboard dot',
    icon: 'keycap',
    only: 'control',
    absent: IN_MENU_BAR
  },
  'control.talk-key': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Talk to Superagent Control',
    desc: 'From any app: press once and speak, press again to send.',
    words: 'shortcut hotkey keyboard voice microphone dot',
    icon: 'bubble',
    only: 'control',
    absent: IN_MENU_BAR
  },
  'control.ring': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Show where it is about to act',
    desc: 'A ring shows where an agent is about to click, a moment before it does.',
    words: 'computer use highlight pointer circle',
    icon: 'target',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.cursor-speed': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Cursor speed',
    desc: 'How fast the pointer moves.',
    words: 'computer use mouse slow fast',
    icon: 'gauge',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.overlay-colour': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Colour of what it draws on your screen',
    desc: 'Circles, arrows and notes an agent draws to show you something.',
    words: 'computer use color overlay annotation blue green orange pink',
    icon: 'pen',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.glance': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Let Superagent Control see the screen when you ask',
    desc: 'A question typed in the panel carries one picture of your screen as you asked. Looking only.',
    words: 'computer use screenshot privacy',
    icon: 'eye',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.ask-apps': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Ask before the first time in each app',
    desc: 'Asks the first time a conversation works in an app. Password managers and the lock screen stay out either way.',
    words: 'computer use permission approve allow',
    icon: 'grid',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.pause': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Pause before it sends',
    desc: 'A countdown before Send, Post, Submit or quitting an app. Deleting, payments and logins always wait for your yes.',
    words: 'computer use seconds delay review timer',
    icon: 'pause',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.take-over': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Take over by moving the mouse, pressing a key, or Esc twice',
    desc: 'Moving the mouse or pressing a key halts the agent. Needs Input Monitoring.',
    words: 'computer use stop halt interrupt escape permission',
    icon: 'mouse',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.always-ask': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Always ask before it sends',
    desc: 'Send, Post, Submit and quit wait for your yes instead of a countdown.',
    words: 'computer use confirm approve permission',
    icon: 'send',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.steps': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Ask before each step',
    desc: 'Every click and keystroke is put to you first. Slower, nothing unseen.',
    words: 'computer use confirm approve permission',
    icon: 'steps',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.focused': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Show it only the apps you allowed',
    desc: "Everything but allowed apps is greyed out in an agent's screenshots.",
    words: 'computer use privacy hide',
    icon: 'eye-off',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.keep-out': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Apps it stays out of',
    desc: 'Never password managers, password prompts or the lock screen. Add any app to leave alone.',
    words: 'computer use block deny exclude forbid private',
    icon: 'ban',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.rules': {
    section: 'general',
    group: 'Superagent Control',
    title: 'Apps with a standing answer',
    desc: 'Always: works there without asking. Look only: sees the app, never clicks or types. Click a name to switch.',
    words: 'computer use allow permission always',
    icon: 'shield-check',
    only: 'control-mac',
    absent: MAC_USE
  },
  'control.log': {
    section: 'general',
    group: 'Superagent Control',
    title: 'What it has done',
    desc: 'Every look and action on this Mac, with when and which conversation. What it typed is not kept.',
    words: 'computer use log history activity audit',
    icon: 'history',
    only: 'control-mac',
    absent: MAC_USE
  },
  'power.lid': {
    section: 'general',
    group: 'Power',
    title: 'Keep working with the lid closed',
    desc: 'Agents carry on with the lid closed. macOS asks for your password once.',
    words: 'sleep awake clamshell caffeinate shut laptop macbook prevent energy',
    icon: 'laptop',
    only: 'lid'
  },
  'power.battery': {
    section: 'general',
    group: 'Power',
    title: 'Let it sleep when the battery is low',
    desc: 'On battery, under this level a closed Mac sleeps and you are told.',
    words: 'power lid percent charge energy',
    icon: 'battery',
    only: 'lid',
    absent: { at: 'power.lid', say: 'shows here once this is on.' }
  },

  // ---- Agents
  'agents.claude': {
    section: 'agents',
    group: '',
    title: 'Claude Code',
    desc: 'Install it, sign in, and add the accounts it can run on.',
    words: 'anthropic claude account add sign in log out login token api key subscription limit',
    icon: 'agents'
  },
  'agents.codex': {
    section: 'agents',
    group: '',
    title: 'Codex',
    desc: 'Install it, sign in, and add the accounts it can run on.',
    words: 'openai chatgpt gpt account add sign in log out login limit',
    icon: 'agents'
  },
  'agents.antigravity': {
    section: 'agents',
    group: '',
    title: 'Antigravity',
    desc: 'Install it, and sign in with your Google account.',
    words: 'google gemini agy account sign in login',
    icon: 'agents'
  },
  'agents.order': {
    section: 'agents',
    group: 'Accounts and limits',
    title: 'Account order',
    desc: 'Smart: the account that resets soonest goes first. Manual: your own order.',
    words: 'accounts priority switch limit usage first next fallback',
    icon: 'order'
  },
  'agents.updates': {
    section: 'agents',
    group: 'Agent updates',
    title: 'Update the agents automatically',
    desc: 'Checked every 12 hours, so new models show up in the picker. Open chats keep the version they started with.',
    words: 'claude codex antigravity cli upgrade version new models',
    icon: 'refresh'
  },
  'agents.default': {
    section: 'agents',
    group: 'New chats',
    title: 'Agent',
    desc: 'Which agent a new chat starts with. Change one chat from the pill under its message box.',
    words: 'default claude codex antigravity provider new chat model',
    icon: 'bubble'
  },
  'agents.permissions': {
    section: 'agents',
    group: 'New chats',
    title: 'Permissions',
    desc: 'Full: runs commands and edits files without asking. Edits: file changes go through, commands may be refused.',
    words: 'bypass access approve allow ask safety mode',
    icon: 'shield'
  },

  // ---- Statistics
  'stats.tokens': {
    section: 'statistics',
    group: '',
    title: 'Tokens processed',
    desc: 'What your agents used, day by day, over 7, 14, 30 or 90 days.',
    words: 'analytics statistics usage cost spend chart graph',
    icon: 'bars'
  },
  'stats.plan': {
    section: 'statistics',
    group: '',
    title: 'Plan usage',
    desc: 'How much of each account’s limit is used, and when it resets.',
    words: 'analytics statistics limits quota remaining left weekly session accounts',
    icon: 'gauge'
  },

  // ---- Conductor
  'conductor.project-rules': {
    section: 'conductor',
    group: '',
    title: 'Rules for one project',
    desc: 'What this project’s Conductor always follows. They win over the shared rules.',
    words: 'instructions guidelines this project add rule',
    icon: 'conductor',
    absent: NEEDS_CONDUCTOR
  },
  'conductor.shared-rules': {
    section: 'conductor',
    group: '',
    title: 'Rules for every project',
    desc: 'What all Conductors follow.',
    words: 'instructions guidelines shared global add rule',
    icon: 'book'
  },
  'conductor.answers': {
    section: 'conductor',
    group: 'Questions from agents',
    title: 'Questions from agents',
    desc: 'Whether a Conductor answers the obvious, low-risk questions itself, or every one comes to you.',
    words: 'answers obvious self answer ask automatically',
    icon: 'bubble',
    absent: NEEDS_CONDUCTOR
  },
  'conductor.lean': {
    section: 'conductor',
    group: 'Tokens',
    title: 'Keep instruction files lean',
    desc: "When a project's CLAUDE.md or AGENTS.md grows past 40 KB, the Conductor has an agent split it into a short index plus topic files, word for word. Agents send that file with every request, so this saves tokens on every step. Files your colleagues also edit are asked about first.",
    words: 'claude.md agents.md notes context cost save split',
    icon: 'file'
  },
  'conductor.auto-allow': {
    section: 'conductor',
    group: 'Auto-allow permission requests',
    title: 'Auto-allow permission requests',
    desc: "A Conductor's agents get their permission requests allowed at once. Computer use, saved logins and the phone remote still ask.",
    words: 'approve approval automatically bypass yolo prompts',
    icon: 'shield-check',
    absent: NEEDS_CONDUCTOR
  },
  'conductor.folders': {
    section: 'conductor',
    group: '',
    title: "Closed agents' folders",
    desc: 'When an agent is closed, its folder and branch are removed once nothing in them is unsaved, unmerged or in use.',
    words: 'worktree disk space cleanup delete remove branch finished',
    icon: 'folder'
  },
  'conductor.cleanup': {
    section: 'conductor',
    group: '',
    title: 'Clean up old closed agents',
    desc: 'After how many days a closed agent loses its folder and record, when nothing in it is unmerged or uncommitted.',
    words: 'cleanup delete remove finished days history disk',
    icon: 'archive'
  },

  // ---- Skills
  'skills.add': {
    section: 'skills',
    group: '',
    title: 'Add a skill',
    desc: 'From a folder, a .zip or .skill file, or a link.',
    words: 'install import github plugin new',
    icon: 'plus',
    absent: NEEDS_PROJECT
  },
  'skills.save-session': {
    section: 'skills',
    group: '',
    title: 'Save last session as a skill',
    desc: 'Turns what an agent just did into a skill you can run again.',
    words: 'create make record new',
    icon: 'star',
    absent: NEEDS_PROJECT
  },

  // ---- Connections
  'connections.mail': {
    section: 'connections',
    group: '',
    title: 'Apple Mail',
    desc: 'Lets an agent search and read your mail, write drafts, and send email.',
    words: 'inbox gmail outlook message drafts connect',
    icon: 'mail'
  },
  'connections.apps': {
    section: 'connections',
    group: '',
    title: 'Your agents',
    desc: 'Which of your own agents may read a folder or ask to run commands, and how to stop it.',
    aka: 'your apps',
    words: 'app folder command helper disconnect access permission allowed mac',
    icon: 'grid'
  },
  'connections.cloud': {
    section: 'connections',
    group: '',
    title: 'Cloud command-line tools',
    desc: 'Agents can use the cloud tools you are signed in to: AWS, Google Cloud and Azure.',
    words: 'amazon aws gcloud gcp azure cli terminal connect account',
    icon: 'cloud'
  },

  // ---- Logins
  'logins.saved': {
    section: 'logins',
    group: '',
    title: 'Saved logins',
    desc: 'Add, change or delete a sign-in your agents can use. They never see the password.',
    words:
      'password passwords username website credentials 2fa totp two-factor autofill keychain add login',
    icon: 'key'
  },
  'logins.never': {
    section: 'logins',
    group: '',
    title: 'Never offered to save',
    desc: 'Sites whose sign-in Superagent does not offer to save.',
    words: 'password ignore blocked site offer again',
    icon: 'ban',
    absent: { say: 'shows here once you have told Superagent never to save a site’s login.' }
  },
  'logins.keys': {
    section: 'logins',
    group: '',
    title: 'Keys',
    desc: 'API keys and tokens agents use by name and never see.',
    words: 'api key secret token kubeconfig pem env',
    icon: 'key'
  },

  // ---- Cloud
  'cloud.environments': {
    section: 'cloud',
    group: '',
    title: 'Environments',
    desc: 'The servers an agent can run on. Add one you can already reach with ssh.',
    words: 'server ssh vps hetzner remote machine tmux linux host add environment',
    icon: 'server'
  },

  // ---- Phone
  'phone.pair': {
    section: 'phone',
    group: '',
    title: 'Pair a phone',
    desc: 'Open Superagent on your iPhone, tap Pair, and scan the code that appears here.',
    words: 'qr code connect iphone link scan add testflight',
    icon: 'phone'
  },
  'phone.devices': {
    section: 'phone',
    group: '',
    title: 'Paired phones',
    desc: 'The phones that follow this Mac: send a test notification, or remove one.',
    words: 'iphone device unpair revoke push notification',
    icon: 'phone'
  },
  'phone.connection': {
    section: 'phone',
    group: 'Connection',
    title: 'Connection to your phone',
    desc: 'Whether your phone can reach this Mac now.',
    words: 'status online offline reconnect retry relay',
    icon: 'signal'
  },
  'phone.data': {
    section: 'phone',
    group: 'Connection',
    title: 'Data used today',
    desc: 'How much of today’s relay allowance is used, and Superagent Plus.',
    words: 'usage plus upgrade limit bandwidth relay subscription',
    icon: 'bars',
    absent: { at: 'phone.connection', say: 'shows here once your phone has used the relay.' }
  },
  'phone.control': {
    section: 'phone',
    group: 'Connection',
    title: 'Let my phone control this Mac',
    desc: 'See this Mac’s screen and use its mouse and keyboard from your phone. Each session asks at the Mac.',
    words: 'remote control screen sharing mouse keyboard',
    icon: 'cursor',
    absent: { at: 'phone.connection', say: 'is not available on this Mac.' }
  },
  'phone.terminals': {
    section: 'phone',
    group: 'Connection',
    title: 'Allow terminals and scripting apps',
    desc: 'Whether the phone may work in apps that run commands. Off every time Superagent starts.',
    words: 'remote control shell command security',
    icon: 'terminal',
    absent: { at: 'phone.control', say: 'shows here once this is allowed.' }
  },
  'phone.wifi': {
    section: 'phone',
    group: 'Connection',
    title: 'Connect directly on the same Wi-Fi',
    desc: 'Faster than through the relay, and just as encrypted. Only your paired phones get an answer.',
    words: 'wifi local network lan direct speed',
    icon: 'wifi',
    absent: { at: 'phone.connection', say: 'is not available on this Mac.' }
  },
  'phone.awake': {
    section: 'phone',
    group: 'Connection',
    title: 'Keep this Mac awake so your phone can reach it',
    desc: 'A sleeping Mac cannot answer. Off: it stays awake only while a phone is connected or an agent works.',
    words: 'sleep caffeinate power energy prevent',
    icon: 'sun'
  },
  'phone.relay': {
    section: 'phone',
    group: 'Connection',
    title: 'Relay',
    desc: 'Where both devices meet. It only sees encrypted data. Running your own? Put its address here.',
    words: 'server address url self-host',
    icon: 'server'
  },

  // ---- Keyboard
  'keyboard.sidebar': {
    section: 'keyboard',
    group: 'Shortcuts',
    title: 'Toggle sidebar',
    desc: 'The keys that show or hide the sidebar. Click, then press the keys you want.',
    words: 'shortcut hotkey rebind hide show',
    icon: 'sidebar'
  },
  'keyboard.forward': {
    section: 'keyboard',
    group: 'Shortcuts',
    title: 'Bring Superagent forward',
    desc: 'From any app: brings this window forward; press again to go back.',
    words: 'shortcut hotkey global window focus open summon',
    icon: 'forward'
  },
  'keyboard.dictation-cleanup': {
    section: 'keyboard',
    group: 'Dictation',
    title: 'Clean up what I say',
    desc: 'Your voice becomes text on this Mac; Claude Haiku then tidies the text. Only the text goes, never the audio.',
    words: 'dictation voice speech microphone punctuation um transcribe',
    icon: 'wand'
  },
  'keyboard.dictation-sounds': {
    section: 'keyboard',
    group: 'Dictation',
    title: 'Dictation sounds',
    desc: 'A soft tone when listening starts and stops.',
    words: 'voice microphone audio beep mute noise',
    icon: 'speaker'
  },
  'keyboard.all': {
    section: 'keyboard',
    group: 'All shortcuts',
    title: 'Every shortcut',
    desc: 'One list of all of them, any time.',
    words: 'keyboard shortcuts hotkeys keys cheat sheet list',
    icon: 'keyboard'
  },

  // ---- Advanced
  'advanced.clean-junk': {
    section: 'advanced',
    group: 'Disk',
    title: 'Clean build junk automatically',
    desc: "Clears build caches, old simulator logs and screenshots, agents' test copies of the stores, and the worktree folders of finished agents (Done and idle a day, or closed) once their work is on main, daily and when the disk is under 15% free. Never touches your chats, kept screenshots or unsaved work.",
    words: 'cleanup clean now free space storage deriveddata xcode node_modules cache biggest',
    icon: 'trash'
  },
  'advanced.clean-agent': {
    section: 'advanced',
    group: 'Disk',
    title: 'Clean-up agent',
    desc: 'A light agent looks for what the automatic clean-up cannot judge, at most once a day.',
    words: 'cleanup free space storage automatic ask',
    icon: 'wand'
  },
  'advanced.usage': {
    section: 'advanced',
    group: 'Busy Mac',
    title: 'What Superagent uses',
    desc: 'All its processes together (100% is one core), and the copies agents work in.',
    words: 'cpu processor performance slow hot fan folders size',
    icon: 'pulse'
  },
  'advanced.hold-back': {
    section: 'advanced',
    group: 'Busy Mac',
    title: 'Hold back agents when the Mac is busy',
    desc: 'When the Mac is busy, only a few builds and tests run at a time and agents wait their turn. Type checks never wait. Off: agents run as they ask.',
    words: 'cpu load limit throttle slow performance queue',
    icon: 'hourglass'
  },
  'advanced.max-agents': {
    section: 'advanced',
    group: 'Busy Mac',
    title: 'Most agents working at once',
    desc: 'A ceiling per project. Past it, a new agent waits until one finishes.',
    words: 'limit maximum parallel concurrent number',
    icon: 'agents'
  },
  'advanced.heavy-slots': {
    section: 'advanced',
    group: 'Busy Mac',
    title: 'Builds and tests at once while busy',
    desc: 'How many builds, test suites and installs run together while the Mac is busy. Nothing waits more than ten minutes; Run now on a card skips the line.',
    words: 'limit parallel concurrent slots cpu load',
    icon: 'layers'
  },
  'advanced.storage': {
    section: 'advanced',
    group: 'Busy Mac',
    title: 'Storage',
    desc: 'What Superagent keeps on this Mac. Browsing data is the caches and logins of sites an agent visited.',
    words: 'disk space size clear caches cookies logs diagnostics crash conversations by project',
    icon: 'database'
  },
  'advanced.compact': {
    section: 'advanced',
    group: 'Busy Mac',
    title: 'Compact conversations',
    desc: 'Gives back the free space inside the conversation stores. Nothing is deleted.',
    words: 'disk space storage shrink database vacuum',
    icon: 'layers'
  },
  'advanced.sleep': {
    section: 'advanced',
    group: 'Agent memory',
    title: 'Put idle agents to sleep',
    desc: 'An idle agent stops its process and frees about 300 MB. The next message wakes it.',
    words: 'ram memory minutes pause stop',
    icon: 'moon'
  },
  'advanced.simulators': {
    section: 'advanced',
    group: 'Simulators',
    title: 'Clear out unused simulators',
    desc: 'Deletes the simulators nobody used for a few days. Ones in use and ones you mark Keep stay.',
    words: 'ios iphone ipad xcode delete disk space cleanup',
    icon: 'phone',
    absent: { at: 'advanced.sim-loop', say: 'shows here once this Mac has simulators.' }
  },
  'advanced.sim-light': {
    section: 'advanced',
    group: 'Simulators',
    title: 'Keep simulators light',
    desc: 'Simulators Superagent starts do not draw their wallpaper gallery, the heaviest part of a start. Apps, widgets and notifications work as before. Counts from the next start.',
    words: 'ios iphone ipad xcode cpu slow hot fan load wallpaper background',
    icon: 'phone'
  },
  'advanced.sim-loop': {
    section: 'advanced',
    group: 'Simulators',
    title: 'Stop simulators that crash in a loop',
    desc: 'A simulator that keeps crashing is restarted once; if it crashes again right away, Superagent shuts it down and tells you.',
    words: 'ios iphone xcode restart',
    icon: 'repeat'
  },
  'advanced.sim-popups': {
    section: 'advanced',
    group: 'Simulators',
    title: 'Hide “quit unexpectedly” pop-ups',
    desc: "Turns macOS's crash pop-ups off for every app on this Mac (the simulator crashes a lot on the macOS 27 beta). Crash reports are still kept.",
    words: 'popup dialog crash reporter ios',
    icon: 'window-off'
  },
  'advanced.developer': {
    section: 'advanced',
    group: 'Developer',
    title: 'Developer mode',
    desc: 'Show DevTools and verbose details.',
    words: 'debug inspect console',
    icon: 'code'
  },
  'advanced.reset': {
    section: 'advanced',
    group: 'Start over',
    title: 'Reset Superagent',
    desc: 'Removes every project, chat, board and routine. Your files, paired phones and logins stay.',
    words: 'delete all erase wipe factory uninstall clear data',
    icon: 'undo'
  },

  // ---- About
  'about.version': {
    section: 'about',
    group: '',
    title: 'Check for updates',
    desc: 'The version you have, and whether there is a newer one.',
    words: 'version upgrade download latest release',
    icon: 'info'
  },
  'about.beta': {
    section: 'about',
    group: '',
    title: 'Beta updates',
    desc: 'Get pre-release builds early. They can be rough.',
    words: 'prerelease channel early version',
    icon: 'flask'
  },
  'about.tour': {
    section: 'about',
    group: '',
    title: 'How it works',
    desc: 'A short tour of what Superagent does.',
    words: 'help guide onboarding introduction tutorial learn',
    icon: 'help'
  }
})

export type SettingId = keyof typeof SETTINGS

export const settingDef = (id: SettingId): Def => SETTINGS[id]
export const settingTitle = (id: SettingId): string => SETTINGS[id].title
export const sectionLabel = (id: SettingsSection): string =>
  SECTIONS.find((s) => s.id === id)?.label ?? ''

/** Put on whatever element the search should land on, when it is not a plain Row. */
export const settingMark = (id: SettingId): { 'data-setting': SettingId } => ({
  'data-setting': id
})
