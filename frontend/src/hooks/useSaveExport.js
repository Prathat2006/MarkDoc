import { useEffect, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'

export function useSaveExport({
  markdown,
  filename,
  reference,
  markdownRef,
  filenameRef,
  noteIdRef,
  draftIdRef,
  revisionRef,
  dirtyRef,
  documentKeyRef,
  setNoteId,
  setSaved,
  loadNotes,
  setError,
}) {
  const [saveFeedback, setSaveFeedback] = useState(null)
  const [exportFeedback, setExportFeedback] = useState(null)
  const savePromiseRef = useRef(null)
  const queuedSaveRef = useRef(false)
  const lastSaveFeedbackAtRef = useRef(0)
  const exportInFlightRef = useRef(false)
  const saveFeedbackTimerRef = useRef(null)
  const exportFeedbackTimerRef = useRef(null)

  useEffect(() => () => {
    clearTimeout(saveFeedbackTimerRef.current)
    clearTimeout(exportFeedbackTimerRef.current)
  }, [])

  function setSaveStatus(status, message = '') {
    clearTimeout(saveFeedbackTimerRef.current)
    setSaveFeedback({ status, message })
  }

  function finishSaveStatus(status, message = '', delay = 1000) {
    clearTimeout(saveFeedbackTimerRef.current)
    setSaveFeedback({ status, message })
    saveFeedbackTimerRef.current = setTimeout(() => setSaveFeedback(null), delay)
  }

  function finishExportStatus(status, message = '', delay = 1400) {
    clearTimeout(exportFeedbackTimerRef.current)
    setExportFeedback({ status, message })
    exportFeedbackTimerRef.current = setTimeout(() => setExportFeedback(null), delay)
  }

  // Called whenever the document changes so an in-flight save knows to run one
  // follow-up round with the newer content.
  function noteEdit() {
    if (savePromiseRef.current) queuedSaveRef.current = true
  }

  async function saveNote() {
    if (savePromiseRef.current) {
      queuedSaveRef.current = true
      return savePromiseRef.current
    }
    if (!dirtyRef.current && noteIdRef.current) {
      const now = Date.now()
      if (now - lastSaveFeedbackAtRef.current >= 1000) {
        lastSaveFeedbackAtRef.current = now
        finishSaveStatus('saved', 'Already saved', 1000)
      }
      return true
    }
    setError('')
    setSaveStatus('saving', 'Saving…')
    const saveRun = (async () => {
      let success = true
      let rounds = 0
      let lastDocumentKey = documentKeyRef.current
      try {
        do {
          queuedSaveRef.current = false
          const snapshot = {
            markdown: markdownRef.current,
            filename: filenameRef.current,
            noteId: noteIdRef.current,
            draftId: draftIdRef.current,
            revision: revisionRef.current,
            documentKey: documentKeyRef.current,
          }
          lastDocumentKey = snapshot.documentKey
          const response = await fetch(snapshot.noteId ? `/api/notes/${snapshot.noteId}` : '/api/notes', {
            method: snapshot.noteId ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: snapshot.filename || 'Untitled note', markdown: snapshot.markdown, draft_id: snapshot.draftId }),
          })
          const note = await response.json().catch(() => null)
          if (!response.ok) throw new Error(note?.detail || 'Could not save note')
          if (documentKeyRef.current === snapshot.documentKey) {
            noteIdRef.current = note.id
            setNoteId(note.id)
            const unchanged = revisionRef.current === snapshot.revision
            dirtyRef.current = !unchanged
            setSaved(unchanged)
            queuedSaveRef.current = !unchanged
          }
          await loadNotes()
          rounds++
        } while (queuedSaveRef.current && rounds < 20 && documentKeyRef.current === lastDocumentKey)
        if (documentKeyRef.current === lastDocumentKey && dirtyRef.current) {
          success = false
          finishSaveStatus('error', 'Some changes are still unsaved. Save again.', 2600)
        }
      } catch (saveError) {
        success = false
        queuedSaveRef.current = false
        finishSaveStatus('error', saveError.message || 'Could not save note', 2600)
      } finally {
        savePromiseRef.current = null
        if (success && documentKeyRef.current === lastDocumentKey) {
          lastSaveFeedbackAtRef.current = Date.now()
          finishSaveStatus('saved', 'Saved', 1000)
        }
      }
      return success
    })()
    savePromiseRef.current = saveRun
    return saveRun
  }

  async function exportDoc() {
    if (exportInFlightRef.current) return
    exportInFlightRef.current = true
    clearTimeout(exportFeedbackTimerRef.current)
    setExportFeedback({ status: 'exporting', message: 'Preparing export…' })
    setError('')
    try {
      const response = await fetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          markdown,
          filename: `${filename || 'document'}.md`,
          reference,
          ...(noteIdRef.current != null
            ? { note_id: noteIdRef.current }
            : { draft_id: draftIdRef.current }),
        }),
      })
      if (!response.ok) { const body = await response.json(); throw new Error(body.detail || 'Export failed') }
      const blob = await response.blob()
      const suggestedName = `${filename || 'document'}.docx`
      if (isTauri()) {
        setExportFeedback({ status: 'exporting', message: 'Choose where to save…' })
        const path = await save({
          defaultPath: suggestedName,
          filters: [{ name: 'Word document', extensions: ['docx'] }],
        })
        if (path) {
          setExportFeedback({ status: 'exporting', message: 'Saving Word document…' })
          await invoke('save_export_file', {
            path,
            contents: Array.from(new Uint8Array(await blob.arrayBuffer())),
          })
          finishExportStatus('ready', 'Document saved')
        } else finishExportStatus('canceled', 'Export canceled')
      } else {
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = suggestedName
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
        finishExportStatus('ready', 'Download ready')
      }
    } catch (e) {
      const message = e.message || String(e)
      finishExportStatus('error', message, 3000)
    } finally {
      exportInFlightRef.current = false
    }
  }

  const activity = exportFeedback?.status === 'exporting'
    ? exportFeedback
    : saveFeedback?.status === 'saving'
      ? saveFeedback
      : exportFeedback || saveFeedback

  return { saveFeedback, exportFeedback, saveNote, exportDoc, noteEdit, activity }
}
