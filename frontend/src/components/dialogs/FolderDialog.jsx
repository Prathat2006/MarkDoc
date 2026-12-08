import { useEffect, useRef, useState } from 'react'

export default function FolderDialog({ folder, parentId, error, onCancel, onSubmit }) {
  const [name, setName] = useState(folder?.name ?? '')
  const [saving, setSaving] = useState(false)
  const inputRef = useRef(null)
  const cancelRef = useRef(onCancel)
  cancelRef.current = onCancel

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
    const onKeyDown = event => { if (event.key === 'Escape') cancelRef.current() }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  async function submit(event) {
    event.preventDefault()
    const cleaned = name.trim()
    if (!cleaned || saving) return
    setSaving(true)
    const saved = await onSubmit(cleaned)
    setSaving(false)
    if (saved) onCancel()
  }

  return <div className="modal-backdrop folder-dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onCancel() }}>
    <form className="folder-dialog" role="dialog" aria-modal="true" aria-labelledby="folder-dialog-title" onSubmit={submit}>
      <div className="folder-dialog-icon" aria-hidden="true">▱</div>
      <p className="eyebrow">NOTES LIBRARY</p>
      <h2 id="folder-dialog-title">{folder ? 'Rename folder' : parentId ? 'Create subfolder' : 'Create folder'}</h2>
      <p className="folder-dialog-copy">{folder ? 'Choose a clear name for this folder.' : 'Keep related notes organized together. Use / to create nested folders, such as ML2/Notes.'}</p>
      <label className="folder-name-field" htmlFor="folder-name-input">Folder name</label>
      <input ref={inputRef} id="folder-name-input" className="folder-name-input" value={name} onChange={event => setName(event.target.value)} maxLength={500} placeholder={folder ? 'Folder name' : 'e.g. ML2/Notes'} autoComplete="off" />
      {error && <p className="folder-dialog-error" role="alert">{error}</p>}
      <div className="folder-dialog-actions">
        <button type="button" className="secondary" onClick={onCancel} disabled={saving}>Cancel</button>
        <button type="submit" className="folder-create-button" disabled={!name.trim() || saving}>{saving ? 'Saving…' : folder ? 'Save changes' : 'Create folder'}</button>
      </div>
    </form>
  </div>
}
