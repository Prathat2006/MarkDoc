import { useCallback, useState } from 'react'

export function useReferenceStyles(initialReference = 'Default') {
  const [reference, setReference] = useState(initialReference)
  const [referenceStyles, setReferenceStyles] = useState([{ id: 'Default', name: 'Default' }])

  const loadStyles = useCallback(async () => {
    try {
      const response = await fetch('/api/reference-styles')
      if (!response.ok) return
      const data = await response.json()
      if (data.styles?.length) {
        setReferenceStyles(data.styles)
        setReference(prev => data.styles.some(style => style.id === prev) ? prev : data.styles[0].id)
      }
    } catch { /* offline UI still works */ }
  }, [])

  return { reference, setReference, referenceStyles, loadStyles }
}
