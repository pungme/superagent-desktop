/**
 * A yes or no in the system's own dialog, with the yes on the right, as on every card of ours
 * (renderer components/Answers.tsx). macOS puts the FIRST button on the right (on top when they do not fit side
 * by side), Windows and Linux the last one. Return and Esc both mean no.
 */
export function yesNoButtons(
  no: string,
  yes: string[],
  platform: NodeJS.Platform = process.platform
): {
  options: { buttons: string[]; defaultId: number; cancelId: number }
  /** Which yes was pressed; -1 for the no and for anything else. */
  picked: (response: number) => number
} {
  const mac = platform === 'darwin'
  const at = mac ? yes.length : 0
  return {
    options: { buttons: mac ? [...yes, no] : [no, ...yes], defaultId: at, cancelId: at },
    picked: (response) => {
      const i = mac ? response : response - 1
      return Number.isInteger(i) && i >= 0 && i < yes.length ? i : -1
    }
  }
}
