import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { createDraftId, readDraft } from './lib/draft.js'
import { cleanupLatexBlocks } from './lib/latex.js'
import { starter } from './lib/starter.js'
import { useAuthSession } from './hooks/useAuthSession.js'
import { useNotes } from './hooks/useNotes.js'
import { useReferenceStyles } from './hooks/useReferenceStyles.js'
import { useTheme } from './hooks/useTheme.js'
import { useEquationStudio } from './hooks/useEquationStudio.js'
import { useDiagramPreviews } from './hooks/useDiagramPreviews.js'
import { usePreview } from './hooks/usePreview.js'
import { useFindReplace } from './hooks/useFindReplace.js'
import { useSaveExport } from './hooks/useSaveExport.js'
import { useDraftPersistence } from './hooks/useDraftPersistence.js'
import { useMermaidPreview } from './hooks/useMermaidPreview.js'
import { useUnsavedCloseGuard } from './hooks/useUnsavedCloseGuard.js'
import { usePreferences } from './hooks/usePreferences.js'
import AuthScreen from './components/auth/AuthScreen.jsx'
import AdminPanel from './components/admin/AdminPanel.jsx'
import EquationHelper from './components/equation/EquationHelper.jsx'
import TopBar from './components/layout/TopBar.jsx'
import DocumentIntro from './components/layout/DocumentIntro.jsx'
// import Footer from './components/layout/Footer.jsx'
import ActivityToast from './components/layout/ActivityToast.jsx'
import NotesSidebar from './components/notes/NotesSidebar.jsx'
import Workspace from './components/workspace/Workspace.jsx'
import FindPopup from './components/find/FindPopup.jsx'
import CloseDraftDialog from './components/dialogs/CloseDraftDialog.jsx'
import UnsavedChangesDialog from './components/dialogs/UnsavedChangesDialog.jsx'
import FolderDialog from './components/dialogs/FolderDialog.jsx'
import FolderDeleteDialog from './components/dialogs/FolderDeleteDialog.jsx'
import NoteDeleteDialog from './components/dialogs/NoteDeleteDialog.jsx'
import SettingsDialog from './components/dialogs/SettingsDialog.jsx'

function nextNoteName(preferences, notes) {
  const base = preferences.new_note_base || 'Notes'
  if (!preferences.new_note_numbering) return base
  const usedNames = new Set(notes.map(note => note.title.replace(/\.md$/i, '').toLocaleLowerCase()))
  let index = 1
  let candidate
  do { candidate = `${base}${preferences.new_note_joiner}${index++}` }
  while (usedNames.has(candidate.toLocaleLowerCase()))
  return candidate
}

