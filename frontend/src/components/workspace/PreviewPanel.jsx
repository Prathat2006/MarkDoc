import { MdEditNote, MdFullscreenExit, MdOutlineBookmark } from 'react-icons/md'

export default function PreviewPanel({
  preview,
  previewRef,
  onScrollSync,
  liveScroll,
  onLiveScrollChange,
  onExport,
  busy,
  exporting,
  canExport,
  onToggleMaximized,
  onePane,
  previewFocus,
  onShowEditor,
  onExitPreviewFocus,
  outlineOpen,
  onToggleOutline,
}) {
  return (
    <div className="panel preview-panel">
      <div className="panel-head">
        <span><b className="dot green" /> Preview</span>
        <span className="head-tools">
          {onePane && <button className="mini-export workspace-view-toggle" onClick={previewFocus ? onExitPreviewFocus : onShowEditor} title={previewFocus ? 'Exit full-screen preview' : 'Return to editor'}>{previewFocus ? <MdFullscreenExit aria-hidden="true" /> : <MdEditNote aria-hidden="true" />}{previewFocus ? 'Exit preview' : 'Edit'}</button>}
          <label className="toggle-label">
            <input type="checkbox" checked={liveScroll} onChange={onLiveScrollChange} />
            <span className="toggle" /> Live scroll
          </label>
          <button className={`mini-export workspace-view-toggle outline-toggle${outlineOpen ? ' is-active' : ''}`} onClick={onToggleOutline} aria-pressed={outlineOpen} title={outlineOpen ? 'Hide document outline' : 'Show document outline'}><MdOutlineBookmark aria-hidden="true" /> Outline</button>
          <button className="mini-export" onClick={onExport} disabled={busy || exporting || !canExport} title="Export from preview">↓ Export</button>
          <button className="icon-button" title="Maximize workspace" onClick={onToggleMaximized}>⛶</button>
        </span>
      </div>
      <article ref={previewRef} onScroll={onScrollSync} className="preview" dangerouslySetInnerHTML={preview} />
    </div>
  )
}
