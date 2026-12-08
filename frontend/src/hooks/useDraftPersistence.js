import { useEffect } from 'react'
import { DRAFT_KEY } from '../lib/draft.js'

export function useDraftPersistence({ markdown, filename, noteId, saved, reference, dirtyRef }) {
  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ markdown, filename, noteId, saved, reference, dirty: dirtyRef.current }))
    } catch { /* local draft storage is optional */ }
  }, [markdown, filename, noteId, saved, reference, dirtyRef])
}
