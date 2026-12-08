export default function UnsavedChangesDialog({ onCancel, onDiscard, onSave, saving }) {
  return (
    <div className="modal-backdrop" role="presentation">
      <section className="unsaved-dialog" role="alertdialog" aria-modal="true" aria-labelledby="unsaved-title" aria-describedby="unsaved-copy">
        <p className="eyebrow">UNSAVED CHANGES</p>
        <h2 id="unsaved-title">Keep your latest work?</h2>
        <p id="unsaved-copy">This note has changes that have not been saved yet.</p>
        <div className="unsaved-actions">
          <button className="secondary" onClick={onCancel}>Cancel</button>
          <button className="discard-action" onClick={onDiscard} disabled={saving}>Discard</button>
          <button className="export" onClick={onSave}>Save and continue</button>
        </div>
      </section>
    </div>
  )
}
