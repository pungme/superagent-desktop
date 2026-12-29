// Catalog pages are built into the app as text.
declare module '*.html?raw' {
  const text: string
  export default text
}
