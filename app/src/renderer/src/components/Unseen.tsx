import { useLayoutEffect, useRef } from 'react'
import { markUnseen } from '../lib/agent-guard'

/** Put inside an element that lists what the person visited or kept: it is covered in an agent's pictures of the screen. */
export function Unseen(): React.JSX.Element {
  const ref = useRef<HTMLTemplateElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!.parentElement!
    markUnseen(el, true)
    return () => markUnseen(el, false)
  }, [])
  return <template ref={ref} />
}
