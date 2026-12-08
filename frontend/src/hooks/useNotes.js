import { useCallback, useState } from 'react'

export function useNotes() {
  const [notes, setNotes] = useState([])
  const [folders, setFolders] = useState([])
  const [notesLoaded, setNotesLoaded] = useState(false)

  const loadNotes = useCallback(async () => {
    try {
      const response = await fetch('/api/notes')
      if (response.ok) { setNotes(await response.json()); setNotesLoaded(true) }
    } catch { /* offline UI still works */ }
  }, [])

  const loadFolders = useCallback(async () => {
    try {
      const response = await fetch('/api/folders')
      if (response.ok) setFolders(await response.json())
    } catch { /* local data remains available */ }
  }, [])

  return { notes, setNotes, loadNotes, notesLoaded, folders, setFolders, loadFolders }
}
