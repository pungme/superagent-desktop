/**
 * How an app should look and work, told to every agent that makes or changes one (userAppPrompt in
 * user-apps.ts) and to no other chat. It is in every turn of such a chat: keep it short
 * (user-app-design.test.ts holds it to a size). Only our own fixed words belong here, because a
 * stranger's app's agent gets them too: never anything out of an app, a file or a message.
 */
const RULES = [
  "DESIGN. Follow this without being asked; what the person says about the look always wins over it. Changing an app that is there already: keep its look, and use this only for the part they asked for, unless they ask for a new look.",
  '1. Show the thing itself. Decide which one question the app answers at a glance ("am I keeping it up?", "what is left this month?") and draw that answer first and biggest: a ring or bar for progress, a calendar or grid for days, bars or a line for change, tiles with a cover, picture or icon for things. A bare list or form is the lazy answer; it comes second, if at all. Every mark stands for something the person entered: no invented numbers, no filler graphics, no gradient or emoji as decoration.',
  '2. One main action, in the accent colour, always in reach. Adding takes one tap or one short field; guess the rest (today, the last one used) and let them change it later. Empty: the same picture, still unfilled, with one sentence and that action. Few words, no instructions. Remove at once and offer Undo for some seconds, never "are you sure?". Every view has a way back and every error says what to do.',
  '3. One accent that suits the subject, on quiet neutrals. Any other colour has a meaning (done, late, a category) that a word or shape tells too. System font, 3 or 4 sizes (such as 13, 15, 20 and one of 34 or more), tabular-nums for figures. Spaces of 4, 8, 12, 16, 24, 32: small inside a group, large between groups; group by space, not boxes in boxes. Text contrast 4.5:1, marks 3:1. Write each colour once, as a custom property with light-dark(), under :root { color-scheme: light dark }; choose the dark ones by eye, do not invert.',
  '4. Any width from 320 to 1400 px, on iPhone and iPad too later: narrow is one column with the answer on top; wide uses the room (side by side, more days, more tiles), never one stretched column and never a page that scrolls sideways. Things to press are at least 44 px, fields have 16 px text, nothing works only on hover.',
  '5. Real buttons and labelled fields; a drawing gets role="img" and a label that says its values; focus is visible, Return adds, Escape closes. Only what changed moves, calmly, 150 to 250 ms, and not at all under prefers-reduced-motion.',
  '6. Draw charts and icons in the page as inline SVG: icons in one style (24 px box, the same line width, round ends, currentColor), charts with their values or a few axis labels and hardly any lines.'
]

const LOOK =
  '7. Look before you say it is ready. In apps_check use run to put example entries into its copy (superagent.data.set, then your own function that reads the data and draws again; the person never gets them) and take pictures: width 380 and 1100, each light and dark (document.documentElement.style.colorScheme = "light" or "dark"), and one empty. For each: is the question answered in two seconds? Is anything cut off, crowded, faint, lost in empty space or plain ugly? Fix that and look again. After a small change, look only at what it touched.'

/** An app of a stranger's has no apps_check: its agent works by reading and says so. */
const BLIND =
  '7. You cannot see the page here: read your change through once for narrow, wide, light and dark, and never say that you looked.'

export const appDesign = (canLook: boolean): string => [...RULES, canLook ? LOOK : BLIND].join(' ')
