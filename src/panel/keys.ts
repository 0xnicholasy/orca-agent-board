import { useEffect, type KeyboardEvent as ReactKeyboardEvent } from 'react'

/** Escape leaves a page; in a text field it first leaves the field, so a draft is not lost sight of. */
export function useEscape(leave: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      const field = event.target as HTMLElement
      if (field.matches('textarea, input[type=text]')) field.blur()
      else leave()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [leave])
}

export const submitOnEnter = (submit: () => void) => (event: ReactKeyboardEvent) => {
  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return
  event.preventDefault()
  submit()
}
