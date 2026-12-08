import { useEffect, useRef, useState } from 'react'
import { MdOutlineDescription } from 'react-icons/md'

export default function NoteDeleteDialog({ note, error, onCancel, onConfirm }) {
  const [deleting, setDeleting] = useState(false)
  const cancelRef = useRef(onCancel)
  cancelRef.current = onCancel

  useEffect(() => {
    const onKeyDown = event => { if (event.key === 'Escape' && !deleting) cancelRef.current() }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [deleting])

  async function confirm() {
    if (deleting) return
    setDeleting(true)
    const deleted = await onConfirm()
    setDeleting(false)
    if (deleted) onCancel()
  }

  return <div className="modal-backdrop folder-delete-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !deleting) onCancel() }}>
    <section className="folder-delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="note-delete-title" aria-describedby="note-delete-copy">
      <div className="folder-delete-icon"><MdOutlineDescription aria-hidden="true" /></div>
      <p className="eyebrow">NOTE ACTION</p>
      <h2 id="note-delete-title">Delete “{note.title}”?</h2>
      <p id="note-delete-copy">This note will be permanently deleted.</p>
      {error && <p className="folder-dialog-error" role="alert">{error}</p>}
      <div className="folder-delete-actions">
        <button className="secondary" onClick={onCancel} disabled={deleting}>Keep note</button>
        <button className="folder-delete-confirm" onClick={confirm} disabled={deleting}>{deleting ? 'Deleting…' : 'Delete note'}</button>
      </div>
    </section>
  </div>
}
