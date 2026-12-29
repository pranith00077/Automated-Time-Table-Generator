import { useCallback, useEffect, useState } from 'react'

const FIRST_CONTROL_SELECTOR = 'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"]'

export function useScrollToForm(formRef) {
  const [requestNumber, setRequestNumber] = useState(0)

  const requestFormFocus = useCallback(() => {
    setRequestNumber((current) => current + 1)
  }, [])

  useEffect(() => {
    if (requestNumber === 0) return undefined

    const frame = window.requestAnimationFrame(() => {
      const form = formRef.current
      if (!form) return

      form.scrollIntoView({ behavior: 'smooth', block: 'center' })
      const firstControl = form.querySelector(FIRST_CONTROL_SELECTOR)
      if (!firstControl) return

      try {
        firstControl.focus({ preventScroll: true })
      } catch {
        firstControl.focus()
      }
    })

    return () => window.cancelAnimationFrame(frame)
  }, [formRef, requestNumber])

  return requestFormFocus
}
