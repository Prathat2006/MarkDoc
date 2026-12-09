import { useRef } from 'react'
import { MdFolderOpen } from 'react-icons/md'

export default function TopBar({
  onSave,
  onOpenMarkdown,
  onExport,
  busy,
  exporting,
  canExport,
}) {
  const markdownFileRef = useRef(null)

  return (
    <header className="topbar">
      <div className="top-actions">
        <input ref={markdownFileRef} className="markdown-file-input" type="file" accept=".md,.markdown,text/markdown,text/plain" onChange={event => {
          const file = event.target.files?.[0]
          if (file) onOpenMarkdown(file)
          event.target.value = ''
        }} aria-label="Choose a Markdown file" />
        <button className="secondary open-markdown" onClick={() => markdownFileRef.current?.click()} disabled={busy} title="Open a Markdown file"><MdFolderOpen aria-hidden="true" /> Open .md</button>
        <button className="secondary" onClick={onSave} disabled={busy}>＋ Save note</button>
        <button className="export" onClick={onExport} disabled={busy || exporting || !canExport}>
          <span>↓</span>{exporting ? 'Exporting…' : 'Export to Word'}
        </button>
      </div>
    </header>
  )
}