export default function App() {
  const draftRef = useRef(readDraft())
  const initialDraft = draftRef.current

  const { user, setUser, authChecked, sessionStatus, signOut: endSession } = useAuthSession()
  const { notes, setNotes, loadNotes, notesLoaded, folders, setFolders, loadFolders } = useNotes()
  const { reference, setReference, referenceStyles, loadStyles } = useReferenceStyles(initialDraft?.reference ?? 'Default')
  const { darkMode, toggleTheme } = useTheme()
  const { eqOpen, setEqOpen } = useEquationStudio()
  const { preferences, savePreferences, preferencesLoading } = usePreferences(user?.id)

  const [markdown, setMarkdown] = useState(() => initialDraft?.markdown ?? starter)
  const [filename, setFilename] = useState(() => initialDraft?.filename ?? 'my-document')
  const [noteId, setNoteId] = useState(() => initialDraft?.noteId ?? null)
  const [draftId, setDraftId] = useState(() => initialDraft?.draftId || createDraftId())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(() => initialDraft?.saved ?? false)
  const [confirmAction, setConfirmAction] = useState(null)
  const [maximized, setMaximized] = useState(false)
  const [previewFocus, setPreviewFocus] = useState(false)
  const [singlePanePreview, setSinglePanePreview] = useState(false)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [compactViewport, setCompactViewport] = useState(() => window.matchMedia('(max-width: 950px)').matches)
  const [liveScroll, setLiveScroll] = useState(true)
  const [adminOpen, setAdminOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    const preference = localStorage.getItem('mdtodocx-sidebar-collapsed')
    return preference == null ? true : preference === 'true'
  })
  const [folderDialog, setFolderDialog] = useState(null)
  const [folderDeleteDialog, setFolderDeleteDialog] = useState(null)
  const [noteDeleteDialog, setNoteDeleteDialog] = useState(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const onePaneLayout = previewFocus || preferences.layout_mode === 'one' || (preferences.layout_mode === 'auto' && compactViewport)

  useEffect(() => {
    const media = window.matchMedia('(max-width: 950px)')
    const updateViewport = event => setCompactViewport(event.matches)
    setCompactViewport(media.matches)
    media.addEventListener('change', updateViewport)
    return () => media.removeEventListener('change', updateViewport)
  }, [])

  const editorRef = useRef(null)
  const editorScrollToOffsetRef = useRef(null)
  const previewRef = useRef(null)
  const draftIdRef = useRef(draftId)
  const markdownRef = useRef(markdown)
  const filenameRef = useRef(filename)
  const noteIdRef = useRef(noteId)
  const revisionRef = useRef(0)
  const outlineJumpRef = useRef(false)
  const outlineJumpTimerRef = useRef(null)
  const dirtyRef = useRef(Boolean(initialDraft?.dirty ?? (initialDraft && !initialDraft.saved && (initialDraft.markdown !== starter || initialDraft.filename !== 'my-document'))))
  const documentKeyRef = useRef(0)
  const closeAllowedRef = useRef(false)
  const saveNoteRef = useRef(null)
  const startupMarkdownHandledRef = useRef(false)
  markdownRef.current = markdown
  filenameRef.current = filename
  noteIdRef.current = noteId
  draftIdRef.current = draftId

  const { graphvizDiagrams, tikzDiagrams } = useDiagramPreviews(markdown)
  const preview = usePreview(markdown, graphvizDiagrams, tikzDiagrams, noteId, draftId)
  const find = useFindReplace({ markdown, markdownRef, updateMarkdown, editorRef })
  const { saveFeedback, exportFeedback, saveNote, exportDoc, noteEdit, activity } = useSaveExport({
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
  })
  saveNoteRef.current = saveNote

  useEffect(() => {
    if (!preferences.autosave_enabled || !noteId) return undefined
    const timer = window.setInterval(() => {
      if (dirtyRef.current && noteIdRef.current) saveNoteRef.current?.()
    }, preferences.autosave_interval_seconds * 1000)
    return () => window.clearInterval(timer)
  }, [preferences.autosave_enabled, preferences.autosave_interval_seconds, noteId])

  useEffect(() => {
    if (!preferences.equation_studio_enabled) setEqOpen(false)
  }, [preferences.equation_studio_enabled, setEqOpen])

  useDraftPersistence({ markdown, filename, noteId, draftId, saved, reference, dirtyRef })
  useMermaidPreview(preview, previewRef, setError)
  useUnsavedCloseGuard({ authChecked, dirtyRef, closeAllowedRef, setConfirmAction })

  useEffect(() => {
    if (user) {
      loadNotes()
      loadFolders()
      loadStyles()
    }
  }, [user, loadNotes, loadFolders, loadStyles])

  useEffect(() => {
    if (!user || startupMarkdownHandledRef.current) return
    startupMarkdownHandledRef.current = true
    invoke('get_startup_markdown_file').then(file => {
      if (file) requestDocumentChange(() => openMarkdownText(file.contents, file.fileName))
    }).catch(error => setError(`Could not open the Markdown file: ${error}`))
  }, [user])

  useEffect(() => {
    if (!user || !notesLoaded || preferencesLoading || initialDraft || noteId || dirtyRef.current || filenameRef.current !== 'my-document') return
    const generated = nextNoteName(preferences, notes)
    filenameRef.current = generated
    setFilename(generated)
  }, [user, notesLoaded, preferencesLoading, preferences, notes, initialDraft, noteId])

  useEffect(() => {
    const onKeyDown = (event) => {
      const command = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()
      if (command && key === 'j') { event.preventDefault(); event.stopPropagation(); return }
      if (command && (key === 'f' || key === 'h' || key === 'g')) {
        event.preventDefault()
        event.stopPropagation()
        if (!user) return
        if (key === 'f') { find.openFind(false); return }
        if (key === 'h') { find.openFind(true); return }
        if (key === 'g') {
          if (find.findOpen) find.selectFindMatch(find.activeMatch + (event.shiftKey ? -1 : 1))
          else find.openFind(false)
          return
        }
      }
      if (event.key === 'F3') {
        event.preventDefault()
        event.stopPropagation()
        if (!user) return
        if (find.findOpen) find.selectFindMatch(find.activeMatch + (event.shiftKey ? -1 : 1))
        else find.openFind(false)
        return
      }
      if (!user) return
      const target = event.target
      const editorFocused = target === editorRef.current
      if (command && key === 's') { event.preventDefault(); saveNote(); return }
      if (command && key === 'n') { event.preventDefault(); requestDocumentChange(newDocument); return }
      if (command && key === 'e') { event.preventDefault(); exportDoc(); return }
      if (command && key === 'enter') { event.preventDefault(); exportDoc(); return }
      if (command && key === 'q') {
        event.preventDefault()
        if (previewFocus) {
          setPreviewFocus(false)
          setSinglePanePreview(false)
        } else {
          setPreviewFocus(true)
          setSinglePanePreview(true)
        }
        return
      }
      if (command && key === 'b' && editorFocused) { event.preventDefault(); wrapSelection('**', '**'); return }
      if (command && key === 'i' && editorFocused) { event.preventDefault(); wrapSelection('*', '*'); return }
      if (command && key === '/' && editorFocused) { event.preventDefault(); runLatexCleanup(); return }
      if (event.key === 'Escape') {
        if (confirmAction) setConfirmAction(null)
        else if (find.findOpen) find.closeFind()
        else { setMaximized(false); setPreviewFocus(false) }
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [markdown, filename, noteId, find.findOpen, find.activeMatch, find.findMatches, confirmAction, user, previewFocus])

  function updateMarkdown(next) {
    markdownRef.current = next
    revisionRef.current++
    dirtyRef.current = true
    noteEdit()
    setMarkdown(next)
    setSaved(false)
  }

  function updateFilename(next) {
    filenameRef.current = next
    revisionRef.current++
    dirtyRef.current = true
    noteEdit()
    setFilename(next)
    setSaved(false)
  }

  function resetDocumentState(nextMarkdown, nextFilename, nextNoteId, isSaved) {
    documentKeyRef.current++
    revisionRef.current = 0
    dirtyRef.current = !isSaved && Boolean(nextMarkdown)
    markdownRef.current = nextMarkdown
    filenameRef.current = nextFilename
    noteIdRef.current = nextNoteId
    setMarkdown(nextMarkdown)
    setFilename(nextFilename)
    setNoteId(nextNoteId)
    setSaved(isSaved)
  }

  function requestDocumentChange(action) {
    if (dirtyRef.current) setConfirmAction({ kind: 'navigate', action })
    else action()
  }

  async function exitApplication() {
    closeAllowedRef.current = true
    try {
      await invoke('exit_application')
    } catch {
      try { await getCurrentWindow().close() } catch {}
    }
  }

  async function confirmSaveAndContinue() {
    const action = confirmAction
    if (!action) return
    if (action.kind === 'close' && !dirtyRef.current) {
      setConfirmAction(null)
      await exitApplication()
      return
    }
    const didSave = await saveNote()
    if (!didSave) return
    setConfirmAction(null)
    if (action.kind === 'navigate') action.action()
    if (action.kind === 'close') {
      await exitApplication()
    }
  }

  async function confirmDiscardAndContinue() {
    const action = confirmAction
    if (!action) return
    setConfirmAction(null)
    if (action.kind === 'navigate') action.action()
    if (action.kind === 'close') {
      await exitApplication()
    }
  }

  function insertEq(block) {
    const ta = editorRef.current
    const source = markdownRef.current
    const start = ta ? ta.selectionStart : source.length
    const end = ta ? ta.selectionEnd : source.length
    const before = source.slice(0, start)
    const after = source.slice(end)
    const needsNl = before && !before.endsWith('\n') ? '\n' : ''
    const next = `${before}${needsNl}${block}\n${after}`
    updateMarkdown(next)
    setTimeout(() => { if (ta) { const p = (before + needsNl + block + '\n').length; ta.focus(); ta.setSelectionRange(p, p) } }, 0)
  }

  function wrapSelection(beforeMarker, afterMarker) {
    const ta = editorRef.current
    if (!ta) return
    const source = markdownRef.current
    const start = ta.selectionStart
    const end = ta.selectionEnd
    const selected = source.slice(start, end)
    const replacement = `${beforeMarker}${selected}${afterMarker}`
    const next = `${source.slice(0, start)}${replacement}${source.slice(end)}`
    updateMarkdown(next)
    requestAnimationFrame(() => {
      ta.focus()
      if (selected) ta.setSelectionRange(start + beforeMarker.length, start + beforeMarker.length + selected.length)
      else {
        const caret = start + beforeMarker.length
        ta.setSelectionRange(caret, caret)
      }
    })
  }

  function runLatexCleanup() {
    const result = cleanupLatexBlocks(markdownRef.current)
    if (result.changed) {
      const ta = editorRef.current
      const start = ta?.selectionStart ?? 0
      const end = ta?.selectionEnd ?? start
      updateMarkdown(result.value)
      requestAnimationFrame(() => {
        if (!ta) return
        ta.focus()
        ta.setSelectionRange(Math.min(start, result.value.length), Math.min(end, result.value.length))
      })
    }
  }

  async function deleteNote(event, id) {
    event.stopPropagation()
    const note = notes.find(item => Number(item.id) === Number(id))
    if (!note) return
    const requestDelete = () => { setError(''); setNoteDeleteDialog(note) }
    if (Number(noteIdRef.current) === Number(id) && dirtyRef.current) {
      setConfirmAction({ kind: 'navigate', action: requestDelete })
      return
    }
    requestDelete()
  }

  async function confirmDeleteNote() {
    const note = noteDeleteDialog
    if (!note) return false
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/notes/${note.id}`, { method: 'DELETE' })
      if (!response.ok) throw new Error('Could not delete note')
      if (Number(noteIdRef.current) === Number(note.id)) newDocument()
      await loadNotes()
      return true
    } catch (e) {
      setError(e.message)
      return false
    } finally {
      setBusy(false)
    }
  }

  function newDocument() {
    const nextDraftId = createDraftId()
    draftIdRef.current = nextDraftId
    setDraftId(nextDraftId)
    resetDocumentState('', nextNoteName(preferences, notes), null, false)
    dirtyRef.current = false
    setError('')
  }

  function openDocument(item) {
    const openedAt = new Date().toISOString().replace('T', ' ').slice(0, 19)
    setNotes(previous => previous.map(note => Number(note.id) === Number(item.id) ? { ...note, last_opened_at: openedAt } : note))
    fetch(`/api/notes/${item.id}/open`, { method: 'POST' }).catch(() => {})
    resetDocumentState(item.markdown, item.title.replace(/\.md$/i, ''), item.note_id || item.id, true)
    setError('')
  }

  function openMarkdownText(contents, name) {
    const nextDraftId = createDraftId()
    draftIdRef.current = nextDraftId
    setDraftId(nextDraftId)
    resetDocumentState(contents, name.replace(/\.(md|markdown)$/i, ''), null, false)
    dirtyRef.current = true
    setError('')
  }

  async function openMarkdownFile(file) {
    try {
      const contents = await file.text()
      requestDocumentChange(() => openMarkdownText(contents, file.name))
    } catch (error) {
      setError(`Could not read ${file.name}: ${error.message}`)
    }
  }

  async function uploadPastedImages(files) {
    if (files.length > 5) throw new Error('Paste up to five images at a time.')
    const scope = noteIdRef.current != null
      ? { note_id: noteIdRef.current }
      : { draft_id: draftIdRef.current }
    for (const file of files) {
      if (file.size > 8 * 1024 * 1024) throw new Error('Each pasted image must be 8 MB or smaller.')
    }
    const references = []
    for (const file of files) {
      const mimeType = file.type.toLowerCase()
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)) continue
      const bytes = new Uint8Array(await file.arrayBuffer())
      let binary = ''
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)))
      }
      const response = await fetch('/api/assets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: btoa(binary), mime_type: mimeType, filename: file.name || null, ...scope }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.detail || 'Could not store the clipboard image.')
      references.push(result.id)
    }
    const scopeChanged = scope.note_id != null
      ? Number(noteIdRef.current) !== Number(scope.note_id)
      : noteIdRef.current != null || draftIdRef.current !== scope.draft_id
    if (scopeChanged) throw new Error('The note changed while the image was being stored. Paste the image again in the current note.')
    return references
  }

  async function uploadReferenceStyle(file, name) {
    if (!file || !file.name.toLowerCase().endsWith('.docx')) throw new Error('Choose a .docx Word template.')
    if (file.size > 20 * 1024 * 1024) throw new Error('DOCX templates must be 20 MB or smaller.')
    const bytes = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)))
    }
    const response = await fetch('/api/reference-styles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, filename: file.name, data: btoa(binary) }),
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(result.detail || 'Could not install this reference template.')
    await loadStyles()
    return result
  }

  async function renameReferenceStyle(styleId, name) {
    const response = await fetch(`/api/reference-styles/${encodeURIComponent(styleId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(result.detail || 'Could not rename this reference template.')
    await loadStyles()
    return result
  }

  async function deleteReferenceStyle(styleId) {
    const response = await fetch(`/api/reference-styles/${encodeURIComponent(styleId)}`, { method: 'DELETE' })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(result.detail || 'Could not delete this reference template.')
    await loadStyles()
    return true
  }

  async function notesRequest(url, options, success) {
    setError('')
    try {
      const response = await fetch(url, options)
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || 'Could not update notes')
      await success?.(response)
      return true
    } catch (e) { setError(e.message) }
    return false
  }

  async function toggleStar(item) {
    await notesRequest(`/api/notes/${item.id}/star`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ starred: !item.starred }) }, async () => loadNotes())
  }

  async function moveNote(item, folderId) {
    await notesRequest(`/api/notes/${item.id}/folder`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder_id: folderId }) }, async () => loadNotes())
  }

  function createFolder(parentId) {
    setError('')
    setFolderDialog({ parentId })
  }

  function renameFolder(folder) {
    setError('')
    setFolderDialog({ folder, parentId: folder.parent_id ?? null })
  }

  async function submitFolderDialog(name) {
    const folder = folderDialog?.folder
    let parentId = folderDialog?.parentId ?? null
    if (folder) {
      return notesRequest(`/api/folders/${folder.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, parent_id: parentId }),
      }, loadFolders)
    }

    const segments = name.split('/').map(segment => segment.trim()).filter(Boolean)
    if (!segments.length) {
      setError('Enter a folder name.')
      return false
    }
    setError('')
    try {
      const initialResponse = await fetch('/api/folders')
      if (!initialResponse.ok) throw new Error('Could not load folders')
      const knownFolders = await initialResponse.json()
      const expandIds = []
      for (const segment of segments) {
        let target = knownFolders.find(item => (item.parent_id ?? null) === parentId && item.name.toLocaleLowerCase() === segment.toLocaleLowerCase())
        if (!target) {
          const response = await fetch('/api/folders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: segment, parent_id: parentId }),
          })
          if (!response.ok) {
            const detail = (await response.json().catch(() => ({}))).detail
            if (response.status === 409) {
              const refreshed = await fetch('/api/folders')
              if (refreshed.ok) {
                const latestFolders = await refreshed.json()
                knownFolders.splice(0, knownFolders.length, ...latestFolders)
                target = knownFolders.find(item => (item.parent_id ?? null) === parentId && item.name.toLocaleLowerCase() === segment.toLocaleLowerCase())
              }
            }
            if (!target) throw new Error(detail || 'Could not create folder')
          } else {
            target = await response.json()
            knownFolders.push(target)
          }
        }
        if (parentId != null) expandIds.push(parentId)
        parentId = target.id
      }
      await loadFolders()
      if (expandIds.length) document.dispatchEvent(new CustomEvent('mdtodocx-expand-folder', { detail: expandIds }))
      return true
    } catch (e) {
      setError(e.message)
      return false
    }
  }

  async function moveFolder(folder, parentId) {
    await notesRequest(`/api/folders/${folder.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: folder.name, parent_id: parentId }) }, loadFolders)
  }

  async function deleteFolder(folder) {
    setError('')
    setFolderDeleteDialog(folder)
  }

  async function confirmDeleteFolder() {
    const folder = folderDeleteDialog
    if (!folder) return false
    const deleted = await notesRequest(`/api/folders/${folder.id}`, { method: 'DELETE' }, async () => { await loadFolders(); await loadNotes() })
    return deleted
  }

  function toggleSidebar() {
    setSidebarCollapsed(value => {
      const next = !value
      localStorage.setItem('mdtodocx-sidebar-collapsed', String(next))
      return next
    })
  }

  async function signOut() {
    await endSession()
    setNotes([])
    setFolders([])
  }

  function syncScroll(event) {
    if (!liveScroll || outlineJumpRef.current) return
    const source = event.currentTarget
    const target = source === editorRef.current ? previewRef.current : editorRef.current
    if (!target) return
    const sourceMax = source.scrollHeight - source.clientHeight
    const targetMax = target.scrollHeight - target.clientHeight
    target.scrollTop = sourceMax > 0 ? (source.scrollTop / sourceMax) * targetMax : 0
  }

  function selectOutlineHeading(item) {
    outlineJumpRef.current = true
    window.clearTimeout(outlineJumpTimerRef.current)
    outlineJumpTimerRef.current = window.setTimeout(() => { outlineJumpRef.current = false }, 500)
    editorScrollToOffsetRef.current?.(item.start)

    const scrollPreviewToHeading = () => {
      const article = previewRef.current
      if (!article) return
      const matching = Array.from(article.querySelectorAll('h1, h2, h3, h4, h5, h6')).filter(heading => {
        const text = (heading.textContent || '').replace(/^#+\s*|\s*#+$/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
        return heading.tagName.toLowerCase() === `h${item.level}` && text === item.title.replace(/\s+/g, ' ').trim().toLowerCase()
      })
      const heading = matching[item.occurrence] || matching[0]
      if (!heading) return
      const articleTop = article.getBoundingClientRect().top
      const headingTop = heading.getBoundingClientRect().top
      article.scrollTo({ top: article.scrollTop + headingTop - articleTop - 12, behavior: 'smooth' })
    }
    requestAnimationFrame(() => requestAnimationFrame(scrollPreviewToHeading))
  }

  if (!authChecked) return null
  if (!user) {
    return (
      <>
        <AuthScreen onLogin={setUser} />
        {confirmAction?.kind === 'close' && (
          <CloseDraftDialog
            onStayOpen={() => setConfirmAction(null)}
            onCloseApp={confirmDiscardAndContinue}
          />
        )}
      </>
    )
  }

  const exporting = exportFeedback?.status === 'exporting'
  const canExport = Boolean(markdown.trim())
  const selectedReferenceStyles = preferences.quick_reference_styles
    .map(id => referenceStyles.find(style => style.id === id))
    .filter(Boolean)
  const visibleReferenceStyles = selectedReferenceStyles.length
    ? selectedReferenceStyles
    : referenceStyles.slice(0, 6)

  return (
    <main className={`shell ${sidebarCollapsed ? 'sidebar-is-collapsed' : 'sidebar-is-expanded'} ${maximized ? 'is-maximized' : ''} ${previewFocus ? 'is-preview-focus' : ''}`}>
      <TopBar
        onSave={saveNote}
        onOpenMarkdown={openMarkdownFile}
        onExport={exportDoc}
        busy={busy}
        exporting={exporting}
        canExport={canExport}
      />
      {sessionStatus === 'offline' && <div className="session-reconnect-notice" role="status">Local connection interrupted. Trying to reconnect…</div>}
      <ActivityToast activity={activity} />
      <section className={`app-area ${sidebarCollapsed ? 'sidebar-panel-closed' : 'sidebar-panel-open'}`}>
        <NotesSidebar
          notes={notes}
          folders={folders}
          activeNoteId={noteId}
          collapsed={sidebarCollapsed}
          onToggleCollapsed={toggleSidebar}
          onNew={() => requestDocumentChange(newDocument)}
          onOpen={item => requestDocumentChange(() => openDocument(item))}
          onDelete={deleteNote}
          onToggleStar={toggleStar}
          onMoveNote={moveNote}
          onCreateFolder={createFolder}
          onRenameFolder={renameFolder}
          onMoveFolder={moveFolder}
          onDeleteFolder={deleteFolder}
          user={user}
          onOpenAdmin={() => setAdminOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onSignOut={() => requestDocumentChange(signOut)}
        />

        <div className="main-column">
          <DocumentIntro
            filename={filename}
            onFilenameChange={event => updateFilename(event.target.value)}
            reference={reference}
            referenceStyles={visibleReferenceStyles}
            onReferenceChange={setReference}
          />
          <Workspace
            markdown={markdown}
            onMarkdownChange={event => updateMarkdown(event.target.value)}
            editorRef={editorRef}
            findRange={find.findMatches[find.activeMatch] ?? null}
            onScrollSync={syncScroll}
            scrollToOffsetRef={editorScrollToOffsetRef}
            onPasteImages={uploadPastedImages}
            onPasteError={message => setError(message)}
            maximized={maximized}
            onToggleMaximized={() => setMaximized(value => !value)}
            lineNumbers={preferences.line_numbers_enabled}
            saved={saved}
            saveFeedback={saveFeedback}
            onePane={onePaneLayout}
            previewOnly={previewFocus || singlePanePreview}
            previewFocus={previewFocus}
            onShowPreview={() => setSinglePanePreview(true)}
            onShowEditor={() => setSinglePanePreview(false)}
            onExitPreviewFocus={() => { setPreviewFocus(false); setSinglePanePreview(false) }}
            outlineOpen={outlineOpen}
            onToggleOutline={() => setOutlineOpen(value => !value)}
            onSelectHeading={selectOutlineHeading}
            preview={preview}
            previewRef={previewRef}
            liveScroll={liveScroll}
            onLiveScrollChange={event => setLiveScroll(event.target.checked)}
            onExport={exportDoc}
            busy={busy}
            exporting={exporting}
            canExport={canExport}
          />
        </div>
      </section>
      {error && <div className="error" role="alert">{error}</div>}
      {adminOpen && <AdminPanel onClose={() => setAdminOpen(false)} />}
      {folderDialog && <FolderDialog folder={folderDialog.folder} parentId={folderDialog.parentId} error={error} onCancel={() => setFolderDialog(null)} onSubmit={submitFolderDialog} />}
      {folderDeleteDialog && <FolderDeleteDialog folder={folderDeleteDialog} error={error} onCancel={() => setFolderDeleteDialog(null)} onConfirm={confirmDeleteFolder} />}
      {noteDeleteDialog && <NoteDeleteDialog note={noteDeleteDialog} error={error} onCancel={() => setNoteDeleteDialog(null)} onConfirm={confirmDeleteNote} />}
      {find.findOpen && <FindPopup find={find} />}
      {confirmAction && (
        <UnsavedChangesDialog
          onCancel={() => setConfirmAction(null)}
          onDiscard={confirmDiscardAndContinue}
          onSave={confirmSaveAndContinue}
          saving={saveFeedback?.status === 'saving'}
          closeRequested={confirmAction.kind === 'close'}
        />
      )}
      {preferences.equation_studio_enabled && eqOpen && <EquationHelper onInsert={insertEq} onClose={() => setEqOpen(false)} />}
      {preferences.equation_studio_enabled && !eqOpen && <button className="eq-fab" onClick={() => setEqOpen(true)} title="Open Equation Studio">∑ fx</button>}
      {settingsOpen && <SettingsDialog userId={user?.id} preferences={preferences} referenceStyles={referenceStyles} darkMode={darkMode} onToggleTheme={toggleTheme} onUploadReferenceStyle={uploadReferenceStyle} onRenameReferenceStyle={renameReferenceStyle} onDeleteReferenceStyle={deleteReferenceStyle} onCancel={() => setSettingsOpen(false)} onSave={savePreferences} />}
      {/* <Footer /> */}
    </main>
  )
}
