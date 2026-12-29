export default function FindPopup({ find }) {
  const {
    findInputRef,
    findQuery,
    setFindQuery,
    setActiveMatch,
    setReplaceMessage,
    replaceMessage,
    findMatches,
    activeMatch,
    selectFindMatch,
    replaceOpen,
    closeFind,
    replaceValue,
    setReplaceValue,
    replaceCurrentMatch,
    replaceAllMatches,
    matchCase,
    setMatchCase,
    wholeWord,
    setWholeWord,
  } = find

  function handleFindChange(event) {
    setFindQuery(event.target.value)
    setActiveMatch(0)
    setReplaceMessage('')
  }

  function handleFindKeyDown(event) {
    if (event.key === 'Enter') {
      event.preventDefault()
      selectFindMatch(activeMatch + (event.shiftKey ? -1 : 1))
    }
    if (event.key === 'Escape') {
      closeFind()
    }
  }

  function handleReplaceKeyDown(event) {
    if (event.key === 'Enter') {
      event.preventDefault()
      if (findMatches.length) replaceCurrentMatch()
    }
    if (event.key === 'Escape') {
      closeFind()
    }
  }

  return (
    <section className={`find-popup${replaceOpen ? ' is-replace' : ''}`} role="dialog" aria-label={replaceOpen ? 'Find and replace' : 'Find in document'}>
      <div className="find-popup-top">
        <input
          ref={findInputRef}
          className="find-popup-input"
          aria-label="Find in Markdown"
          placeholder="Find in document"
          value={findQuery}
          onChange={handleFindChange}
          onKeyDown={handleFindKeyDown}
        />
        <span className="find-popup-count">
          {replaceMessage
            ? `${replaceMessage} · ${findMatches.length} left`
            : findMatches.length
              ? `${Math.min(activeMatch + 1, findMatches.length)} of ${findMatches.length}`
              : '0 matches'}
        </span>
        <button type="button" className="find-popup-icon" onClick={() => selectFindMatch(activeMatch - 1)} disabled={!findMatches.length} aria-label="Previous match" title="Previous match">↑</button>
        <button type="button" className="find-popup-icon" onClick={() => selectFindMatch(activeMatch + 1)} disabled={!findMatches.length} aria-label="Next match" title="Next match">↓</button>
        <button type="button" className="find-popup-close" onClick={() => closeFind({ focusEditor: true })} aria-label="Close find" title="Close">×</button>
      </div>
      {replaceOpen && (
        <div className="find-popup-replace">
          <input className="find-popup-input" aria-label="Replace with" placeholder="Replace with" value={replaceValue} onChange={event => setReplaceValue(event.target.value)} onKeyDown={handleReplaceKeyDown} />
          <button type="button" onClick={replaceCurrentMatch} disabled={!findMatches.length}>Replace</button>
          <button type="button" onClick={replaceAllMatches} disabled={!findMatches.length}>All</button>
        </div>
      )}
      <div className="find-popup-options">
        <label><input type="checkbox" checked={matchCase} onChange={event => setMatchCase(event.target.checked)} /><span className="find-switch" />Match case</label>
        <label><input type="checkbox" checked={wholeWord} onChange={event => setWholeWord(event.target.checked)} /><span className="find-switch" />Match whole word</label>
      </div>
    </section>
  )
}
