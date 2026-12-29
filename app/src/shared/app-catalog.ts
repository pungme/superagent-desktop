/**
 * The apps we ship, for the Apps page. The small ones are a page in main/catalog/, copied into the
 * person's own apps when added (main/user-app-catalog.ts); raise `version` when a page changes and
 * copies nobody edited follow. "Builds" is a feature of a project, shown here to explain and hide it.
 */
import type { AppColor, AppIcon } from './user-apps'

export interface CatalogApp {
  id: string
  name: string
  line: string
  icon: AppIcon
  color: AppColor
  version: number
}

export const CATALOG: CatalogApp[] = [
  {
    id: 'freezer',
    name: 'Freezer',
    line: 'What’s in the freezer, and what to use up first',
    icon: 'food',
    color: 'blue',
    version: 1
  },
  {
    id: 'reading-list',
    name: 'Reading list',
    line: 'Books to read, reading and finished',
    icon: 'book',
    color: 'orange',
    version: 1
  },
  {
    id: 'workout-log',
    name: 'Workout log',
    line: 'Sets and weights, and how each exercise is going',
    icon: 'run',
    color: 'red',
    version: 1
  },
  {
    id: 'birthdays',
    name: 'Birthdays',
    line: 'Whose birthday is next, and how old they turn',
    icon: 'gift',
    color: 'pink',
    version: 1
  },
  {
    id: 'habits',
    name: 'Habits',
    line: 'One tick a day for the things you want to keep up',
    icon: 'check',
    color: 'green',
    version: 1
  }
]

/** What every small app may touch, said before it is added (main/user-app-view.ts holds it to this). */
export const APP_TOUCHES =
  'Only what you type into it. It can’t go online, and it can’t see your files, mail or projects.'

export const BUILDS = {
  name: 'Builds',
  line: 'What’s out, and what waits to ship',
  touches:
    'It reads the release history of your projects, from git and GitHub. It can’t release or change anything.'
}

/** The window's own switch for hiding Builds (localStorage). */
export const BUILDS_HIDDEN_KEY = 'apps.buildsHidden'
