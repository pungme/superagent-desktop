// The five apps with a few example entries, made by rendering the pages themselves.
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
  freezer: { light: freezer_light, dark: freezer_dark },
  'reading-list': { light: readingList_light, dark: readingList_dark },
  'workout-log': { light: workoutLog_light, dark: workoutLog_dark },
  birthdays: { light: birthdays_light, dark: birthdays_dark },
  habits: { light: habits_light, dark: habits_dark }
}
