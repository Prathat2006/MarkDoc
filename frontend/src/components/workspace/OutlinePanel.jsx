import { useMemo } from 'react'
import { MdClose, MdOutlineBookmark } from 'react-icons/md'
import { createMarkdownOutline } from '../../lib/markdownOutline.js'

function OutlineItems({ items, onSelect }) {
  return <ol className="outline-list">
    {items.map(item => <li key={item.id}>
      <button className={`outline-item outline-level-${item.level}`} onClick={() => onSelect(item)} title={item.title}>
        <span className="outline-bookmark" aria-hidden="true"><MdOutlineBookmark /></span>
        <span>{item.title}</span>
      </button>
      {item.children.length > 0 && <OutlineItems items={item.children} onSelect={onSelect} />}
    </li>)}
  </ol>
}

export default function OutlinePanel({ markdown, onSelectHeading, onClose }) {
  const outline = useMemo(() => createMarkdownOutline(markdown), [markdown])

  return <aside className="outline-panel" aria-label="Document outline">
    <header className="outline-header">
      <span><MdOutlineBookmark aria-hidden="true" /> Outline <small>{outline.length ? 'Headings' : 'No headings'}</small></span>
      <button className="icon-button" onClick={onClose} aria-label="Close outline" title="Close outline"><MdClose /></button>
    </header>
    <nav className="outline-nav" aria-label="Document headings">
      {outline.length
        ? <OutlineItems items={outline} onSelect={onSelectHeading} />
        : <p className="outline-empty">Add Markdown headings to build an outline.</p>}
    </nav>
  </aside>
}
