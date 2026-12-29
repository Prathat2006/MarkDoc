export default function DocumentIntro({ filename, onFilenameChange, reference, referenceStyles, onReferenceChange }) {
  return (
    <section className="intro">
      <div>
        <h1>From plain text<br /><em>to polished pages.</em></h1>
        <p className="subtitle">A focused writing space for turning Markdown into beautiful, editable Word documents.</p>
      </div>
      <div className="doc-info">
        <label>DOCUMENT NAME<span className="doc-name-field"><input value={filename} onChange={onFilenameChange} /><small>.docx</small></span></label>
        <div className="doc-row">
          <span className="doc-info-label">REFERENCE STYLE</span>
          <span className="style-row">
            {referenceStyles.map(style => (
              <button
                key={style.id}
                type="button"
                className={`style-chip${reference === style.id ? ' is-active' : ''}`}
                onClick={() => onReferenceChange(style.id)}
                title={`Export using ${style.name} template`}
              >
                {style.name}
              </button>
            ))}
          </span>
        </div>
        <p>Supports headings, lists, tables, code, links, and LaTeX math.</p>
      </div>
    </section>
  )
}
