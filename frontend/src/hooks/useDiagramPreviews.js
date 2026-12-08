import { useEffect, useRef, useState } from 'react'
import { instance as createGraphviz } from '@viz-js/viz'

export function useDiagramPreviews(markdown) {
  const [graphvizDiagrams, setGraphvizDiagrams] = useState([])
  const [tikzDiagrams, setTikzDiagrams] = useState([])
  const tikzCacheRef = useRef(new Map())

  useEffect(() => {
    let cancelled = false
    const blocks = [...markdown.matchAll(/```(?:dot|graphviz)\s*\n([\s\S]*?)\n```/gi)]
    if (!blocks.length) {
      setGraphvizDiagrams([])
      return () => { cancelled = true }
    }
    createGraphviz().then(viz => {
      const diagrams = blocks.map(([, source]) => {
        try {
          return viz.renderString(source.trim(), { format: 'svg' })
        } catch {
          return ''
        }
      })
      if (!cancelled) setGraphvizDiagrams(diagrams)
    }).catch(() => {
      if (!cancelled) setGraphvizDiagrams(blocks.map(() => ''))
    })
    return () => { cancelled = true }
  }, [markdown])

  useEffect(() => {
    let cancelled = false
    const blocks = [...markdown.matchAll(/```(?:tikz|latex-diagram|pgfplots)[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?```[ \t]*/gi)]
    const sources = blocks.map(([, source]) => source.trim())
    // Empty fences never need the server; seed the cache locally.
    const EMPTY_TIKZ = { error: 'This TikZ fence is empty.' }
    sources.forEach(source => { if (!source) tikzCacheRef.current.set(source, EMPTY_TIKZ) })
    const diagrams = sources.map(source => tikzCacheRef.current.get(source) ?? null)
    if (!sources.length) {
      setTikzDiagrams([])
      return () => { cancelled = true }
    }
    if (diagrams.every(Boolean)) {
      setTikzDiagrams(diagrams)
      return () => { cancelled = true }
    }
    // TikZ compiles on the server (slow), so preview fetches are debounced and
    // cached per source until the code changes. Errors are cached too, mapped
    // to the same fence position on every keystroke.
    const timer = setTimeout(() => {
      Promise.all(sources.map(async (source) => {
        const cached = tikzCacheRef.current.get(source)
        if (cached) return cached
        try {
          const response = await fetch('/api/render-tikz', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ source }),
          })
          const data = await response.json().catch(() => null)
          const value = response.ok && data?.image
            ? { image: data.image }
            : { error: typeof data?.detail === 'string' && data.detail ? data.detail : 'This TikZ diagram could not be rendered.' }
          tikzCacheRef.current.set(source, value)
          return value
        } catch {
          const value = { error: 'Could not reach the server to render this TikZ diagram.' }
          tikzCacheRef.current.set(source, value)
          return value
        }
      })).then(values => { if (!cancelled) setTikzDiagrams(values) })
    }, 700)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [markdown])

  return { graphvizDiagrams, tikzDiagrams }
}
