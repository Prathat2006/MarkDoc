export default function UnsavedChangesDialog({ onCancel, onDiscard, onSave, saving, closeRequested = false }) {
  return (
    <div className="modal-backdrop" role="presentation">
      <section className="unsaved-dialog" role="alertdialog" aria-modal="true" aria-labelledby="unsaved-title" aria-describedby="unsaved-copy">
        <p className="eyebrow">UNSAVED CHANGES</p>
        <h2 id="unsaved-title">{closeRequested ? 'Close MarkDoc?' : 'Keep your latest work?'}</h2>
        <p id="unsaved-copy">{closeRequested ? 'Save your changes before closing, or close the app and discard them.' : 'This note has changes that have not been saved yet.'}</p>
        <div className="unsaved-actions">
          <button className="secondary" onClick={onCancel}>Cancel</button>
          <button className="discard-action" onClick={onDiscard} disabled={saving}>{closeRequested ? 'Close without saving' : 'Discard'}</button>
          <button className="export" onClick={onSave}>{closeRequested ? 'Save and close' : 'Save and continue'}</button>
        </div>
      </section>
    </div>
  )
}
