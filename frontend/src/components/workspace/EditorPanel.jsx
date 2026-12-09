import MarkdownCodeEditor from '../editor/MarkdownCodeEditor.jsx'
import { MdOutlineBookmark, MdVisibility } from 'react-icons/md'

export default function EditorPanel({ markdown, onChange, editorRef, findRange, onScrollSync, maximized, onToggleMaximized, lineNumbers, saved, saveFeedback, onePane, onShowPreview, outlineOpen, onToggleOutline, scrollToOffsetRef, onPasteImages, onPasteError }) {
  const status = saveFeedback?.status === 'saving'
    ? 'Saving…'
    : saveFeedback?.status === 'error'
      ? saveFeedback.message
      : saved ? 'Saved' : 'Unsaved changes'

  return (
    <div className="panel editor-panel">
      <div className="panel-head">
        <span><b className="dot blue" /> Markdown</span>
        <span className="head-tools">
          <span className={`editor-save-status${saveFeedback?.status === 'saving' ? ' is-saving' : ''}${saveFeedback?.status === 'error' ? ' is-error' : ''}`} role="status" aria-live="polite">{status}</span>
          <span className="hint">{markdown.length.toLocaleString()} characters</span>
          <button className={`mini-export workspace-view-toggle outline-toggle${outlineOpen ? ' is-active' : ''}`} onClick={onToggleOutline} aria-pressed={outlineOpen} title={outlineOpen ? 'Hide document outline' : 'Show document outline'}><MdOutlineBookmark aria-hidden="true" /> Outline</button>
          {onePane && <button className="mini-export workspace-view-toggle" onClick={onShowPreview} title="Show Markdown preview"><MdVisibility aria-hidden="true" /> Preview</button>}
          <button className="icon-button" title={maximized ? 'Restore workspace' : 'Maximize workspace'} onClick={onToggleMaximized}>⛶</button>
        </span>
      </div>

      {/* Syntax-Highlighted Editor */}
      <MarkdownCodeEditor
        editorRef={editorRef}
        value={markdown}
        findRange={findRange}
        onChange={onChange}
        onScrollSync={onScrollSync}
        lineNumbers={lineNumbers}
        scrollToOffsetRef={scrollToOffsetRef}
        onPasteImages={onPasteImages}
        onPasteError={onPasteError}
      />
    </div>
  )
}
