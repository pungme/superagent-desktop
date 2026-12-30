// The apps with a few example entries, made by rendering the pages themselves.
import meetings_light from '../assets/app-pictures/meetings-light.jpg'
import meetings_dark from '../assets/app-pictures/meetings-dark.jpg'
import followUps_light from '../assets/app-pictures/follow-ups-light.jpg'
import followUps_dark from '../assets/app-pictures/follow-ups-dark.jpg'
import weeklyReport_light from '../assets/app-pictures/weekly-report-light.jpg'
import weeklyReport_dark from '../assets/app-pictures/weekly-report-dark.jpg'
import research_light from '../assets/app-pictures/research-light.jpg'
import research_dark from '../assets/app-pictures/research-dark.jpg'
import bills_light from '../assets/app-pictures/bills-light.jpg'
import bills_dark from '../assets/app-pictures/bills-dark.jpg'
import releaseNotes_light from '../assets/app-pictures/release-notes-light.jpg'
import releaseNotes_dark from '../assets/app-pictures/release-notes-dark.jpg'
import pageWatch_light from '../assets/app-pictures/page-watch-light.jpg'
import pageWatch_dark from '../assets/app-pictures/page-watch-dark.jpg'
import morningBrief_light from '../assets/app-pictures/morning-brief-light.jpg'
import morningBrief_dark from '../assets/app-pictures/morning-brief-dark.jpg'
import siteCheck_light from '../assets/app-pictures/site-check-light.jpg'
import siteCheck_dark from '../assets/app-pictures/site-check-dark.jpg'
import bugTriage_light from '../assets/app-pictures/bug-triage-light.jpg'
import bugTriage_dark from '../assets/app-pictures/bug-triage-dark.jpg'
import paperwork_light from '../assets/app-pictures/paperwork-light.jpg'
import paperwork_dark from '../assets/app-pictures/paperwork-dark.jpg'
import freezer_light from '../assets/app-pictures/freezer-light.jpg'
import freezer_dark from '../assets/app-pictures/freezer-dark.jpg'
import readingList_light from '../assets/app-pictures/reading-list-light.jpg'
import readingList_dark from '../assets/app-pictures/reading-list-dark.jpg'
import workoutLog_light from '../assets/app-pictures/workout-log-light.jpg'
import workoutLog_dark from '../assets/app-pictures/workout-log-dark.jpg'
import birthdays_light from '../assets/app-pictures/birthdays-light.jpg'
import birthdays_dark from '../assets/app-pictures/birthdays-dark.jpg'
import habits_light from '../assets/app-pictures/habits-light.jpg'
import habits_dark from '../assets/app-pictures/habits-dark.jpg'

export const APP_PICTURES: Record<string, { light: string; dark: string }> = {
  meetings: { light: meetings_light, dark: meetings_dark },
  'follow-ups': { light: followUps_light, dark: followUps_dark },
  'weekly-report': { light: weeklyReport_light, dark: weeklyReport_dark },
  research: { light: research_light, dark: research_dark },
  bills: { light: bills_light, dark: bills_dark },
  'release-notes': { light: releaseNotes_light, dark: releaseNotes_dark },
  'page-watch': { light: pageWatch_light, dark: pageWatch_dark },
  'morning-brief': { light: morningBrief_light, dark: morningBrief_dark },
  'site-check': { light: siteCheck_light, dark: siteCheck_dark },
  'bug-triage': { light: bugTriage_light, dark: bugTriage_dark },
  paperwork: { light: paperwork_light, dark: paperwork_dark },
  // No longer offered; whoever has one still sees its picture.
  freezer: { light: freezer_light, dark: freezer_dark },
  'reading-list': { light: readingList_light, dark: readingList_dark },
  'workout-log': { light: workoutLog_light, dark: workoutLog_dark },
  birthdays: { light: birthdays_light, dark: birthdays_dark },
  habits: { light: habits_light, dark: habits_dark }
}
