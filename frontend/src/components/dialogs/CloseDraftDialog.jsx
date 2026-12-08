export default function CloseDraftDialog({ onStayOpen, onCloseApp }) {
  return (
    <div className="modal-backdrop" role="presentation">
      <section className="unsaved-dialog" role="alertdialog" aria-modal="true" aria-labelledby="draft-close-title">
        <p className="eyebrow">LOCAL DRAFT</p>
        <h2 id="draft-close-title">Close MarkDoc?</h2>
        <p>Your current draft is stored on this device, but it has not been saved to a note.</p>
        <div className="unsaved-actions">
          <button className="secondary" onClick={onStayOpen}>Stay open</button>
          <button className="export" onClick={onCloseApp}>Close app</button>
        </div>
      </section>
    </div>
  )
}
