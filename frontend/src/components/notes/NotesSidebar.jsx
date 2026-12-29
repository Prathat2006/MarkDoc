import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MdAdd, MdAdminPanelSettings, MdExpandMore, MdKeyboardArrowRight, MdLogout, MdOutlineDescription, MdOutlineFolderOpen, MdPersonOutline, MdSettings } from 'react-icons/md'
import Brand from '../brand/Brand.jsx'

function dateLabel(value) {
  if (!value) return ''
  const date = new Date(`${value.replace(' ', 'T')}Z`)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function noteTimestamp(note) {
  return note.last_opened_at || note.updated_at || note.created_at || ''
}

export default function NotesSidebar({
  notes, folders, activeNoteId, collapsed, onToggleCollapsed, onNew, onOpen, onDelete,
  onToggleStar, onMoveNote, onCreateFolder, onRenameFolder, onMoveFolder, onDeleteFolder,
  user, onOpenAdmin, onOpenSettings, onSignOut,
}) {
  const [view, setView] = useState('all')
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState(() => new Set())
  const [folderMenu, setFolderMenu] = useState(null)
  const [noteMenu, setNoteMenu] = useState(null)
  const [accountSection, setAccountSection] = useState(null)
  const [dropTarget, setDropTarget] = useState(null)
  const folderMenuRef = useRef(null)
  const noteMenuRef = useRef(null)
  const noteDragRef = useRef(null)
  const suppressNoteClickRef = useRef(false)
  const initializedFolders = useRef(false)

  useEffect(() => {
    const targetAtPoint = (x, y) => {
      const element = document.elementFromPoint(x, y)
      const folder = element?.closest('[data-drop-folder-id]')
      if (folder) return { kind: 'folder', id: Number(folder.dataset.dropFolderId) }
      if (element?.closest('[data-drop-general]')) return { kind: 'general', id: null }
      return null
    }
    const move = event => {
      const drag = noteDragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      if (!drag.active && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 7) return
      drag.active = true
      drag.target = targetAtPoint(event.clientX, event.clientY)
      const nextTarget = drag.target?.kind === 'folder' ? `folder-${drag.target.id}` : drag.target?.kind || null
      setDropTarget(current => current === nextTarget ? current : nextTarget)
      event.preventDefault()
    }
    const finish = event => {
      const drag = noteDragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      if (drag.active) {
        suppressNoteClickRef.current = true
        window.setTimeout(() => { suppressNoteClickRef.current = false }, 0)
        const target = targetAtPoint(event.clientX, event.clientY)
        if (target?.kind === 'folder' && Number(drag.note.folder_id) !== target.id) {
          onMoveNote(drag.note, target.id)
          setExpanded(previous => new Set([...previous, target.id]))
        } else if (target?.kind === 'general' && drag.note.folder_id != null) {
          onMoveNote(drag.note, null)
        }
      }
      noteDragRef.current = null
      setDropTarget(null)
    }
    const cancel = event => {
      if (noteDragRef.current?.pointerId !== event.pointerId) return
      noteDragRef.current = null
      setDropTarget(null)
    }
    document.addEventListener('pointermove', move, { passive: false })
    document.addEventListener('pointerup', finish)
    document.addEventListener('pointercancel', cancel)
    return () => {
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerup', finish)
      document.removeEventListener('pointercancel', cancel)
    }
  }, [onMoveNote])

  useEffect(() => {
    const expandParents = event => setExpanded(previous => new Set([
      ...previous,
      ...(Array.isArray(event.detail) ? event.detail.map(Number) : [Number(event.detail)]),
    ]))
    document.addEventListener('mdtodocx-expand-folder', expandParents)
    return () => document.removeEventListener('mdtodocx-expand-folder', expandParents)
  }, [])

  useEffect(() => {
    if (!initializedFolders.current && folders.length) {
      initializedFolders.current = true
      setExpanded(new Set(folders.map(folder => Number(folder.id))))
    }
  }, [folders])

  useEffect(() => {
    if (!folderMenu && !noteMenu) return undefined
    const dismiss = event => {
      if (event.type === 'keydown' && event.key === 'Escape') {
        setFolderMenu(null)
        setNoteMenu(null)
      }
      if (event.type === 'mousedown') {
        if (folderMenu && !folderMenuRef.current?.contains(event.target)) setFolderMenu(null)
        if (noteMenu && !noteMenuRef.current?.contains(event.target)) setNoteMenu(null)
      }
      if (event.type === 'scroll' || event.type === 'resize') {
        setFolderMenu(null)
        setNoteMenu(null)
      }
    }
    document.addEventListener('mousedown', dismiss)
    document.addEventListener('keydown', dismiss)
    document.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('mousedown', dismiss)
      document.removeEventListener('keydown', dismiss)
      document.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [folderMenu, noteMenu])

  const tree = useMemo(() => {
    const directLatest = new Map()
    for (const note of notes) {
      if (note.folder_id == null) continue
      const key = Number(note.folder_id)
      const ts = noteTimestamp(note)
      if (!directLatest.has(key) || ts > directLatest.get(key)) {
        directLatest.set(key, ts)
      }
    }
    const makeTree = (parentId = null) => folders
      .filter(item => (item.parent_id ?? null) === parentId)
      .map(item => {
        const children = makeTree(item.id)
        let latestActivity = directLatest.get(Number(item.id)) || ''
        for (const child of children) {
          if (child.latestActivity > latestActivity) latestActivity = child.latestActivity
        }
        return { ...item, children, latestActivity }
      })
      .sort((a, b) => {
        const cmp = b.latestActivity.localeCompare(a.latestActivity)
        if (cmp !== 0) return cmp
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      })
    return makeTree()
  }, [folders, notes])

  const visibleNotes = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    let result = notes.filter(note => {
      if (view === 'starred' && !note.starred) return false
      return !needle || `${note.title}\n${note.markdown}`.toLocaleLowerCase().includes(needle)
    })
    if (view === 'recent') result = [...result].sort((a, b) => (b.last_opened_at || b.updated_at || '').localeCompare(a.last_opened_at || a.updated_at || ''))
    return result
  }, [notes, query, view])

  function openFolderMenu(event, folder) {
    event.stopPropagation()
    setNoteMenu(null)
    const rect = event.currentTarget.getBoundingClientRect()
    const width = Math.min(220, window.innerWidth - 20)
    const estimatedHeight = 236
    const left = Math.max(10, Math.min(rect.right - width, window.innerWidth - width - 10))
    const below = rect.bottom + 6
    const top = below + estimatedHeight <= window.innerHeight - 10 ? below : Math.max(10, rect.top - estimatedHeight - 6)
    setFolderMenu({ folder, top, left })
  }

  function openNoteMenu(event, note) {
    event.stopPropagation()
    setFolderMenu(null)
    const rect = event.currentTarget.getBoundingClientRect()
    const width = Math.min(220, window.innerWidth - 20)
    const estimatedHeight = 148
    const left = Math.max(10, Math.min(rect.right - width, window.innerWidth - width - 10))
    const below = rect.bottom + 6
    const top = below + estimatedHeight <= window.innerHeight - 10 ? below : Math.max(10, rect.top - estimatedHeight - 6)
    setNoteMenu(current => current?.noteId === note.id ? null : { noteId: note.id, top, left })
  }

  function folderLabel(folderId) {
    const names = []
    let folder = folders.find(item => Number(item.id) === Number(folderId))
    while (folder) {
      names.unshift(folder.name)
      folder = folder.parent_id == null ? null : folders.find(item => Number(item.id) === Number(folder.parent_id))
    }
    return names.join(' / ')
  }

  function toggleFolder(id) {
    setExpanded(previous => {
      const next = new Set(previous)
      if (next.has(Number(id))) next.delete(Number(id))
      else next.add(Number(id))
      return next
    })
  }

  function renderNote(item, depth = 0) {
    return <div className={`side-item ${Number(activeNoteId) === Number(item.id) ? 'selected' : ''}`} style={{ '--note-depth': depth }} key={item.id}>
      <button className="side-open" onPointerDown={event => {
        if (event.button !== 0) return
        noteDragRef.current = { note: item, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, active: false }
      }} onClick={event => {
        if (suppressNoteClickRef.current) {
          suppressNoteClickRef.current = false
          event.preventDefault()
          return
        }
        onOpen(item)
      }}>
        <strong>{item.title}</strong><small>{dateLabel(item.updated_at)}</small>
      </button>
      <button className={`note-star ${item.starred ? 'is-starred' : ''}`} onClick={() => onToggleStar(item)} title={item.starred ? 'Remove from starred' : 'Add to starred'} aria-label={item.starred ? `Unstar ${item.title}` : `Star ${item.title}`}>{item.starred ? '★' : '☆'}</button>
      <button className="folder-menu-trigger note-menu-trigger" onClick={event => openNoteMenu(event, item)} aria-label={`More actions for ${item.title}`} aria-haspopup="menu" aria-expanded={noteMenu?.noteId === item.id}>•••</button>
    </div>
  }

  function renderFolder(folder, depth = 0) {
    const isExpanded = expanded.has(Number(folder.id))
    const directNotes = visibleNotes.filter(note => Number(note.folder_id) === Number(folder.id))
    return <div className="folder-tree-node" key={folder.id}>
      <div className={`folder-row ${dropTarget === `folder-${folder.id}` ? 'drag-over' : ''}`} style={{ '--folder-depth': depth }} data-drop-folder-id={folder.id} onDragEnter={event => { event.preventDefault(); event.stopPropagation(); setDropTarget(`folder-${folder.id}`) }} onDragOver={event => { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; setDropTarget(`folder-${folder.id}`) }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget)) setDropTarget(null) }} onDrop={event => {
          event.preventDefault()
          event.stopPropagation()
          const noteId = Number(event.dataTransfer.getData('text/plain') || event.dataTransfer.getData('application/x-markdoc-note'))
          const note = notes.find(item => Number(item.id) === noteId)
          if (note && Number(note.folder_id) !== Number(folder.id)) {
            onMoveNote(note, Number(folder.id))
            setExpanded(previous => new Set([...previous, Number(folder.id)]))
          }
          setDropTarget(null)
        }}>
        <button className={`folder-select ${dropTarget === `folder-${folder.id}` ? 'drag-over' : ''}`} onClick={() => toggleFolder(folder.id)} title={`${isExpanded ? 'Collapse' : 'Expand'} ${folder.name} · Drop a note here to move it`} aria-expanded={isExpanded}>
          {isExpanded ? <MdExpandMore className="folder-disclosure-icon" aria-hidden="true" /> : <MdKeyboardArrowRight className="folder-disclosure-icon" aria-hidden="true" />}
          <MdOutlineFolderOpen className="folder-icon" aria-hidden="true" /><span className="folder-name">{folder.name}</span>
        </button>
        <button className="folder-menu-trigger" onClick={event => openFolderMenu(event, folder)} aria-label={`More options for ${folder.name}`} aria-haspopup="menu" aria-expanded={folderMenu?.folder.id === folder.id}>•••</button>
      </div>
      {isExpanded && <div className="folder-contents">
        {directNotes.map(item => renderNote(item, depth + 1))}
        {folder.children.map(child => renderFolder(child, depth + 1))}
      </div>}
    </div>
  }

  const generalNotes = visibleNotes.filter(note => note.folder_id == null)

  function openAccountSection(section) {
    if (collapsed) onToggleCollapsed()
    setAccountSection(current => current === section ? null : section)
  }

  const activeMenuNote = noteMenu ? notes.find(item => Number(item.id) === Number(noteMenu.noteId)) : null

  return <>
    <aside className={`sidebar-combined ${collapsed ? 'is-collapsed' : 'is-expanded'}`}>
    <div className="sidebar-brand" onClick={onToggleCollapsed} role="button" tabIndex={0} onKeyDown={event => (event.key === 'Enter' || event.key === ' ') && onToggleCollapsed()} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}><Brand /></div>
    <nav className="sidebar-rail" aria-label="Sidebar shortcuts">
      <button className={`rail-button ${!collapsed ? 'active' : ''}`} onClick={onToggleCollapsed} title={collapsed ? 'Open notes sidebar' : 'Close notes sidebar'} aria-label={collapsed ? 'Open notes sidebar' : 'Close notes sidebar'}>
        <MdOutlineDescription aria-hidden="true" />
      </button>
      <button className="rail-button" onClick={() => { setView('all'); if (collapsed) onToggleCollapsed() }} title="Open folders" aria-label="Open folders">
        <MdOutlineFolderOpen aria-hidden="true" />
      </button>
      <button className="rail-button" onClick={onNew} title="New note" aria-label="New note">
        <MdAdd aria-hidden="true" />
      </button>
      <span className="rail-spacer" />
      <button className="rail-button rail-account-button" onClick={() => openAccountSection('profile')} title="Profile" aria-label="Profile"><MdPersonOutline aria-hidden="true" /></button>
      <button className="rail-button rail-account-button" onClick={onOpenSettings} title="Settings" aria-label="Settings"><MdSettings aria-hidden="true" /></button>
    </nav>
    {!collapsed && <div className="sidebar">
      <div className="sidebar-heading"><strong>Notes <span>{notes.length}</span></strong>
        <button className="sidebar-collapse" onClick={onToggleCollapsed} title="Hide notes sidebar" aria-label="Hide notes sidebar">‹</button>
      </div>
        <button className="new-doc" onClick={onNew}>＋ New note</button>
        <label className="note-search"><span aria-hidden="true">⌕</span><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search notes…" aria-label="Search notes" /></label>
        <nav className="notes-nav" aria-label="Note views">
          <button className={view === 'all' ? 'active' : ''} onClick={() => setView('all')}>▤ <span>All chats</span><small>{notes.length}</small></button>
          <button className={view === 'recent' ? 'active' : ''} onClick={() => setView('recent')}>◷ <span>Recent</span></button>
          <button className={view === 'starred' ? 'active' : ''} onClick={() => setView('starred')}>☆ <span>Starred</span></button>
        </nav>
        <div className="folder-heading"><span>Folders</span><button onClick={() => onCreateFolder(null)} title="Create folder" aria-label="Create folder">＋</button></div>
        <div className="sidebar-library">
          {tree.map(folder => renderFolder(folder))}
          <section className={`general-section ${dropTarget === 'general' ? 'drag-over' : ''}`} data-drop-general="true" aria-label="General notes" onDragEnter={event => { event.preventDefault(); setDropTarget('general') }} onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropTarget('general') }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget)) setDropTarget(null) }} onDrop={event => {
            event.preventDefault()
            const noteId = Number(event.dataTransfer.getData('text/plain') || event.dataTransfer.getData('application/x-markdoc-note'))
            const note = notes.find(item => Number(item.id) === noteId)
            if (note && note.folder_id != null) onMoveNote(note, null)
            setDropTarget(null)
          }}>
            <div className="general-label">General</div>
            <div className="general-note-list">{generalNotes.map(item => renderNote(item))}</div>
          </section>
          {visibleNotes.length === 0 && <p className="empty">{query ? 'No matching notes.' : view === 'starred' ? 'No starred notes yet.' : 'No notes yet.'}</p>}
        </div>
        <div className="sidebar-account">
          <button className={`sidebar-account-row ${accountSection === 'profile' ? 'active' : ''}`} onClick={() => setAccountSection(accountSection === 'profile' ? null : 'profile')}><MdPersonOutline aria-hidden="true" /><span>Profile</span></button>
          {accountSection === 'profile' && <div className="sidebar-account-panel"><strong>{user.email || user.username}</strong>{user.is_admin && <button onClick={onOpenAdmin}><MdAdminPanelSettings aria-hidden="true" /> Admin</button>}<button onClick={onSignOut}><MdLogout aria-hidden="true" /> Log out</button></div>}
          <button className="sidebar-account-row" onClick={onOpenSettings}><MdSettings aria-hidden="true" /><span>Settings</span></button>
        </div>
    </div>}
    </aside>
    {folderMenu && createPortal(
      <div className="folder-menu-popover" ref={folderMenuRef} role="menu" style={{ top: folderMenu.top, left: folderMenu.left }}>
        <div className="folder-menu-title"><MdOutlineFolderOpen aria-hidden="true" /><span>{folderMenu.folder.name}</span></div>
        <button role="menuitem" onClick={() => { const folder = folderMenu.folder; setFolderMenu(null); onCreateFolder(folder.id) }}>＋ Add subfolder</button>
        <button role="menuitem" onClick={() => { const folder = folderMenu.folder; setFolderMenu(null); onRenameFolder(folder) }}>Rename folder</button>
        <label>Move folder to<select value={folderMenu.folder.parent_id ?? ''} onChange={event => { const parentId = event.target.value ? Number(event.target.value) : null; const folder = folderMenu.folder; setFolderMenu(null); onMoveFolder(folder, parentId) }}>
          <option value="">Top level</option>{folders.filter(item => item.id !== folderMenu.folder.id).map(item => <option key={item.id} value={item.id}>{folderLabel(item.id)}</option>)}
        </select></label>
        <div className="folder-menu-divider" />
        <button className="danger-action" role="menuitem" onClick={() => { const folder = folderMenu.folder; setFolderMenu(null); onDeleteFolder(folder) }}>Delete folder…</button>
      </div>, document.body
    )}
    {noteMenu && activeMenuNote && createPortal(
      <div className="folder-menu-popover note-menu-popover" ref={noteMenuRef} role="menu" style={{ top: noteMenu.top, left: noteMenu.left }}>
        <div className="folder-menu-title"><MdOutlineDescription aria-hidden="true" /><span>{activeMenuNote.title}</span></div>
        <label>Move to<select value={activeMenuNote.folder_id ?? ''} onChange={event => {
          const targetFolder = event.target.value ? Number(event.target.value) : null
          setNoteMenu(null)
          onMoveNote(activeMenuNote, targetFolder)
        }}><option value="">General</option>{folders.map(folder => <option key={folder.id} value={folder.id}>{folderLabel(folder.id)}</option>)}</select></label>
        <div className="folder-menu-divider" />
        <button className="danger-action" role="menuitem" onClick={event => {
          const targetId = activeMenuNote.id
          setNoteMenu(null)
          onDelete(event, targetId)
        }}>Delete note</button>
      </div>, document.body
    )}
  </>
}
