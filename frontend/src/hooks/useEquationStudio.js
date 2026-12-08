import { useEffect, useState } from 'react'

export function useEquationStudio() {
  const [eqOpen, setEqOpen] = useState(() => {
    try { return localStorage.getItem('mdtodocx-equation-studio-open') !== 'false' } catch { return true }
  })

  useEffect(() => {
    try { localStorage.setItem('mdtodocx-equation-studio-open', String(eqOpen)) } catch { /* preference storage is optional */ }
  }, [eqOpen])

  return { eqOpen, setEqOpen }
}
