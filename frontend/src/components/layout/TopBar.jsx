export default function TopBar({
  onSave,
  onExport,
  busy,
  exporting,
  canExport,
}) {
  return (
    <header className="topbar">
      <div className="top-actions">
        <button className="secondary" onClick={onSave} disabled={busy}>＋ Save note</button>
        <button className="export" onClick={onExport} disabled={busy || exporting || !canExport}>
          <span>↓</span>{exporting ? 'Exporting…' : 'Export to Word'}
        </button>
      </div>
    </header>
  )
}
