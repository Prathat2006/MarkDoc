import { useMemo } from 'react'
import { marked } from 'marked'
import {
  markdownRenderer,
  normalizeIndentedCode,
  renderGraphviz,
  renderMath,
  renderMermaid,
  renderTikz,
  resolveLocalAssetReferences,
} from '../lib/markdown.js'

export function usePreview(markdown, graphvizDiagrams, tikzDiagrams, noteId, draftId) {
  return useMemo(() => {
    try {
      // Process math while every diagram is still a fenced code block. Once a
      // diagram becomes raw HTML/SVG, math delimiters in its source must not be
      // interpreted as equations.
      const withLocalAssets = resolveLocalAssetReferences(normalizeIndentedCode(markdown), noteId, draftId)
      const math = renderMath(withLocalAssets)
      const withGraphviz = renderGraphviz(math.source, graphvizDiagrams)
      const withMermaid = renderMermaid(withGraphviz)
      const source = renderTikz(withMermaid, tikzDiagrams)
      let html = marked.parse(source, { renderer: markdownRenderer }).replace(/\u0001/g, '\n')
      html = html.replace(/\u0000MATH(\d+)\u0000/g, (_, index) => math.mathBlocks[Number(index)])
      return { __html: html }
    } catch (renderError) {
      console.error('Markdown preview rendering failed:', renderError)
      try {
        // Keep ordinary Markdown formatting even if an enhancement fails; a
        // failing diagram must not turn the entire document into one code box.
        const fallback = renderTikz(markdown, tikzDiagrams)
        return { __html: marked.parse(fallback, { renderer: markdownRenderer }) }
      } catch (fallbackError) {
        console.error('Markdown fallback rendering failed:', fallbackError)
        return { __html: `<div class="preview-render-error">Preview could not be rendered. Your Markdown is still available in the editor.</div>` }
      }
    }
  }, [markdown, graphvizDiagrams, tikzDiagrams, noteId, draftId])
}
