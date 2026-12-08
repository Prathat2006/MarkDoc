import { useEffect, useRef, useState } from 'react'
import { MdOutlineFolderOpen } from 'react-icons/md'

export default function FolderDeleteDialog({ folder, error, onCancel, onConfirm }) {
  const [deleting, setDeleting] = useState(false)
  const cancelRef = useRef(onCancel)
  cancelRef.current = onCancel
  useEffect(() => {
    const onKeyDown = event => { if (event.key === 'Escape') cancelRef.current() }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  async function confirm() {
    if (deleting) return
    setDeleting(true)
    const deleted = await onConfirm()
    setDeleting(false)
    if (deleted) onCancel()
  }

  return <div className="modal-backdrop folder-delete-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !deleting) onCancel() }}>
    <section className="folder-delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="folder-delete-title" aria-describedby="folder-delete-copy">
      <div className="folder-delete-icon"><MdOutlineFolderOpen aria-hidden="true" /></div>
      <p className="eyebrow">FOLDER ACTION</p>
      <h2 id="folder-delete-title">Delete “{folder.name}”?</h2>
      <p id="folder-delete-copy">This folder, its nested folders, and all notes inside them will be permanently deleted.</p>
      {error && <p className="folder-dialog-error" role="alert">{error}</p>}
      <div className="folder-delete-actions">
        <button className="secondary" onClick={onCancel} disabled={deleting}>Keep folder</button>
        <button className="folder-delete-confirm" onClick={confirm} disabled={deleting}>{deleting ? 'Deleting…' : 'Delete folder'}</button>
      </div>
    </section>
  </div>
}
