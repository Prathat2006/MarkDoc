import EditorPanel from './EditorPanel.jsx'
import PreviewPanel from './PreviewPanel.jsx'
import OutlinePanel from './OutlinePanel.jsx'

export default function Workspace({
  markdown,
  onMarkdownChange,
  editorRef,
  findRange,
  onScrollSync,
  maximized,
  onToggleMaximized,
  preview,
  previewRef,
  liveScroll,
  onLiveScrollChange,
  onExport,
  busy,
  exporting,
  canExport,
  lineNumbers,
  saved,
  saveFeedback,
  onePane,
  previewOnly,
  previewFocus,
  onShowPreview,
  onShowEditor,
  onExitPreviewFocus,
  outlineOpen,
  onToggleOutline,
  onSelectHeading,
  scrollToOffsetRef,
  onPasteImages,
  onPasteError,
}) {
  return (
    <div className={`workspace${onePane ? ' is-one-pane' : ''}${previewOnly ? ' is-preview-only' : ''}${outlineOpen ? ' has-outline' : ''}`}>
      {(!onePane || !previewOnly) && <EditorPanel
          markdown={markdown}
          onChange={onMarkdownChange}
          editorRef={editorRef}
          findRange={findRange}
          onScrollSync={onScrollSync}
          maximized={maximized}
          onToggleMaximized={onToggleMaximized}
          lineNumbers={lineNumbers}
          saved={saved}
          saveFeedback={saveFeedback}
          onePane={onePane}
          onShowPreview={onShowPreview}
          outlineOpen={outlineOpen}
          onToggleOutline={onToggleOutline}
          scrollToOffsetRef={scrollToOffsetRef}
          onPasteImages={onPasteImages}
          onPasteError={onPasteError}
        />}

      {!onePane && <div className="divider" />}

      {(!onePane || previewOnly) && <PreviewPanel
        preview={preview}
        previewRef={previewRef}
        onScrollSync={onScrollSync}
        liveScroll={liveScroll}
        onLiveScrollChange={onLiveScrollChange}
        onExport={onExport}
        busy={busy}
        exporting={exporting}
        canExport={canExport}
        onToggleMaximized={onToggleMaximized}
        onePane={onePane}
        previewFocus={previewFocus}
        onShowEditor={onShowEditor}
        onExitPreviewFocus={onExitPreviewFocus}
        outlineOpen={outlineOpen}
        onToggleOutline={onToggleOutline}
      />}
      {outlineOpen && <OutlinePanel markdown={markdown} onSelectHeading={onSelectHeading} onClose={onToggleOutline} />}
    </div>
  )
}
