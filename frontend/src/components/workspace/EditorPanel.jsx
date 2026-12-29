import MarkdownCodeEditor from '../editor/MarkdownCodeEditor.jsx'
import { MdVisibility } from 'react-icons/md'

export default function EditorPanel({ markdown, onChange, editorRef, findRange, onScrollSync, maximized, onToggleMaximized, lineNumbers, saved, saveFeedback, onePane, onShowPreview, scrollToOffsetRef, onPasteImages, onPasteError }) {
  const isSaved = Boolean(saved) && saveFeedback?.status !== 'saving' && saveFeedback?.status !== 'error'
  const status = saveFeedback?.status === 'saving'
    ? 'Saving…'
    : saveFeedback?.status === 'error'
      ? saveFeedback.message
      : saved ? 'Saved' : 'Unsaved changes'

  return (
    <div className="panel editor-panel">
      <div className="panel-head">
        <span><b className={`dot status-light ${isSaved ? 'is-saved' : 'is-unsaved'}`} title={status} aria-hidden="true" /> Markdown</span>
        <span className="head-tools">
          <span className={`editor-save-status${saveFeedback?.status === 'saving' ? ' is-saving' : ''}${saveFeedback?.status === 'error' ? ' is-error' : ''}`} role="status" aria-live="polite">{status}</span>
          <span className="hint">{markdown.length.toLocaleString()} characters</span>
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
