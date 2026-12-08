import { useEffect, useMemo, useRef, useState } from 'react'
import { findLiteralRanges } from '../lib/find.js'

export function useFindReplace({ markdown, markdownRef, updateMarkdown, editorRef }) {
  const [findOpen, setFindOpen] = useState(false)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [replaceValue, setReplaceValue] = useState('')
  const [replaceMessage, setReplaceMessage] = useState('')
  const [matchCase, setMatchCase] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [activeMatch, setActiveMatch] = useState(0)
  const findInputRef = useRef(null)

  const findMatches = useMemo(
    () => findLiteralRanges(markdown, findQuery, matchCase, wholeWord),
    [markdown, findQuery, matchCase, wholeWord],
  )

  useEffect(() => {
    if (!findOpen) return
    requestAnimationFrame(() => findInputRef.current?.focus())
  }, [findOpen])

  useEffect(() => {
    if (!findOpen || !findMatches.length) return
    const [start, end] = findMatches[Math.min(activeMatch, findMatches.length - 1)]
    editorRef.current?.setSelectionRange(start, end)
  }, [findOpen, findMatches, activeMatch, editorRef])

  function openFind(withReplace) {
    setFindOpen(true)
    setReplaceOpen(withReplace)
    requestAnimationFrame(() => findInputRef.current?.focus())
  }

  function closeFind({ focusEditor = false } = {}) {
    setFindOpen(false)
    setReplaceOpen(false)
    if (focusEditor) editorRef.current?.focus()
  }

  function selectFindMatch(index) {
    if (!findMatches.length) return
    const normalized = (index + findMatches.length) % findMatches.length
    setActiveMatch(normalized)
    requestAnimationFrame(() => {
      const ta = editorRef.current
      if (!ta) return
      ta.focus()
      ta.setSelectionRange(...findMatches[normalized])
    })
  }

  function replaceCurrentMatch() {
    if (!findMatches.length) return
    const [start, end] = findMatches[activeMatch] ?? findMatches[0]
    const next = `${markdownRef.current.slice(0, start)}${replaceValue}${markdownRef.current.slice(end)}`
    updateMarkdown(next)
    setReplaceMessage('Replaced 1 match')
    setActiveMatch(Math.min(activeMatch, Math.max(findMatches.length - 2, 0)))
    requestAnimationFrame(() => findInputRef.current?.focus())
  }

  function replaceAllMatches() {
    if (!findQuery || !findMatches.length) return
    const source = markdownRef.current
    const replacedCount = findMatches.length
    let output = ''
    let cursor = 0
    for (const [start, end] of findMatches) {
      output += source.slice(cursor, start) + replaceValue
      cursor = end
    }
    output += source.slice(cursor)
    updateMarkdown(output)
    setReplaceMessage(`Replaced ${replacedCount} ${replacedCount === 1 ? 'match' : 'matches'}`)
    setActiveMatch(0)
    requestAnimationFrame(() => findInputRef.current?.focus())
  }

  return {
    findOpen,
    replaceOpen,
    findQuery,
    replaceValue,
    replaceMessage,
    matchCase,
    wholeWord,
    activeMatch,
    findMatches,
    findInputRef,
    openFind,
    closeFind,
    selectFindMatch,
    replaceCurrentMatch,
    replaceAllMatches,
    setFindQuery,
    setReplaceValue,
    setMatchCase,
    setWholeWord,
    setActiveMatch,
    setReplaceMessage,
  }
}
