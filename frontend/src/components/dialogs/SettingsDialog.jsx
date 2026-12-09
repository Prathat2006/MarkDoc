import { useEffect, useMemo, useState } from 'react'
import { MdClose, MdDarkMode, MdKeyboardArrowDown, MdKeyboardArrowUp, MdLightMode } from 'react-icons/md'
import { DEFAULT_PREFERENCES } from '../../hooks/usePreferences.js'

export default function SettingsDialog({ preferences, referenceStyles, darkMode, onToggleTheme, onCancel, onSave }) {
  const [draft, setDraft] = useState(() => ({ ...DEFAULT_PREFERENCES, ...preferences }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const styles = useMemo(() => referenceStyles.map(style => ({ id: style.id, name: style.name })), [referenceStyles])
  const selectedStyles = draft.quick_reference_styles.filter(id => styles.some(style => style.id === id))

  useEffect(() => {
    const closeOnEscape = event => { if (event.key === 'Escape' && !saving) onCancel() }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onCancel, saving])

  function update(key, value) { setDraft(previous => ({ ...previous, [key]: value })) }

  function toggleStyle(id, checked) {
    const selected = draft.quick_reference_styles.filter(style => styles.some(item => item.id === style))
    if (checked && selected.length >= 6) { setError('Choose up to six quick reference styles.'); return }
    if (!checked && selected.length <= 1) { setError('Keep at least one quick reference style selected.'); return }
    setError('')
    setDraft(previous => {
      const latest = previous.quick_reference_styles.filter(style => styles.some(item => item.id === style))
      return { ...previous, quick_reference_styles: checked ? [...latest, id] : latest.filter(style => style !== id) }
    })
  }

  function moveStyle(id, direction) {
    setDraft(previous => {
      const current = previous.quick_reference_styles.filter(style => styles.some(item => item.id === style))
      const index = current.indexOf(id)
      const destination = index + direction
      if (index < 0 || destination < 0 || destination >= current.length) return previous
      ;[current[index], current[destination]] = [current[destination], current[index]]
      return { ...previous, quick_reference_styles: current }
    })
  }

  async function submit(event) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await onSave(draft)
      setSaving(false)
      onCancel()
    } catch (saveError) {
      setError(saveError.message || 'Could not save settings')
      setSaving(false)
    }
  }

  return <div className="modal-backdrop settings-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !saving) onCancel() }}>
    <form className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title" onSubmit={submit}>
      <header className="settings-header"><div><p className="eyebrow">MARKDOC PREFERENCES</p><h2 id="settings-title">Settings</h2></div><button type="button" className="icon-button" onClick={onCancel} aria-label="Close settings" disabled={saving}><MdClose /></button></header>
      <div className="settings-content">
        <section className="settings-section">
          <h3>Quick reference styles <small>{selectedStyles.length}/6</small></h3>
          <p>Choose and order the styles shown above the editor. All installed styles remain available in this list.</p>
          <div className="settings-style-list">{styles.map(style => {
            const index = selectedStyles.indexOf(style.id)
            return <div className="settings-style-option" key={style.id}>
              <label><input type="checkbox" checked={index >= 0} onChange={event => toggleStyle(style.id, event.target.checked)} /><span>{style.name}</span>{index >= 0 && <small>#{index + 1}</small>}</label>
              {index >= 0 && <span className="settings-order-buttons">
                <button type="button" aria-label={`Move ${style.name} up`} disabled={index === 0} onClick={() => moveStyle(style.id, -1)}><MdKeyboardArrowUp /></button>
                <button type="button" aria-label={`Move ${style.name} down`} disabled={index === selectedStyles.length - 1} onClick={() => moveStyle(style.id, 1)}><MdKeyboardArrowDown /></button>
              </span>}
            </div>
          })}</div>
        </section>

        <section className="settings-section">
          <h3>Editor</h3>
          <div className="settings-layout-field">
            <strong>Workspace layout</strong>
            <p>Choose how the editor and preview are arranged.</p>
            <div className="settings-layout-options" role="radiogroup" aria-label="Workspace layout">
              {[
                ['auto', 'Automatic', 'One pane on smaller screens, two panes on desktop.'],
                ['one', 'One pane', 'Switch between editing and preview in one area.'],
                ['two', 'Two panes', 'Show the editor and preview side by side.'],
              ].map(([value, label, description]) => <label className={`settings-layout-option${draft.layout_mode === value ? ' is-selected' : ''}`} key={value}>
                <input type="radio" name="layout-mode" value={value} checked={draft.layout_mode === value} onChange={() => update('layout_mode', value)} />
                <span><strong>{label}</strong><small>{description}</small></span>
              </label>)}
            </div>
          </div>
          <label className="settings-toggle"><input type="checkbox" checked={draft.equation_studio_enabled} onChange={event => update('equation_studio_enabled', event.target.checked)} /><span><strong>Equation Studio</strong><small>Show the equation helper in the workspace.</small></span></label>
          <label className="settings-toggle"><input type="checkbox" checked={draft.line_numbers_enabled} onChange={event => update('line_numbers_enabled', event.target.checked)} /><span><strong>Line numbers</strong><small>Show line numbers beside the Markdown editor.</small></span></label>
        </section>

        <section className="settings-section">
          <h3>Appearance</h3>
          <div className="settings-theme-row">
            <span><strong>Theme</strong><small>Currently using {darkMode ? 'dark' : 'light'} mode.</small></span>
            <button type="button" className="settings-theme-button" onClick={onToggleTheme}>
              {darkMode ? <MdLightMode aria-hidden="true" /> : <MdDarkMode aria-hidden="true" />}
              Switch to {darkMode ? 'light' : 'dark'}
            </button>
          </div>
        </section>

        <section className="settings-section">
          <h3>New note names</h3>
          <label className="settings-field">Base name<input value={draft.new_note_base} maxLength={60} onChange={event => update('new_note_base', event.target.value)} /></label>
          <label className="settings-toggle"><input type="checkbox" checked={draft.new_note_numbering} onChange={event => update('new_note_numbering', event.target.checked)} /><span><strong>Add an incrementing number</strong><small>{draft.new_note_numbering ? `New notes will be named ${draft.new_note_base || 'Notes'}${draft.new_note_joiner}1, ${draft.new_note_base || 'Notes'}${draft.new_note_joiner}2…` : `New notes will use “${draft.new_note_base || 'Notes'}” each time.`}</small></span></label>
          <label className="settings-field settings-joiner">Number joiner<input value={draft.new_note_joiner} maxLength={4} disabled={!draft.new_note_numbering} onChange={event => update('new_note_joiner', event.target.value)} placeholder="-" /></label>
        </section>

        <section className="settings-section">
          <h3>Autosave</h3>
          <label className="settings-toggle"><input type="checkbox" checked={draft.autosave_enabled} onChange={event => update('autosave_enabled', event.target.checked)} /><span><strong>Enable autosave</strong><small>Autosave starts only after a note has been manually saved once.</small></span></label>
          <label className="settings-field settings-interval">Save every (seconds)<input type="number" min="5" max="3600" step="1" value={draft.autosave_interval_seconds} disabled={!draft.autosave_enabled} onChange={event => update('autosave_interval_seconds', event.target.value)} /></label>
        </section>
      </div>
      <footer className="settings-actions">{error && <p className="settings-save-message" role="alert">{error}</p>}<button type="button" className="secondary" onClick={onCancel} disabled={saving}>Cancel</button><button type="submit" className="settings-save" onClick={submit} disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button></footer>
    </form>
  </div>
}
