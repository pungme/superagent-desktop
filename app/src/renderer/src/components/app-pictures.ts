// The apps at work, with a few example entries: <app>-light.jpg and <app>-dark.jpg, made by rendering the pages
// themselves (CATALOG=1 node e2e/_shot-pages.cjs). A new app needs only its two files.
const FILES = import.meta.glob<string>('../assets/app-pictures/*.jpg', { eager: true, import: 'default' })

export function appPicture(id: string): { light: string; dark: string } | undefined {
  const [light, dark] = ['light', 'dark'].map((t) => FILES[`../assets/app-pictures/${id}-${t}.jpg`])
  return light && dark ? { light, dark } : undefined
}
