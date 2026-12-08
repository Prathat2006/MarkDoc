import { useEffect, useMemo, useRef, useState } from 'react'
import katex from 'katex'
import { dslToLatex, SHORTCUTS, toMarkdownMath } from '../../eqShortcuts.js'
import { renderShortcutOutput } from '../../lib/math.js'

export default function EquationHelper({ onInsert, onClose }) {
  const [shortcut, setShortcut] = useState('frac(1,n) sum(i=1..n, x_i)')
  const [minimized, setMinimized] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [mode, setMode] = useState('inline')
  const [pos, setPos] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [dragOff, setDragOff] = useState({ x: 0, y: 0 })
  const [copied, setCopied] = useState('')
  const cardRef = useRef(null)

  const latex = useMemo(() => {
    try { return dslToLatex(shortcut) } catch { return shortcut }
  }, [shortcut])
  const wrapped = useMemo(() => {
    if (!latex) return ''
    return mode === 'inline' ? `\\(${latex}\\)` : `\\[${latex}\\]`
  }, [latex, mode])
  const markdownBlock = useMemo(() => toMarkdownMath(latex, true), [latex])

  const previewHtml = useMemo(() => {
    if (!latex) return '<span class="eq-empty">Type a shortcut on the left…</span>'
    try { return katex.renderToString(latex, { displayMode: true, throwOnError: false }) } catch { return '<span class="eq-error">Could not render</span>' }
  }, [latex])

  function copy(text, key) {
    navigator.clipboard.writeText(text).then(() => { setCopied(key); setTimeout(() => setCopied(''), 1500) }).catch(() => {})
  }

  function onMouseDown(e) {
    // only drag via header
    const rect = cardRef.current?.getBoundingClientRect()
    if (!rect) return
    setDragging(true)
    setDragOff({ x: e.clientX - rect.left, y: e.clientY - rect.top })
  }
  useEffect(() => {
    if (!dragging) return
    function move(e) { setPos({ x: e.clientX - dragOff.x, y: e.clientY - dragOff.y }) }
    function up() { setDragging(false) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  }, [dragging, dragOff])

  // clamp position if user drags offscreen? keep simple

  return (
    <>
      <div
        ref={cardRef}
        className={`eq-float ${minimized ? 'is-min' : ''} ${dragging ? 'is-dragging' : ''}`}
        style={pos.x || pos.y ? { left: pos.x, top: pos.y, right: 'auto', bottom: 'auto' } : undefined}
      >
        <div className="eq-head" onMouseDown={onMouseDown}>
          <span className="eq-title"><span className="eq-logo">∑</span> Equation Studio</span>
          <span className="eq-head-actions">
            <button className="eq-icon" title="Show shortcuts" onClick={() => setShowHelp(v => !v)} aria-label="Shortcuts info">ⓘ</button>
            <button className="eq-icon" title={minimized ? 'Expand' : 'Minimise'} onClick={() => setMinimized(v => !v)}>{minimized ? '▢' : '—'}</button>
            <button className="eq-icon eq-close" title="Hide equation studio" onClick={() => onClose?.()}>✕</button>
          </span>
        </div>

        {!minimized && (
          <div className="eq-body">
            <div className="eq-split">
              <div className="eq-pane eq-input-pane">
                <div className="eq-pane-head">Shortcut <small>ML DSL</small></div>
                <textarea
                  value={shortcut}
                  onChange={e => setShortcut(e.target.value)}
                  placeholder="Try: grad(L,w)  or  norm(x,2)  or  mat[1 2&#10;3 4]"
                  spellCheck={false}
                />
                <div className="eq-hint">Examples: <button onClick={() => setShortcut('partial(L, w)')}>partial(L,w)</button> <button onClick={() => setShortcut('grad(J,w)')}>grad(J,w)</button> <button onClick={() => setShortcut('mat[\n1 2\n3 4\n]')}>mat[...]</button></div>
              </div>
              <div className="eq-pane eq-preview-pane">
                <div className="eq-pane-head">Preview <small>KaTeX</small></div>
                <div className="eq-preview" dangerouslySetInnerHTML={{ __html: previewHtml }} />
                <div className="eq-raw-wrap">
                  <div className="eq-mode">
                    <button className={`eq-mode-btn ${mode === 'inline' ? 'is-active' : ''}`} onClick={() => setMode('inline')} title="Inline math \(...\)">Inline \( \)</button>
                    <button className={`eq-mode-btn ${mode === 'block' ? 'is-active' : ''}`} onClick={() => setMode('block')} title="Display math \[...\]">Block \[ \]</button>
                    <span className="eq-mode-hint">{mode === 'inline' ? 'inline' : 'display'}</span>
                  </div>
                  <div className="eq-raw-head">
                    <span>LaTeX</span>
                    <span className="eq-raw-actions">
                      <button className="eq-copy" onClick={() => copy(latex, 'latex')}>{copied === 'latex' ? '✓ Copied' : 'Raw'}</button>
                      <button className="eq-copy primary" onClick={() => copy(wrapped, 'wrapped')}>{copied === 'wrapped' ? '✓ Copied' : mode === 'inline' ? 'Copy \\( \\)' : 'Copy \\[ \\]'}</button>
                    </span>
                  </div>
                  <pre className="eq-raw"><code>{wrapped || '—'}</code></pre>
                  {onInsert && <button className="eq-insert" onClick={() => onInsert(wrapped)}>Insert {mode === 'inline' ? 'inline' : 'block'} into editor ↓</button>}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {showHelp && (
        <div className="eq-help-backdrop" onClick={() => setShowHelp(false)}>
          <div className="eq-help" onClick={e => e.stopPropagation()}>
            <div className="eq-help-head">
              <h3>Shortcut cheatsheet</h3>
              <button className="eq-icon" onClick={() => setShowHelp(false)}>✕</button>
            </div>
            <p className="eq-help-sub">Type the shortcut on the left, see the rendered result on the right. Hover an output to reveal its raw LaTeX.</p>
            <div className="eq-help-grid">
              {SHORTCUTS.map(s => (
                <div key={s.in} className="eq-help-row">
                  <code>{s.in}</code>
                  <span>→</span>
                  <code className="eq-help-out" title={s.out} dangerouslySetInnerHTML={{ __html: renderShortcutOutput(s.out) }} />
                  <small>{s.desc}</small>
                </div>
              ))}
            </div>
            <div className="eq-help-foot">
              <small>Tip: choose <code>Inline \(...\)</code> for in-text math or <code>Block \[...\]</code> for display. Copied text is ready to paste into Markdown and the Insert button drops it at your cursor.</small>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
